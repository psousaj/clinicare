/**
 * WhatsApp da clínica (ADR 0028 e 0029): cada uma conecta o próprio número por QR code numa instância do WuzAPI. Daqui
 * não sai para log nem para resposta o token, o JID ou o corpo do que o WuzAPI devolve.
 */
import { AsyncResource } from 'node:async_hooks';
import { randomBytes } from 'node:crypto';
import { and, eq, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import { buildProtectedAad, clinicWhatsapp, decryptValue, encryptValue, getDatabase, tenants, whatsappContractDeliveries, whatsappDeliveries } from '@clinicare/db';
import type { ClinicSession } from './auth-routes';
import { recordClinicAudit } from './clinic-audit';
import { hasEntitlement, requireEntitlement } from './entitlements';
import { connectSession, createInstance, deleteInstance, logoutSession, sendText, sessionQr, sessionStatus, wuzapiConfig, WuzapiError, type WuzapiConfig } from './wuzapi';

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
  return { configured, state, qrCode: seen?.qrCode ?? null, phone: seen?.phone ?? null, autoConfirm: row?.autoConfirm ?? true, autoContract: row?.autoContract ?? false };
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

const SETTINGS = [
  ['autoConfirm', 'WHATSAPP_AUTO_CONFIRM_INVALID', 'Informe se a confirmação automática fica ligada.'],
  ['autoContract', 'WHATSAPP_AUTO_CONTRACT_INVALID', 'Informe se o envio automático do contrato fica ligado.'],
] as const;

export async function updateWhatsapp(actor: ClinicSession, body: unknown) {
  const { tenantId } = actor;
  await requireEntitlement(tenantId, WHATSAPP_FEATURE);
  const input = (body ?? {}) as Record<string, unknown>;
  const asked: Partial<Record<'autoConfirm' | 'autoContract', boolean>> = {};
  for (const [key, code, message] of SETTINGS) {
    if (input[key] === undefined) continue;
    if (typeof input[key] !== 'boolean') throw failure(message, 400, code);
    asked[key] = input[key];
  }
  if (!Object.keys(asked).length) throw failure(SETTINGS[0][2], 400, SETTINGS[0][1]);
  // Desligar não depende do plano.
  if (asked.autoContract) await requireEntitlement(tenantId, 'contracts.patient_signatures');
  await getDatabase().transaction(async (tx) => {
    await lockWhatsapp(tx, tenantId);
    const row = await readWhatsapp(tenantId, tx);
    if (!row) throw failure('Conecte o WhatsApp da clínica antes.', 409, 'WHATSAPP_NOT_CONNECTED');
    const changes = Object.fromEntries(Object.entries(asked).filter(([key, value]) => row[key as keyof typeof asked] !== value)) as typeof asked;
    if (!Object.keys(changes).length) return;
    // Ligar marca a hora, no relógio do banco: o que já esperava assinatura antes não é enviado.
    await tx.update(clinicWhatsapp).set({ ...changes, ...(changes.autoContract ? { autoContractSince: sql`now()` } : {}), updatedAt: new Date() })
      .where(eq(clinicWhatsapp.tenantId, tenantId));
    await recordClinicAudit(tx, { tenantId, actorUserId: actor.userId, action: 'clinic.whatsapp.update', targetType: 'clinic', targetId: tenantId, detail: changes });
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

/** Falhas em que a mensagem pode ter saído. `interrupted`: o processo caiu no meio do envio. */
export const UNCONFIRMED_ERRORS = ['timeout', 'unconfirmed', 'error', 'interrupted'];

/**
 * O último envio do link de cada contrato aplicado, como o cartão do acompanhamento o mostra. `failed` é só a recusa
 * certa; na dúvida é `unconfirmed`, para ninguém mandar de novo sem olhar o celular.
 */
export async function contractDeliveries(executor: Pick<Database, 'select'>, tenantId: string, contractIds: string[]) {
  const rows = contractIds.length
    ? await executor.select().from(whatsappContractDeliveries)
      .where(and(eq(whatsappContractDeliveries.tenantId, tenantId), inArray(whatsappContractDeliveries.followupContractId, contractIds)))
    : [];
  return (contractId: string) => {
    const row = rows.find((candidate) => candidate.followupContractId === contractId);
    // Um envio em andamento só aparece se um anterior já saiu.
    if (!row || (row.status === 'sending' && !row.sentAt)) return null;
    const status = row.status !== 'failed' ? 'sent' as const : UNCONFIRMED_ERRORS.includes(row.errorCode ?? '') ? 'unconfirmed' as const : 'failed' as const;
    return { status, sentAt: row.sentAt };
  };
}

/** Como um envio terminou. `definite`: com certeza não saiu. */
export async function trySend(config: WuzapiConfig, token: string, recipient: string, text: string) {
  try {
    await sendText(config, token, recipient, text);
    return { sent: true as const };
  } catch (error) {
    const known = error instanceof WuzapiError ? error : null;
    return {
      sent: false as const,
      definite: !!known && !known.ambiguous,
      errorCode: known?.ambiguous && known.reason === 'unreachable' ? 'unconfirmed' : known?.reason ?? 'error',
    };
  }
}

export const SEND_BUSY = Symbol('whatsapp-send-busy');
const turns = new Map<string, Promise<unknown>>();

/**
 * Uma mensagem de cada vez por número, entre a rodada e o botão: no processo, em fila; entre processos, por um prazo
 * gravado na linha da clínica, que expira sozinho se o processo cair. `SEND_BUSY` se outro processo está com a vez.
 */
export async function withSendTurn<T>(tenantId: string, send: () => Promise<T>): Promise<T | typeof SEND_BUSY> {
  const run = (turns.get(tenantId) ?? Promise.resolve()).then(async () => {
    const [turn] = await getDatabase().update(clinicWhatsapp)
      .set({ sendingUntil: sql`date_trunc('milliseconds', now() + interval '2 minutes')` })
      .where(and(eq(clinicWhatsapp.tenantId, tenantId), or(isNull(clinicWhatsapp.sendingUntil), lte(clinicWhatsapp.sendingUntil, sql`now()`))))
      .returning({ until: clinicWhatsapp.sendingUntil });
    if (!turn) return SEND_BUSY;
    try {
      return await send();
    } finally {
      await getDatabase().update(clinicWhatsapp).set({ sendingUntil: null })
        .where(and(eq(clinicWhatsapp.tenantId, tenantId), eq(clinicWhatsapp.sendingUntil, turn.until!)))
        // Se não der para soltar, o prazo expira sozinho.
        .catch(() => undefined);
    }
  });
  const tail = run.catch(() => undefined);
  turns.set(tenantId, tail);
  void tail.then(() => { if (turns.get(tenantId) === tail) turns.delete(tenantId); });
  return run;
}

let onReady: ((tenantId: string) => void) | undefined;
/**
 * O ouvinte roda no contexto de quem o registrou, não no da requisição que gerou o contrato: lá as funcionalidades da
 * clínica ficam memorizadas, e o envio precisa relê-las a cada mensagem.
 */
export const onContractsReady = (listener: typeof onReady) => { onReady = listener && AsyncResource.bind(listener); };
/** Avisa o envio de que há contrato esperando assinatura. Não espera: gerar o documento não depende do WhatsApp. */
export const contractsReady = (tenantId: string) => onReady?.(tenantId);
