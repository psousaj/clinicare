/**
 * Envio automático pelo número da própria clínica: a confirmação de presença na véspera (ADR 0028) e o link do contrato
 * que espera assinatura (ADR 0029). A reserva é gravada antes do envio: uma queda no meio nunca manda duas vezes.
 */
import { and, asc, desc, eq, gte, lt, or, sql } from 'drizzle-orm';
import { fillMessageTemplate, normalizeWhatsappPhone } from '@clinicare/config/whatsapp';
import { clinicWhatsapp, followupContracts, getDatabase, getDatabasePool, tenants, whatsappContractDeliveries, whatsappDeliveries } from '@clinicare/db';
import { listUnsentConfirmations, lockForAutomaticLink, revokeUnsentLink } from './appointment-confirmations';
import { civilDateOf, civilDayStart, civilTimeOf, nextCivilDate } from './civil-date';
import { claimContracts, contractTemplate, finishContracts, listAutomaticContracts, SIGNATURE_FEATURE } from './contract-whatsapp';
import { hasEntitlement } from './entitlements';
import { logger } from './logger';
import { listMessageTemplates } from './message-templates';
import { schedulePeriodically } from './periodic';
import { onContractsReady, readSession, readWhatsapp, recordSession, SEND_BUSY, trySend, WHATSAPP_FEATURE, whatsappToken, withSendTurn } from './whatsapp';
import { findRecipient, wuzapiConfig, WuzapiError, type WuzapiConfig } from './wuzapi';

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

/** O contrato vai quando fica pronto: todos os dias, das 8h às 20h no fuso da clínica. */
export function inContractWindow(now: Date) {
  const time = civilTimeOf(now);
  return time >= '08:00' && time < '20:00';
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

/** O que a clínica pode enviar agora, se algo. Pergunta tudo de novo, porque o intervalo entre mensagens é longo. */
async function sender(config: WuzapiConfig, tenantId: string, now: Date) {
  const [clinic] = await getDatabase().select({ name: tenants.name, active: tenants.active }).from(tenants).where(eq(tenants.id, tenantId));
  const row = await readWhatsapp(tenantId);
  if (!clinic?.active || !row || !(await hasEntitlement(tenantId, WHATSAPP_FEATURE))) return null;
  const confirmations = inSendingWindow(now) && row.autoConfirm && await hasEntitlement(tenantId, 'appointments.patient_confirmation');
  const contracts = inContractWindow(now) && row.autoContract && await hasEntitlement(tenantId, SIGNATURE_FEATURE);
  if (!confirmations && !contracts) return null;
  const seen = await readSession(config, row, { qr: false });
  await recordSession(row, seen);
  return seen.state === 'connected' ? { name: clinic.name, token: whatsappToken(row), confirmations, contracts } : null;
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

/**
 * As últimas mensagens do dia, de confirmação ou de contrato, falharam com certeza? Vem do que já está gravado; número
 * sem WhatsApp não conta. Uma mensagem com vários contratos conta uma vez: as linhas dela são do mesmo acompanhamento e
 * têm a mesma hora.
 */
async function failingToday(tenantId: string, now: Date) {
  const today = civilDayStart(civilDateOf(now));
  const confirmations = await getDatabase()
    .select({ status: whatsappDeliveries.status, errorCode: whatsappDeliveries.errorCode, at: whatsappDeliveries.createdAt }).from(whatsappDeliveries)
    .where(and(
      eq(whatsappDeliveries.tenantId, tenantId), gte(whatsappDeliveries.createdAt, today),
      sql`${whatsappDeliveries.errorCode} is distinct from 'no_whatsapp'`,
    ))
    .orderBy(desc(whatsappDeliveries.createdAt)).limit(MAX_FAILURES);
  const contracts = await getDatabase()
    .selectDistinct({ followupId: followupContracts.followupId, status: whatsappContractDeliveries.status, errorCode: whatsappContractDeliveries.errorCode, at: whatsappContractDeliveries.updatedAt }).from(whatsappContractDeliveries)
    .innerJoin(followupContracts, and(eq(followupContracts.tenantId, whatsappContractDeliveries.tenantId), eq(followupContracts.id, whatsappContractDeliveries.followupContractId)))
    .where(and(
      eq(whatsappContractDeliveries.tenantId, tenantId), gte(whatsappContractDeliveries.updatedAt, today),
      sql`${whatsappContractDeliveries.errorCode} is distinct from 'no_whatsapp'`,
    ))
    .orderBy(desc(whatsappContractDeliveries.updatedAt)).limit(MAX_FAILURES);
  const latest = [...confirmations, ...contracts].sort((a, b) => b.at.getTime() - a.at.getTime()).slice(0, MAX_FAILURES);
  return latest.length === MAX_FAILURES && latest.every((row) => row.status === 'failed' && DEFINITE.includes(row.errorCode ?? ''));
}

async function sendForClinic(config: WuzapiConfig, tenantId: string, { now, gapMs, sleep }: Required<Options>, quietMs: number) {
  // Mesmo sem nada a enviar, registra se a sessão caiu.
  const first = await sender(config, tenantId, now());
  if (!first) return 0;
  const confirmations = first.confirmations
    ? (await listUnsentConfirmations(tenantId, targetDays(now()), now()))
      .flatMap(({ id, phone }) => { const normalized = normalizeWhatsappPhone(phone); return normalized ? [{ id, phone: normalized }] : []; })
    : [];
  let confirmationTemplate: string | undefined;
  /** Acompanhamentos já tentados nesta rodada. */
  const tried = new Set<string>();
  const totals = { sent: 0, failed: 0 };
  let contracts = first.contracts, checked = 0, checkFailures = 0;
  for (;;) {
    if (checked >= MAX_PER_CLINIC || await failingToday(tenantId, now())) break;
    // O contrato passa na frente: é relido a cada mensagem, para sair logo depois de gerado.
    const contract = contracts ? (await listAutomaticContracts(tenantId)).find((entry) => !tried.has(entry.followupId)) : undefined;
    const confirmation = contract ? undefined : confirmations.shift();
    if (!contract && !confirmation) break;
    if (checked) await sleep(gapMs());
    else if (quietMs > 0) await sleep(quietMs);

    const outcome = await withSendTurn(tenantId, async () => {
      const clinic = await sender(config, tenantId, now());
      if (!clinic) return 'stop' as const;
      if (contract ? !clinic.contracts : !clinic.confirmations) return contract ? 'no_contracts' as const : 'no_confirmations' as const;
      checked += 1;
      if (contract) tried.add(contract.followupId);
      const phone = (contract ?? confirmation!).phone;
      let recipient: string | null;
      try {
        recipient = await findRecipient(config, clinic.token, phone);
        checkFailures = 0;
      } catch (error) {
        if (!(error instanceof WuzapiError)) throw error;
        // Nada gravado: o envio continua disponível para a próxima rodada.
        logger.warn('whatsapp.number_check_failed', { tenantId, reason: error.reason });
        return (checkFailures += 1) >= MAX_FAILURES ? 'stop' as const : 'next' as const;
      }
      if (contract) {
        const message = await claimContracts(tenantId, {
          followupId: contract.followupId, phone, recipient, clinicName: clinic.name, template: await contractTemplate(tenantId), now: now(),
        });
        if (!message) return 'next' as const;
        const result = await trySend(config, clinic.token, message.recipient, message.text);
        // Se a gravação falhar, a mensagem já saiu e o envio fica em `sending`.
        await finishContracts(tenantId, message, result, now());
        totals[result.sent ? 'sent' : 'failed'] += 1;
        return 'next' as const;
      }
      confirmationTemplate ??= (await listMessageTemplates(tenantId)).templates.find((entry) => entry.kind === 'confirmation')!.body;
      const message = await claim(tenantId, { appointmentId: confirmation!.id, phone, recipient, clinicName: clinic.name, template: confirmationTemplate }, now());
      if (!message) return 'next' as const;
      const result = await trySend(config, clinic.token, message.recipient, message.text);
      if (!result.sent) {
        // Na dúvida (sem resposta a tempo) o link fica: o paciente pode tê-lo recebido.
        if (result.definite) await revokeUnsentLink(tenantId, message.tokenHash);
        await finish(message.key, 'failed', result.errorCode, now());
        totals.failed += 1;
        return 'next' as const;
      }
      await finish(message.key, 'sent', null, now());
      totals.sent += 1;
      return 'next' as const;
    });
    // Outro processo está enviando por este número: fica para a próxima rodada.
    if (outcome === SEND_BUSY || outcome === 'stop') break;
    if (outcome === 'no_contracts') contracts = false;
    if (outcome === 'no_confirmations') confirmations.length = 0;
  }
  if (totals.sent + totals.failed) logger.info('whatsapp.round_sent', { tenantId, ...totals });
  return checked;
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
  /** Até quando o número de cada clínica descansa depois da última rodada dela. */
  const quietUntil = new Map<string, number>();
  let leader: Awaited<ReturnType<typeof connectPool>> | null = null;
  let starting: Promise<unknown> = Promise.resolve();
  let preparing = 0;

  const dropped = logFailure('whatsapp.lock_connection_lost', {});
  async function release() {
    if (!leader || preparing || running.size) return;
    const connection = leader;
    leader = null;
    let broken = false;
    await connection.query('select pg_advisory_unlock(hashtextextended($1, 0))', [LOCK]).catch(() => { broken = true; });
    connection.off('error', dropped);
    connection.release(broken);
  }

  /** Só a instância com a trava envia sozinha. */
  async function lead() {
    if (leader) return true;
    const connection = await connectPool();
    const { rows } = await connection.query('select pg_try_advisory_lock(hashtextextended($1, 0)) as held', [LOCK]);
    if (!rows[0].held) {
      connection.release();
      return false;
    }
    connection.on('error', dropped);
    leader = connection;
    // Ninguém mais envia sozinho: o que ficou em `sending` é de uma rodada que caiu. Não se repete.
    const interrupted = { status: 'failed', errorCode: 'interrupted' };
    await getDatabase().update(whatsappDeliveries).set({ ...interrupted, updatedAt: new Date() }).where(eq(whatsappDeliveries.status, 'sending'));
    // O botão pode estar enviando em outra instância agora: só o que já passou muito do prazo de um envio.
    await getDatabase().update(whatsappContractDeliveries).set(interrupted)
      .where(and(eq(whatsappContractDeliveries.status, 'sending'), lt(whatsappContractDeliveries.updatedAt, new Date(Date.now() - 5 * 60_000))));
    return true;
  }

  function start(config: WuzapiConfig, tenantId: string) {
    const quietMs = (quietUntil.get(tenantId) ?? 0) - Date.now();
    const task: Promise<void> = sendForClinic(config, tenantId, settings, quietMs)
      .then((checked) => { if (checked) quietUntil.set(tenantId, Date.now() + settings.gapMs()); })
      .catch(logFailure('whatsapp.clinic_round_failed', { tenantId }))
      .finally(async () => { running.delete(tenantId); await release(); });
    running.set(tenantId, task);
    return task;
  }

  /**
   * Começa a rodada, de todas as clínicas ou da informada. `done` resolve quando as clínicas começadas nesta chamada
   * terminam.
   */
  async function tick(only?: string) {
    const started: Promise<void>[] = [];
    const config = wuzapiConfig();
    const now = settings.now();
    const windows = [
      ...(inSendingWindow(now) ? [eq(clinicWhatsapp.autoConfirm, true)] : []),
      ...(inContractWindow(now) ? [eq(clinicWhatsapp.autoContract, true)] : []),
    ];
    if (config && windows.length) {
      preparing += 1;
      const prepared = starting.then(async () => {
        if (!(await lead())) return;
        const clinics = await getDatabase().select({ tenantId: clinicWhatsapp.tenantId }).from(clinicWhatsapp)
          .innerJoin(tenants, eq(tenants.id, clinicWhatsapp.tenantId))
          .where(and(or(...windows), eq(tenants.active, true), ...(only ? [eq(clinicWhatsapp.tenantId, only)] : [])))
          .orderBy(asc(clinicWhatsapp.tenantId));
        for (const { tenantId } of clinics) if (!running.has(tenantId)) started.push(start(config, tenantId));
      });
      starting = prepared.catch(() => undefined);
      try {
        await prepared;
      } finally {
        preparing -= 1;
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
  // Contrato recém-gerado não espera a próxima rodada.
  onContractsReady((tenantId) => { void tick(tenantId).catch(logFailure('whatsapp.round_error', { tenantId })); });
  return (state.stopWhatsappRound = schedulePeriodically({
    errorEvent: 'whatsapp.round_error', initialDelayMs: FIRST_RUN_MS, intervalMs: INTERVAL_MS, run: () => tick(),
  }));
}
