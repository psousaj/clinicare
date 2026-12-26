/**
 * WhatsApp da clínica (ADR 0028): cada uma conecta o próprio número por QR code numa instância do WuzAPI. Daqui não
 * sai para log nem para resposta o token, o JID ou o corpo do que o WuzAPI devolve.
 */
import { randomBytes } from 'node:crypto';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { buildProtectedAad, clinicWhatsapp, decryptValue, encryptValue, getDatabase, tenants, whatsappDeliveries } from '@clinicare/db';
import type { ClinicSession } from './auth-routes';
import { recordClinicAudit } from './clinic-audit';
import { hasEntitlement, requireEntitlement } from './entitlements';
import { connectSession, createInstance, deleteInstance, logoutSession, sessionQr, sessionStatus, wuzapiConfig, WuzapiError, type WuzapiConfig } from './wuzapi';

export const WHATSAPP_FEATURE = 'whatsapp.automation' as const;

type Database = ReturnType<typeof getDatabase>;
type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];
export type ClinicWhatsappRow = typeof clinicWhatsapp.$inferSelect;
export type WhatsappState = 'disconnected' | 'waiting_qr' | 'connected' | 'dropped' | 'unavailable';

const failure = (message: string, status: 400 | 409 | 503, code: string) => Object.assign(new Error(message), { status, code });
const notConfigured = () => failure('O envio automático pelo WhatsApp ainda não está configurado.', 503, 'WHATSAPP_NOT_CONFIGURED');
const unavailable = () => failure('O serviço do WhatsApp não respondeu. Tente de novo em instantes.', 503, 'WHATSAPP_UNAVAILABLE');

const tokenAad = (tenantId: string, keyVersion?: number) => buildProtectedAad(tenantId, 'clinic_whatsapp', tenantId, 'token', keyVersion);
export const whatsappToken = (row: ClinicWhatsappRow) =>
  decryptValue({ ciphertext: row.tokenCiphertext, nonce: row.tokenNonce, keyVersion: row.tokenKeyVersion }, tokenAad(row.tenantId, row.tokenKeyVersion));

/** Uma mudança de instância por clínica de cada vez, entre processos. Vale até o fim da transação. */
export const lockWhatsapp = (tx: Transaction, tenantId: string) => tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`whatsapp:${tenantId}`}, 0))`);

export async function readWhatsapp(tenantId: string, executor: Pick<Database, 'select'> = getDatabase()): Promise<ClinicWhatsappRow | undefined> {
  const [row] = await executor.select().from(clinicWhatsapp).where(eq(clinicWhatsapp.tenantId, tenantId));
  return row;
}

/** `offline`: a instância existe e não está ligada ao WhatsApp. `unknown`: o WuzAPI não a conhece mais. */
type Session = { state: 'connected' | 'waiting_qr' | 'offline' | 'unknown' | 'unavailable'; qrCode: string | null; phone: string | null };
const session = (state: Session['state'], extra: Partial<Session> = {}): Session => ({ state, qrCode: null, phone: null, ...extra });

const phoneOf = (jid: string) => {
  const [user = '', server] = jid.split('@');
  const digits = user.split(/[:.]/)[0]!;
  return server === 's.whatsapp.net' && /^\d+$/.test(digits) ? digits : null;
};

export async function readSession(config: WuzapiConfig, row: ClinicWhatsappRow, { qr = true } = {}): Promise<Session> {
  const token = whatsappToken(row);
  try {
    const status = await sessionStatus(config, token);
    if (status.loggedIn) return session('connected', { phone: phoneOf(status.jid) });
    if (!status.connected && !status.passkeyPending) return session('offline');
    // QR que ainda não saiu, ou que acabou de ser lido: fica sem imagem até a próxima consulta.
    return session('waiting_qr', { qrCode: qr ? await sessionQr(config, token).catch(() => null) : null });
  } catch (error) {
    if (!(error instanceof WuzapiError)) throw error;
    return session(error.reason === 'unauthorized' || error.reason === 'not_found' ? 'unknown' : 'unavailable');
  }
}

/** Guarda o que foi visto, para a lista de confirmações não precisar perguntar ao WuzAPI. */
export async function recordSession(row: ClinicWhatsappRow, seen: Session) {
  if (seen.state === 'unavailable') return;
  const loggedIn = seen.state === 'connected';
  const changes = loggedIn
    ? (!row.connectedAt || row.droppedAt) && { connectedAt: row.connectedAt ?? new Date(), droppedAt: null }
    : row.connectedAt && !row.droppedAt && { droppedAt: new Date() };
  if (!changes) return;
  await getDatabase().update(clinicWhatsapp).set({ ...changes, updatedAt: new Date() })
    // A instância pode ter sido trocada enquanto se perguntava.
    .where(and(eq(clinicWhatsapp.tenantId, row.tenantId), eq(clinicWhatsapp.instanceId, row.instanceId)));
}

function view(row: ClinicWhatsappRow | undefined, seen?: Session) {
  const configured = !!wuzapiConfig();
  const state: WhatsappState = !seen || seen.state === 'unknown' ? 'disconnected'
    : seen.state === 'offline' ? (row?.connectedAt ? 'dropped' : 'disconnected')
    : seen.state;
  return { configured, state, qrCode: seen?.qrCode ?? null, phone: seen?.phone ?? null, autoConfirm: row?.autoConfirm ?? true };
}

export async function getWhatsapp(tenantId: string) {
  const config = wuzapiConfig();
  const row = await readWhatsapp(tenantId);
  if (!config || !row) return view(row);
  const seen = await readSession(config, row);
  await recordSession(row, seen);
  return view(row, seen);
}

/** Quanto a conexão espera o QR ficar pronto antes de responder. Mutável só para os testes. */
export const CONNECT_SETTLE = { attempts: 10, delayMs: 500 };

/** Cria a instância se faltar e pede a conexão. Repetir reaproveita a instância. */
export async function connectWhatsapp(actor: ClinicSession) {
  const { tenantId } = actor;
  await requireEntitlement(tenantId, WHATSAPP_FEATURE);
  const config = wuzapiConfig();
  if (!config) throw notConfigured();
  const prepared = await getDatabase().transaction(async (tx) => {
    await lockWhatsapp(tx, tenantId);
    const [clinic] = await tx.select({ active: tenants.active }).from(tenants).where(eq(tenants.id, tenantId));
    if (!clinic?.active) throw failure('A clínica está bloqueada.', 409, 'CLINIC_INACTIVE');
    let row = await readWhatsapp(tenantId, tx);
    let seen = row ? await readSession(config, row) : session('unknown');
    if (seen.state === 'connected' || seen.state === 'unavailable') return { row, seen, requested: false };
    if (seen.state === 'unknown') {
      const token = randomBytes(32).toString('hex');
      const encrypted = encryptValue(token, tokenAad(tenantId));
      let instanceId: string;
      try {
        if (row) await deleteInstance(config, row.instanceId);
        instanceId = await createInstance(config, `clinicare-${tenantId}`, token);
      } catch (error) {
        if (error instanceof WuzapiError) throw unavailable();
        throw error;
      }
      const values = {
        instanceId, tokenCiphertext: encrypted.ciphertext, tokenNonce: encrypted.nonce, tokenKeyVersion: encrypted.keyVersion,
        connectedAt: null, droppedAt: null, updatedAt: new Date(),
      };
      [row] = await tx.insert(clinicWhatsapp).values({ tenantId, ...values })
        .onConflictDoUpdate({ target: clinicWhatsapp.tenantId, set: values }).returning();
      seen = session('offline');
    }
    const requested = seen.state === 'offline';
    if (requested) {
      try {
        await connectSession(config, whatsappToken(row!));
      } catch (error) {
        if (!(error instanceof WuzapiError)) throw error;
        // `rejected` é a sessão que já está conectando. Nas outras falhas a instância fica guardada.
        if (error.reason !== 'rejected') return { row, seen: session('unavailable'), requested: false };
      }
      await recordClinicAudit(tx, { tenantId, actorUserId: actor.userId, action: 'clinic.whatsapp.connect', targetType: 'clinic', targetId: tenantId });
    }
    return { row, seen, requested };
  });
  const row = prepared.row;
  let seen = prepared.seen;
  if (row && seen.state !== 'connected' && seen.state !== 'unavailable') {
    for (let attempt = 0; attempt < CONNECT_SETTLE.attempts; attempt += 1) {
      seen = await readSession(config, row);
      if (seen.state === 'connected' || seen.state === 'unavailable' || seen.qrCode) break;
      await new Promise((resolve) => setTimeout(resolve, CONNECT_SETTLE.delayMs));
    }
    // Conexão recém-pedida que ainda não abriu: o QR está a caminho.
    if (prepared.requested && seen.state === 'offline') seen = session('waiting_qr');
  }
  if (row && seen.state !== 'waiting_qr') await recordSession(row, seen);
  return view(row, seen);
}

export async function updateWhatsapp(actor: ClinicSession, body: unknown) {
  const { tenantId } = actor;
  await requireEntitlement(tenantId, WHATSAPP_FEATURE);
  const autoConfirm = (body as { autoConfirm?: unknown } | null)?.autoConfirm;
  if (typeof autoConfirm !== 'boolean') throw failure('Informe se a confirmação automática fica ligada.', 400, 'WHATSAPP_AUTO_CONFIRM_INVALID');
  await getDatabase().transaction(async (tx) => {
    await lockWhatsapp(tx, tenantId);
    const row = await readWhatsapp(tenantId, tx);
    if (!row) throw failure('Conecte o WhatsApp da clínica antes.', 409, 'WHATSAPP_NOT_CONNECTED');
    if (row.autoConfirm === autoConfirm) return;
    await tx.update(clinicWhatsapp).set({ autoConfirm, updatedAt: new Date() }).where(eq(clinicWhatsapp.tenantId, tenantId));
    await recordClinicAudit(tx, { tenantId, actorUserId: actor.userId, action: 'clinic.whatsapp.update', targetType: 'clinic', targetId: tenantId, detail: { autoConfirm } });
  });
  return getWhatsapp(tenantId);
}

/**
 * Sai do WhatsApp, apaga a instância e a linha, na transação informada. Se o WuzAPI não confirmar, lança 503 e a linha
 * fica: sem ela sobraria uma sessão viva que ninguém encontra. Devolve `false` se não havia o que desconectar.
 */
export async function disconnectClinicWhatsapp(tx: Transaction, tenantId: string) {
  await lockWhatsapp(tx, tenantId);
  const row = await readWhatsapp(tenantId, tx);
  if (!row) return false;
  const config = wuzapiConfig();
  if (!config) throw unavailable();
  try {
    // Recusa do logout (sessão fora do ar, instância sumida) não impede apagar; falta de resposta, sim.
    await logoutSession(config, whatsappToken(row)).catch((error) => {
      if (!(error instanceof WuzapiError) || error.reason === 'unreachable' || error.reason === 'timeout') throw error;
    });
    await deleteInstance(config, row.instanceId);
  } catch (error) {
    if (error instanceof WuzapiError) throw unavailable();
    throw error;
  }
  await tx.delete(clinicWhatsapp).where(eq(clinicWhatsapp.tenantId, tenantId));
  return true;
}

/** Vale sem o recurso no plano: ninguém fica com a sessão presa por ter perdido o Pró. */
export async function removeWhatsapp(actor: ClinicSession) {
  const { tenantId } = actor;
  await getDatabase().transaction(async (tx) => {
    if (!(await disconnectClinicWhatsapp(tx, tenantId))) return;
    await recordClinicAudit(tx, { tenantId, actorUserId: actor.userId, action: 'clinic.whatsapp.remove', targetType: 'clinic', targetId: tenantId });
  });
  return view(undefined);
}

/** O estado do envio automático para a lista de confirmações, só com o que está no banco. */
export async function whatsappAutoStatus(tenantId: string) {
  if (!wuzapiConfig() || !(await hasEntitlement(tenantId, WHATSAPP_FEATURE))) return { active: false, dropped: false };
  const row = await readWhatsapp(tenantId);
  const dropped = !!row?.connectedAt && !!row.droppedAt;
  const active = !!row?.connectedAt && !dropped && row.autoConfirm && await hasEntitlement(tenantId, 'appointments.patient_confirmation');
  return { active, dropped };
}

/** O resultado do envio automático para o horário atual de cada agendamento. */
export async function autoDeliveries(tenantId: string, appointments: Array<{ id: string; startsAt: Date }>) {
  const rows = appointments.length
    ? await getDatabase().select().from(whatsappDeliveries)
      .where(and(eq(whatsappDeliveries.tenantId, tenantId), inArray(whatsappDeliveries.appointmentId, appointments.map((row) => row.id))))
    : [];
  return (appointment: { id: string; startsAt: Date }) => {
    const status = rows.find((row) => row.appointmentId === appointment.id && row.startsAt.getTime() === appointment.startsAt.getTime())?.status;
    return status === 'sent' || status === 'failed' ? status : null;
  };
}
