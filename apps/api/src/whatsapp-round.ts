/**
 * Envio automático da confirmação de presença (ADR 0028), na véspera, pelo número da própria clínica. A linha de
 * `whatsapp_deliveries` é gravada antes do envio: uma queda no meio nunca manda duas vezes.
 */
import { and, asc, desc, eq, gte, sql } from 'drizzle-orm';
import { fillMessageTemplate, normalizeWhatsappPhone } from '@clinicare/config/whatsapp';
import { clinicWhatsapp, getDatabase, getDatabasePool, tenants, whatsappDeliveries } from '@clinicare/db';
import { listUnsentConfirmations, lockForAutomaticLink, revokeUnsentLink } from './appointment-confirmations';
import { civilDateOf, civilDayStart, civilTimeOf, nextCivilDate } from './civil-date';
import { hasEntitlement } from './entitlements';
import { logger } from './logger';
import { listMessageTemplates } from './message-templates';
import { schedulePeriodically } from './periodic';
import { readSession, readWhatsapp, recordSession, WHATSAPP_FEATURE, whatsappToken } from './whatsapp';
import { findRecipient, sendText, wuzapiConfig, WuzapiError, type WuzapiConfig } from './wuzapi';

const INTERVAL_MS = 5 * 60_000;
const FIRST_RUN_MS = 60_000;
export const MAX_PER_CLINIC = 30;
/** Falhas certas seguidas que param a clínica no dia; e consultas de número seguidas, na rodada. */
const MAX_FAILURES = 3;
/** Os códigos das falhas em que a mensagem com certeza não saiu. */
const DEFINITE = ['rejected', 'unreachable', 'unauthorized', 'not_found'];
const LOCK = 'whatsapp-round';

const connectPool = () => getDatabasePool().connect();

const weekday = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();

/** De segunda a sábado, das 9h às 18h no fuso da clínica. */
export function inSendingWindow(now: Date) {
  const time = civilTimeOf(now);
  return weekday(civilDateOf(now)) !== 0 && time >= '09:00' && time < '18:00';
}

/** Amanhã; no sábado, também a segunda, porque no domingo não há rodada. */
export function targetDays(now: Date) {
  const today = civilDateOf(now), tomorrow = nextCivilDate(today);
  return weekday(today) === 6 ? [tomorrow, nextCivilDate(tomorrow)] : [tomorrow];
}

// Os mesmos formatos que a tela usa ao montar a mensagem.
const spoken = (date: string, options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('pt-BR', { ...options, timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`));
const spokenDate = (date: string) => `${spoken(date, { weekday: 'long' }).replace('-feira', '')}, ${spoken(date, { day: 'numeric', month: 'long' })}`;

type Options = {
  now?: () => Date;
  /** Intervalo entre duas mensagens da mesma clínica. */
  gapMs?: () => number;
  sleep?: (ms: number) => Promise<unknown>;
};

/** A clínica ainda pode enviar agora? Pergunta tudo de novo, porque o intervalo entre mensagens é longo. */
async function sender(config: WuzapiConfig, tenantId: string, now: Date) {
  if (!inSendingWindow(now)) return null;
  const [clinic] = await getDatabase().select({ name: tenants.name, active: tenants.active }).from(tenants).where(eq(tenants.id, tenantId));
  const row = await readWhatsapp(tenantId);
  if (!clinic?.active || !row?.autoConfirm) return null;
  if (!(await hasEntitlement(tenantId, WHATSAPP_FEATURE)) || !(await hasEntitlement(tenantId, 'appointments.patient_confirmation'))) return null;
  const seen = await readSession(config, row, { qr: false });
  await recordSession(row, seen);
  return seen.state === 'connected' ? { name: clinic.name, token: whatsappToken(row) } : null;
}

type Key = { tenantId: string; appointmentId: string; startsAt: Date };
type Claim = { appointmentId: string; phone: string; recipient: string | null; clinicName: string; template: string };

/**
 * Reserva o envio e gera o link na mesma transação. Número sem WhatsApp fica registrado como falho, sem link.
 * `null` se não há o que enviar.
 */
async function claim(tenantId: string, { appointmentId, phone, recipient, clinicName, template }: Claim, now: Date) {
  return getDatabase().transaction(async (tx) => {
    const target = await lockForAutomaticLink(tx, tenantId, appointmentId, targetDays(now), now);
    // O telefone mudou depois da consulta: a próxima rodada consulta o novo.
    if (!target || normalizeWhatsappPhone(target.patientPhone) !== phone) return null;
    const key: Key = { tenantId, appointmentId, startsAt: target.startsAt };
    const state = recipient ? { status: 'sending' } : { status: 'failed', errorCode: 'no_whatsapp' };
    const [reserved] = await tx.insert(whatsappDeliveries).values({ ...key, ...state, createdAt: now, updatedAt: now })
      .onConflictDoNothing().returning({ status: whatsappDeliveries.status });
    if (!reserved || !recipient) return null;
    const { url, tokenHash } = await target.createLink();
    const text = fillMessageTemplate(template, {
      paciente: target.patientName.trim().split(/\s+/)[0],
      clinica: clinicName,
      data: spokenDate(civilDateOf(target.startsAt)),
      hora: civilTimeOf(target.startsAt),
      link: url,
    });
    return { key, recipient, text, tokenHash };
  });
}

async function finish(key: Key, status: 'sent' | 'failed', errorCode: string | null, now: Date) {
  await getDatabase().update(whatsappDeliveries).set({ status, errorCode, updatedAt: now }).where(and(
    eq(whatsappDeliveries.tenantId, key.tenantId), eq(whatsappDeliveries.appointmentId, key.appointmentId), eq(whatsappDeliveries.startsAt, key.startsAt),
  ));
}

/** Os últimos envios do dia falharam com certeza? Vem do que já está gravado; número sem WhatsApp não conta. */
async function failingToday(tenantId: string, now: Date) {
  const latest = await getDatabase().select({ status: whatsappDeliveries.status, errorCode: whatsappDeliveries.errorCode }).from(whatsappDeliveries)
    .where(and(
      eq(whatsappDeliveries.tenantId, tenantId), gte(whatsappDeliveries.createdAt, civilDayStart(civilDateOf(now))),
      sql`${whatsappDeliveries.errorCode} is distinct from 'no_whatsapp'`,
    ))
    .orderBy(desc(whatsappDeliveries.createdAt)).limit(MAX_FAILURES);
  return latest.length === MAX_FAILURES && latest.every((row) => row.status === 'failed' && DEFINITE.includes(row.errorCode ?? ''));
}

async function sendForClinic(config: WuzapiConfig, tenantId: string, { now, gapMs, sleep }: Required<Options>) {
  // Mesmo sem nada a enviar, registra se a sessão caiu.
  if (!(await sender(config, tenantId, now()))) return;
  const candidates = await listUnsentConfirmations(tenantId, targetDays(now()), now());
  if (!candidates.length) return;
  const template = (await listMessageTemplates(tenantId)).templates.find((entry) => entry.kind === 'confirmation')!.body;
  const totals = { sent: 0, failed: 0 };
  let checked = 0, checkFailures = 0;
  for (const candidate of candidates) {
    const phone = normalizeWhatsappPhone(candidate.phone);
    if (!phone) continue;
    if (checked >= MAX_PER_CLINIC || await failingToday(tenantId, now())) break;
    if (checked) await sleep(gapMs());
    const clinic = await sender(config, tenantId, now());
    if (!clinic) break;
    checked += 1;
    let recipient: string | null;
    try {
      recipient = await findRecipient(config, clinic.token, phone);
      checkFailures = 0;
    } catch (error) {
      if (!(error instanceof WuzapiError)) throw error;
      // Nada gravado: o envio continua disponível para a próxima rodada.
      logger.warn('whatsapp.number_check_failed', { tenantId, reason: error.reason });
      if ((checkFailures += 1) >= MAX_FAILURES) break;
      continue;
    }
    const message = await claim(tenantId, { appointmentId: candidate.id, phone, recipient, clinicName: clinic.name, template }, now());
    if (!message) continue;
    const failure = await sendText(config, clinic.token, message.recipient, message.text).then(() => null, (error: unknown) => ({ error }));
    if (!failure) {
      // Fora do tratamento de falha: se a gravação falhar, a mensagem já saiu e o envio fica em `sending`.
      await finish(message.key, 'sent', null, now());
      totals.sent += 1;
      continue;
    }
    const known = failure.error instanceof WuzapiError ? failure.error : null;
    // Na dúvida (sem resposta a tempo) o link fica: o paciente pode tê-lo recebido.
    if (known && !known.ambiguous) await revokeUnsentLink(tenantId, message.tokenHash);
    await finish(message.key, 'failed', known?.ambiguous && known.reason === 'unreachable' ? 'unconfirmed' : known?.reason ?? 'error', now());
    totals.failed += 1;
  }
  if (totals.sent + totals.failed) logger.info('whatsapp.round_sent', { tenantId, ...totals });
}

const logFailure = (event: string, context: Record<string, unknown>) => (error: unknown) => {
  const code = (error as { code?: unknown; cause?: { code?: unknown } }).cause?.code ?? (error as { code?: unknown }).code;
  // Só nome e código: a mensagem do erro pode levar dado de linha.
  logger.warn(event, { ...context, errorName: error instanceof Error ? error.name : 'desconhecido', ...(typeof code === 'string' ? { errorCode: code } : {}) });
};

/**
 * Cada clínica envia no próprio ritmo, sem esperar as outras; a rodada seguinte começa as que não estão em andamento.
 * Uma trava consultiva, enquanto houver envio, deixa uma só instância da API enviando.
 */
export function createWhatsappSender(options: Options = {}) {
  const settings: Required<Options> = {
    now: () => new Date(),
    gapMs: () => 20_000 + Math.random() * 40_000,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms).unref()),
    ...options,
  };
  const running = new Map<string, Promise<void>>();
  let leader: Awaited<ReturnType<typeof connectPool>> | null = null;
  let starting = false;

  const dropped = logFailure('whatsapp.lock_connection_lost', {});
  async function release() {
    if (!leader || starting || running.size) return;
    const connection = leader;
    leader = null;
    let broken = false;
    await connection.query('select pg_advisory_unlock(hashtextextended($1, 0))', [LOCK]).catch(() => { broken = true; });
    connection.off('error', dropped);
    connection.release(broken);
  }

  /** Começa a rodada. `done` resolve quando as clínicas começadas nesta chamada terminam. */
  async function tick() {
    const started: Promise<void>[] = [];
    const config = wuzapiConfig();
    if (!starting && config && inSendingWindow(settings.now())) {
      starting = true;
      try {
        if (!leader) {
          const connection = await connectPool();
          const { rows } = await connection.query('select pg_try_advisory_lock(hashtextextended($1, 0)) as held', [LOCK]);
          if (!rows[0].held) {
            connection.release();
            return { done: Promise.resolve() };
          }
          connection.on('error', dropped);
          leader = connection;
          // Ninguém mais envia: o que ficou em `sending` é de uma rodada que caiu. Não se repete.
          await getDatabase().update(whatsappDeliveries).set({ status: 'failed', errorCode: 'interrupted', updatedAt: new Date() })
            .where(eq(whatsappDeliveries.status, 'sending'));
        }
        const clinics = await getDatabase().select({ tenantId: clinicWhatsapp.tenantId }).from(clinicWhatsapp)
          .innerJoin(tenants, eq(tenants.id, clinicWhatsapp.tenantId))
          .where(and(eq(clinicWhatsapp.autoConfirm, true), eq(tenants.active, true)))
          .orderBy(asc(clinicWhatsapp.tenantId));
        for (const { tenantId } of clinics) {
          if (running.has(tenantId)) continue;
          const task: Promise<void> = sendForClinic(config, tenantId, settings)
            .catch(logFailure('whatsapp.clinic_round_failed', { tenantId }))
            .finally(async () => { running.delete(tenantId); await release(); });
          running.set(tenantId, task);
          started.push(task);
        }
      } finally {
        starting = false;
        await release();
      }
    }
    return { done: Promise.all(started).then(() => undefined) };
  }

  return { tick };
}

export function startWhatsappRound(env: Record<string, string | undefined> = process.env) {
  if (env.NODE_ENV === 'test' || !wuzapiConfig(env)) return undefined;
  // O `bun --hot` avalia o `index.ts` de novo no mesmo processo: o agendamento anterior para antes de outro começar.
  const state = globalThis as typeof globalThis & { stopWhatsappRound?: () => void };
  state.stopWhatsappRound?.();
  const { tick } = createWhatsappSender();
  return (state.stopWhatsappRound = schedulePeriodically({
    errorEvent: 'whatsapp.round_error', initialDelayMs: FIRST_RUN_MS, intervalMs: INTERVAL_MS, run: tick,
  }));
}
