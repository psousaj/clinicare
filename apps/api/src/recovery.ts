/**
 * Radar de recuperação (ADR 0015): cinco listas calculadas na leitura, sem job. Só o que a equipe fez com um item é
 * gravado. A resposta não leva observação nem dado de atendimento: do procedimento, só o nome, como na agenda.
 * Quem foi chamado e já saiu das listas continua à mão em `recentContacts`, pelas mesmas consultas.
 */
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lt, or, sql, type SQL } from 'drizzle-orm';
import {
  appointments, attendances, buildPatientAad, crmOpportunities, decryptValue, followups, getDatabase, patients, payments, procedures,
  recoveryActions, tenants,
} from '@clinicare/db';
import type { MessageTemplateKind } from '@clinicare/config/whatsapp';
import { confirmationDay } from './appointment-confirmations';
import type { ClinicSession } from './auth-routes';
import { civilDateOf, civilTimeOf, clinicTimeZone, nextCivilDate } from './civil-date';
import { recordClinicAudit } from './clinic-audit';
import { revealOpportunityField } from './crm';
import { hasEntitlement, requireEntitlement } from './entitlements';
import { outstandingCents, paidByFollowup } from './finance-overview';
import { loadSchedules } from './installment-store';
import { settle } from './installments';
import { requireActivePatient } from './patients';
import { invalidInput } from './finance-input';
import { monthBoundsUtc } from './finance-report';
import { isUuid } from './patients';
import { memberNames } from './professionals';

export const RECOVERY_TYPES = ['no_show_risk', 'stale_quote', 'overdue_return', 'open_balance', 'overdue_installment'] as const;
export type RecoveryType = (typeof RECOVERY_TYPES)[number];
export const RECOVERY_ACTIONS = ['contacted', 'recovered', 'dismissed'] as const;
export type RecoveryActionKind = (typeof RECOVERY_ACTIONS)[number];

const STALE_QUOTE_DAYS = 3;
const DISMISS_DAYS = 30;
/** Dias civis em que um contato sem desfecho fica nos chamados recentes. */
const CONTACT_DAYS = 30;
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;
const MAX_VALUE_CENTS = 2_147_483_647;
const NO_LIMIT = 2_147_483_647;
/** Situações em que o agendamento ainda vai acontecer. */
const OPEN = ['planned', 'rescheduled'];

type Database = ReturnType<typeof getDatabase>;
type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];
type Executor = Database | Transaction;

const notFound = (message: string, code: string) => Object.assign(new Error(message), { status: 404, code });
const conflict = (message: string, code: string) => Object.assign(new Error(message), { status: 409, code });
const itemNotFound = () => notFound('Item do radar não encontrado.', 'RECOVERY_ITEM_NOT_FOUND');

// Datas de negócio no fuso da clínica

const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const dueOn = (visitDate: string, intervalDays: number | null) => (intervalDays === null ? null : addDays(visitDate, intervalDays));
/** Primeiro instante de um dia civil da clínica, calculado pelo banco. */
const startOfDay = (date: string | SQL) => sql`((${date})::date::timestamp at time zone ${clinicTimeZone()})`;

/** Some da lista o que já foi recuperado nesta ocorrência ou dispensado há menos de 30 dias. */
const stillOpen = (tenantId: string, key: SQL, cycle: SQL, today: string) => sql`not exists (
  select 1 from recovery_actions r where r.tenant_id = ${tenantId} and r.item_key = ${key} and r.undone_at is null
    and ((r.action = 'recovered' and r.cycle = ${cycle}) or (r.action = 'dismissed' and r.created_at >= ${startOfDay(addDays(today, 1 - DISMISS_DAYS))}))
)`;

// A ocorrência da situação: a mesma expressão filtra a lista e grava a ação.
const appointmentCycle = sql<string>`extract(epoch from ${appointments.startsAt})::text`;
const quoteCycle = sql<string>`extract(epoch from ${crmOpportunities.lastMovedAt})::text`;

const total = sql<string>`count(*) over()`;
const patientPhone = {
  phoneCiphertext: patients.phoneCiphertext, phoneNonce: patients.phoneNonce, phoneKeyVersion: patients.phoneKeyVersion,
};
type PatientPhone = { phoneCiphertext: string | null; phoneNonce: string | null; phoneKeyVersion: number | null };
function revealPatientPhone(tenantId: string, patientId: string, row: PatientPhone) {
  if (row.phoneCiphertext === null) return null;
  return decryptValue(
    { ciphertext: row.phoneCiphertext, nonce: row.phoneNonce!, keyVersion: row.phoneKeyVersion! },
    buildPatientAad(tenantId, patientId, 'phone', row.phoneKeyVersion!),
  );
}

type Message = { templateKind: MessageTemplateKind; date?: string; time?: string; amountCents?: number | null };
type ItemBody = {
  person: { name: string; patientId: string | null; opportunityId: string | null };
  phone: string | null;
  referenceDate: string;
  valueCents: number | null;
  message: Message;
} & Record<string, unknown>;
type Item = ItemBody & { key: string };

type Scope = {
  tx: Executor; tenantId: string; now: Date; today: string; limit: number;
  /** Restringe aos registros destas chaves (os ids de cada uma). */
  among?: Array<[string, string]>;
  /** Traz os registros sem exigir que ainda estejam na situação da lista: é o item de quem já saiu dela. */
  departed?: boolean;
};
/** `count` é o total da lista; `item` decifra o telefone só quando chamado, o que as contagens não fazem. */
type ListResult = { count: number; entries: Array<{ key: string; item: () => Item }> } & Record<string, unknown>;

const entriesOf = <Row>(rows: Row[], keyOf: (row: Row) => string, map: (row: Row) => ItemBody) => rows.map((row) => {
  const key = keyOf(row);
  return { key, item: (): Item => ({ key, ...map(row) }) };
});
/** Lista em que o banco já cortou a página e contou o total. */
const listed = <Row extends { total: string }>(rows: Row[], keyOf: (row: Row) => string, map: (row: Row) => ItemBody) =>
  ({ count: Number(rows[0]?.total ?? 0), entries: entriesOf(rows, keyOf, map) });
/** Lista calculada por inteiro aqui. */
const counted = <Row>(rows: Row[], limit: number, keyOf: (row: Row) => string, map: (row: Row) => ItemBody) =>
  ({ count: rows.length, entries: entriesOf(rows.slice(0, limit), keyOf, map) });

/** Agendamentos do dia a confirmar sem a confirmação do paciente, com quem já faltou primeiro. */
async function noShowRisk({ tx, tenantId, now, today, limit, among, departed }: Scope): Promise<ListResult> {
  const { date, isTomorrow } = await confirmationDay(tenantId, now, tx);
  const previousNoShows = sql<number>`(select count(*)::int from appointments missed where missed.tenant_id = appointments.tenant_id
    and missed.patient_id = appointments.patient_id and missed.status = 'no_show' and missed.deleted_at is null)`;
  const rows = await tx.select({
    total, id: appointments.id, startsAt: appointments.startsAt, patientId: patients.id, name: patients.fullName, ...patientPhone,
    previousNoShows,
    // O preço do acompanhamento ligado ao horário. Horário avulso não tem preço gravado.
    valueCents: sql<string | null>`(select nullif(sum(f.price_cents), 0) from followups f where f.tenant_id = appointments.tenant_id
      and f.id in (select i.followup_id from appointment_items i where i.tenant_id = appointments.tenant_id and i.appointment_id = appointments.id))`,
    procedureNames: sql<string[]>`array(select i.procedure_name from appointment_items i where i.tenant_id = appointments.tenant_id
      and i.appointment_id = appointments.id order by i.created_at, i.id)`,
  }).from(appointments)
    .innerJoin(patients, and(eq(patients.tenantId, appointments.tenantId), eq(patients.id, appointments.patientId), isNull(patients.deletedAt)))
    .where(and(
      eq(appointments.tenantId, tenantId), isNull(appointments.deletedAt),
      among && inArray(appointments.id, among.map(([id]) => id)),
      ...(departed ? [] : [
        inArray(appointments.status, OPEN), gte(appointments.startsAt, now),
        sql`${appointments.startsAt} >= ${startOfDay(date)}`, sql`${appointments.startsAt} < ${startOfDay(nextCivilDate(date))}`,
        sql`not exists (select 1 from appointment_confirmations c where c.tenant_id = appointments.tenant_id and c.appointment_id = appointments.id
          and c.revoked_at is null and c.confirmed_at is not null and c.expires_at = appointments.starts_at)`,
        stillOpen(tenantId, sql`'no_show_risk:' || ${appointments.id}::text`, appointmentCycle, today),
      ]),
    ))
    .orderBy(desc(previousNoShows), asc(appointments.startsAt), asc(appointments.id)).limit(limit);
  return {
    confirmationDay: { date, isTomorrow },
    ...listed(rows, (row) => `no_show_risk:${row.id}`, (row) => ({
      person: { name: row.name, patientId: row.patientId, opportunityId: null },
      phone: revealPatientPhone(tenantId, row.patientId, row),
      referenceDate: civilDateOf(row.startsAt),
      valueCents: row.valueCents === null ? null : Number(row.valueCents),
      message: { templateKind: 'confirmation', date: civilDateOf(row.startsAt), time: civilTimeOf(row.startsAt) },
      appointmentId: row.id, startsAt: row.startsAt, previousNoShows: row.previousNoShows, procedureNames: row.procedureNames,
    })),
  };
}

/** Oportunidades em orçamento sem movimento há 3 dias civis ou mais. */
async function staleQuotes({ tx, tenantId, today, limit, among, departed }: Scope): Promise<ListResult> {
  const rows = await tx.select({
    total, opportunity: crmOpportunities, procedureName: procedures.name, patientId: patients.id, ...patientPhone,
    quotedCents: sql<number | null>`(select q.total_cents from quotes q where q.tenant_id = ${crmOpportunities.tenantId}
      and q.opportunity_id = ${crmOpportunities.id} and q.status = 'sent')`,
  }).from(crmOpportunities)
    .leftJoin(patients, and(eq(patients.tenantId, crmOpportunities.tenantId), eq(patients.id, crmOpportunities.patientId)))
    .leftJoin(procedures, and(eq(procedures.tenantId, crmOpportunities.tenantId), eq(procedures.id, crmOpportunities.procedureId)))
    .where(and(
      eq(crmOpportunities.tenantId, tenantId), isNull(crmOpportunities.deletedAt), isNull(patients.deletedAt),
      among && inArray(crmOpportunities.id, among.map(([id]) => id)),
      ...(departed ? [] : [
        eq(crmOpportunities.stage, 'quote'),
        sql`${crmOpportunities.lastMovedAt} < ${startOfDay(addDays(today, 1 - STALE_QUOTE_DAYS))}`,
        stillOpen(tenantId, sql`'stale_quote:' || ${crmOpportunities.id}::text`, quoteCycle, today),
      ]),
    ))
    .orderBy(asc(crmOpportunities.lastMovedAt), asc(crmOpportunities.id)).limit(limit);
  return listed(rows, ({ opportunity }) => `stale_quote:${opportunity.id}`, ({ opportunity, ...row }) => ({
    person: { name: opportunity.name, patientId: opportunity.patientId, opportunityId: opportunity.id },
    phone: revealOpportunityField(opportunity, 'phone') ?? (row.patientId ? revealPatientPhone(tenantId, row.patientId, row as PatientPhone) : null),
    referenceDate: civilDateOf(opportunity.lastMovedAt),
    // Com orçamento enviado, o valor em jogo é o dele, e não a estimativa do cartão.
    valueCents: row.quotedCents ?? opportunity.valueCents,
    message: { templateKind: 'recovery', amountCents: row.quotedCents ?? opportunity.valueCents },
    opportunityId: opportunity.id, lastMovedAt: opportunity.lastMovedAt, procedureName: row.procedureName,
  }));
}

/**
 * Por paciente e procedimento, o último atendimento realizado há mais dias que o intervalo de retorno, sem nenhum
 * agendamento em aberto de hoje em diante. O valor é o preço de catálogo da sessão.
 */
async function overdueReturns({ tx, tenantId, today, limit, among, departed }: Scope): Promise<ListResult> {
  const visit = tx.selectDistinctOn([attendances.patientId, attendances.procedureId], {
    id: attendances.id, patientId: attendances.patientId, procedureId: attendances.procedureId, performedAt: attendances.performedAt,
  }).from(attendances).where(and(eq(attendances.tenantId, tenantId), eq(attendances.status, 'performed')))
    .orderBy(attendances.patientId, attendances.procedureId, desc(attendances.performedAt), desc(attendances.id)).as('last_visit');
  const rows = await tx.select({
    total, performedAt: visit.performedAt, patientId: patients.id, name: patients.fullName, ...patientPhone,
    procedureId: procedures.id, procedureName: procedures.name, priceCents: procedures.priceCents, intervalDays: procedures.returnIntervalDays,
  }).from(visit)
    .innerJoin(procedures, and(
      eq(procedures.tenantId, tenantId), eq(procedures.id, visit.procedureId),
      ...(departed ? [] : [isNotNull(procedures.returnIntervalDays), eq(procedures.active, true)]),
    ))
    .innerJoin(patients, and(eq(patients.tenantId, tenantId), eq(patients.id, visit.patientId), isNull(patients.deletedAt)))
    .where(and(
      among && inArray(patients.id, among.map(([patientId]) => patientId)),
      ...(departed ? [] : [
        // Passaram mais dias civis que o intervalo.
        sql`${visit.performedAt} < ${startOfDay(sql`${today}::date - ${procedures.returnIntervalDays}`)}`,
        sql`not exists (select 1 from appointments next where next.tenant_id = ${tenantId} and next.patient_id = patients.id
          and next.deleted_at is null and next.status in ('planned', 'confirmed', 'rescheduled') and next.starts_at >= ${startOfDay(today)})`,
        stillOpen(tenantId, sql`'overdue_return:' || patients.id::text || ':' || procedures.id::text`, sql`${visit.id}::text`, today),
      ]),
    ))
    .orderBy(sql`${visit.performedAt} + make_interval(days => ${procedures.returnIntervalDays})`, asc(patients.id), asc(procedures.id)).limit(limit);
  return listed(rows, (row) => `overdue_return:${row.patientId}:${row.procedureId}`, (row) => ({
    person: { name: row.name, patientId: row.patientId, opportunityId: null },
    phone: revealPatientPhone(tenantId, row.patientId, row),
    referenceDate: civilDateOf(row.performedAt),
    valueCents: row.priceCents || null,
    message: { templateKind: 'return' },
    procedureId: row.procedureId, procedureName: row.procedureName, intervalDays: row.intervalDays,
    dueOn: dueOn(civilDateOf(row.performedAt), row.intervalDays),
  }));
}

/**
 * Acompanhamentos não cancelados com sessão realizada e saldo sem vencimento, pela mesma conta do "a receber". O que
 * tem data está em `overdue_installment` ou ainda vai vencer: a mesma dívida não é cobrada duas vezes.
 */
async function openBalances({ tx, tenantId, today, limit, among, departed }: Scope): Promise<ListResult> {
  const paid = paidByFollowup(tx, tenantId);
  const session = tx.selectDistinctOn([attendances.followupId], {
    id: attendances.id, followupId: attendances.followupId, performedAt: attendances.performedAt,
  }).from(attendances).where(and(eq(attendances.tenantId, tenantId), eq(attendances.status, 'performed'), isNotNull(attendances.followupId)))
    .orderBy(attendances.followupId, desc(attendances.performedAt), desc(attendances.id)).as('last_session');
  const rows = await tx.select({
    id: followups.id, offerName: followups.offerNameSnapshot, status: followups.status, priceCents: followups.priceCents,
    paidCents: sql<string>`coalesce(${paid.cents}, 0)`, performedAt: session.performedAt,
    patientId: patients.id, name: patients.fullName, ...patientPhone,
  }).from(followups)
    .innerJoin(session, eq(session.followupId, followups.id))
    .innerJoin(patients, and(eq(patients.tenantId, followups.tenantId), eq(patients.id, followups.patientId), isNull(patients.deletedAt)))
    .leftJoin(paid, eq(paid.followupId, followups.id))
    .where(and(
      eq(followups.tenantId, tenantId),
      among && inArray(followups.id, among.map(([id]) => id)),
      ...(departed ? [] : [
        sql`${followups.status} <> 'cancelled'`, sql`${outstandingCents(paid)} > 0`,
        stillOpen(tenantId, sql`'open_balance:' || ${followups.id}::text`, sql`${session.id}::text`, today),
      ]),
    ));
  const scheduleOf = await loadSchedules(tx, tenantId, rows.map((row) => row.id));
  const owed = rows.map((row) => ({
    ...row,
    undatedCents: settle({ priceCents: row.priceCents, paidCents: Number(row.paidCents), cancelled: row.status === 'cancelled', installments: scheduleOf(row.id), today }).undatedCents,
  })).filter((row) => departed || row.undatedCents > 0)
    .sort((one, other) => other.undatedCents - one.undatedCents || one.id.localeCompare(other.id));
  return counted(owed, limit, (row) => `open_balance:${row.id}`, (row) => ({
    person: { name: row.name, patientId: row.patientId, opportunityId: null },
    phone: revealPatientPhone(tenantId, row.patientId, row),
    referenceDate: civilDateOf(row.performedAt),
    // Quem já quitou não tem valor em jogo.
    valueCents: row.undatedCents || null,
    message: { templateKind: 'charge', amountCents: row.undatedCents || null },
    followupId: row.id, offerName: row.offerName,
  }));
}

/**
 * Acompanhamentos com parcela vencida em aberto, haja ou não sessão. A ocorrência é o vencimento mais antigo em
 * aberto: quitado ele, o seguinte traz o item de volta.
 */
async function lateInstallments({ tx, tenantId, today, limit, among, departed }: Scope): Promise<ListResult> {
  const paid = paidByFollowup(tx, tenantId);
  const rows = await tx.select({
    id: followups.id, offerName: followups.offerNameSnapshot, status: followups.status, priceCents: followups.priceCents,
    paidCents: sql<string>`coalesce(${paid.cents}, 0)`, patientId: patients.id, name: patients.fullName, ...patientPhone,
  }).from(followups)
    .innerJoin(patients, and(eq(patients.tenantId, followups.tenantId), eq(patients.id, followups.patientId), isNull(patients.deletedAt)))
    .leftJoin(paid, eq(paid.followupId, followups.id))
    .where(and(
      eq(followups.tenantId, tenantId),
      among && inArray(followups.id, among.map(([id]) => id)),
      ...(departed ? [] : [
        sql`${followups.status} <> 'cancelled'`, sql`${outstandingCents(paid)} > 0`,
        sql`exists (select 1 from followup_installments i where i.tenant_id = ${followups.tenantId} and i.followup_id = ${followups.id} and i.due_on < ${today})`,
      ]),
    ));
  const scheduleOf = await loadSchedules(tx, tenantId, rows.map((row) => row.id));
  const settled = rows.map((row) => ({
    ...row,
    ...settle({ priceCents: row.priceCents, paidCents: Number(row.paidCents), cancelled: row.status === 'cancelled', installments: scheduleOf(row.id), today }),
  }));
  const keyOf = (row: { id: string }) => `overdue_installment:${row.id}`;
  let late = settled;
  if (!departed) {
    // A ocorrência sai do cálculo; o que foi recuperado ou dispensado é filtrado pela mesma regra das outras listas.
    late = settled.filter((row) => row.overdueSince !== null);
    if (late.length) {
      const kept = await tx.execute(sql`select c.key from unnest(${sql.param(late.map(keyOf))}::text[], ${sql.param(late.map((row) => row.overdueSince))}::text[])
        as c(key, cycle) where ${stillOpen(tenantId, sql`c.key`, sql`c.cycle`, today)}`);
      const open = new Set(kept.rows.map((row) => row.key as string));
      late = late.filter((row) => open.has(keyOf(row)));
    }
  }
  late.sort((one, other) => (one.overdueSince ?? '').localeCompare(other.overdueSince ?? '') || one.id.localeCompare(other.id));
  return counted(late, limit, keyOf, (row) => ({
    person: { name: row.name, patientId: row.patientId, opportunityId: null },
    phone: revealPatientPhone(tenantId, row.patientId, row),
    // Quem já saiu da lista recebe a data da ocorrência em que foi chamado.
    referenceDate: row.overdueSince ?? today,
    valueCents: row.overdueCents || null,
    message: { templateKind: 'charge', amountCents: row.overdueCents || null },
    followupId: row.id, offerName: row.offerName,
    overdueInstallments: row.installments.filter((item) => item.status === 'overdue').length,
  }));
}

const LISTS: Record<RecoveryType, (scope: Scope) => Promise<ListResult>> = {
  no_show_risk: noShowRisk, stale_quote: staleQuotes, overdue_return: overdueReturns, open_balance: openBalances,
  overdue_installment: lateInstallments,
};

type ActionRow = typeof recoveryActions.$inferSelect;

/**
 * Contatos dos últimos 30 dias sem desfecho cujo item não está mais em nenhuma lista: a pessoa agendou, pagou,
 * confirmou. Lê na mesma fotografia das listas, para nada aparecer nos dois lugares.
 */
async function departedContacts(scope: Scope, types: RecoveryType[]) {
  const { tx, tenantId, today, limit } = scope;
  // A última ação vigente, se for contato recente, é também a última dentro da janela.
  const latest = tx.selectDistinctOn([recoveryActions.itemKey]).from(recoveryActions).where(and(
    eq(recoveryActions.tenantId, tenantId), isNull(recoveryActions.undoneAt), inArray(recoveryActions.type, types),
    sql`${recoveryActions.createdAt} >= ${startOfDay(addDays(today, 1 - CONTACT_DAYS))}`,
  )).orderBy(recoveryActions.itemKey, desc(recoveryActions.createdAt), desc(recoveryActions.id)).as('latest');
  const contacts: ActionRow[] = await tx.select().from(latest).where(and(
    eq(latest.action, 'contacted'),
    sql`not exists (select 1 from recovery_actions done where done.tenant_id = ${tenantId} and done.item_key = ${latest.itemKey}
      and done.cycle = ${latest.cycle} and done.action = 'recovered' and done.undone_at is null)`,
  )).orderBy(desc(latest.createdAt), desc(latest.id));

  const items = new Map<string, () => Item>();
  for (const type of types) {
    const among = contacts.filter((row) => row.type === type).map((row) => parseKey(row.itemKey).ids);
    if (!among.length) continue;
    const all = { ...scope, limit: NO_LIMIT, among };
    const current = new Set((await LISTS[type](all)).entries.map((entry) => entry.key));
    for (const { key, item } of (await LISTS[type]({ ...all, departed: true })).entries) if (!current.has(key)) items.set(key, item);
  }
  // Registro excluído ou paciente desativado não volta por aqui.
  const departed = contacts.filter((row) => items.has(row.itemKey));
  const page = departed.slice(0, limit);

  // A data de referência é a da ocorrência em que a pessoa foi chamada, não a de hoje.
  const sessionIds = page.filter((row) => row.type === 'overdue_return' || row.type === 'open_balance').map((row) => row.cycle);
  const sessions = new Map(sessionIds.length
    ? (await tx.select({ id: attendances.id, performedAt: attendances.performedAt }).from(attendances)
      .where(and(eq(attendances.tenantId, tenantId), inArray(attendances.id, sessionIds)))).map((row) => [row.id, row.performedAt])
    : []);

  return {
    total: departed.length,
    page: page.map((contact) => ({
      contact,
      item: (): Item => {
        const item = items.get(contact.itemKey)!();
        const session = contact.type === 'no_show_risk' || contact.type === 'stale_quote' ? new Date(Number(contact.cycle) * 1000) : sessions.get(contact.cycle);
        // Na parcela atrasada a ocorrência já é o dia do vencimento.
        const referenceDate = contact.type === 'overdue_installment' ? contact.cycle : session ? civilDateOf(session) : item.referenceDate;
        return { ...item, referenceDate, ...('dueOn' in item ? { dueOn: dueOn(referenceDate, item.intervalDays as number | null) } : {}) };
      },
    })),
  };
}

/** Uma fotografia do banco, em série na mesma conexão. Sem `crm.pipeline`, o orçamento parado não é lido. */
async function readRadar(tenantId: string, now: Date, limit: number, withContacts = false) {
  const pipeline = await hasEntitlement(tenantId, 'crm.pipeline');
  const types = RECOVERY_TYPES.filter((type) => type !== 'stale_quote' || pipeline);
  return getDatabase().transaction(async (tx) => {
    const scope = { tx, tenantId, now, today: civilDateOf(now), limit };
    const lists: Array<{ type: RecoveryType; available: boolean; result: ListResult | null }> = [];
    for (const type of RECOVERY_TYPES) {
      const available = types.includes(type);
      lists.push({ type, available, result: available ? await LISTS[type](scope) : null });
    }
    return { lists, contacts: withContacts ? await departedContacts(scope, types) : { total: 0, page: [] } };
  }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
}

/**
 * Itens em cada lista, para o painel do dia (bloco H). `null` quando a clínica não tem o radar; numa lista
 * indisponível no plano, `null` no lugar da contagem. Quem chama confere a permissão `crm`.
 */
export async function getRecoveryCounts(tenantId: string, now = new Date()): Promise<Record<RecoveryType, number | null> | null> {
  if (!(await hasEntitlement(tenantId, 'crm.recovery'))) return null;
  const { lists } = await readRadar(tenantId, now, 1);
  return Object.fromEntries(lists.map(({ type, result }) => [type, result?.count ?? null])) as Record<RecoveryType, number | null>;
}

async function recoveredInMonth(tenantId: string, now: Date) {
  const month = civilDateOf(now).slice(0, 7);
  const { start, end } = monthBoundsUtc(month);
  const [row] = await getDatabase().select({
    count: sql<string>`count(*)`, valueCents: sql<string>`coalesce(sum(${recoveryActions.valueCents}), 0)`,
  }).from(recoveryActions).where(and(
    eq(recoveryActions.tenantId, tenantId), eq(recoveryActions.action, 'recovered'), isNull(recoveryActions.undoneAt),
    gte(recoveryActions.createdAt, start), lt(recoveryActions.createdAt, end),
  ));
  return { month, count: Number(row!.count), valueCents: Number(row!.valueCents) };
}

const lastActionView = (row: ActionRow, names: Map<string, string>) => ({
  id: row.id, action: row.action, valueCents: row.valueCents, createdAt: row.createdAt,
  actor: { userId: row.actorUserId, name: names.get(row.actorUserId) ?? '' },
});

/** Última ação vigente de cada item, numa consulta só. */
async function lastActions(tenantId: string, keys: string[]) {
  const db = getDatabase();
  const rows = keys.length
    ? await db.selectDistinctOn([recoveryActions.itemKey]).from(recoveryActions)
      .where(and(eq(recoveryActions.tenantId, tenantId), inArray(recoveryActions.itemKey, keys), isNull(recoveryActions.undoneAt)))
      .orderBy(recoveryActions.itemKey, desc(recoveryActions.createdAt), desc(recoveryActions.id))
    : [];
  const names = await memberNames(db, rows.map((row) => row.actorUserId));
  return new Map(rows.map((row) => [row.itemKey, lastActionView(row, names)]));
}

function requireLimit(value: unknown) {
  if (value === undefined || value === '') return DEFAULT_LIMIT;
  const limit = typeof value === 'string' && /^\d{1,3}$/.test(value) ? Number(value) : 0;
  if (limit < 1 || limit > MAX_LIMIT) throw invalidInput(`Limite inválido: informe de 1 a ${MAX_LIMIT}.`, 'RECOVERY_LIMIT_INVALID');
  return limit;
}

export async function getRecovery(tenantId: string, limitInput?: unknown, now = new Date()) {
  const limit = requireLimit(limitInput);
  const [{ lists, contacts }, recovered, confirmationLinks, [clinic]] = await Promise.all([
    readRadar(tenantId, now, limit, true),
    recoveredInMonth(tenantId, now),
    hasEntitlement(tenantId, 'appointments.patient_confirmation'),
    getDatabase().select({ name: tenants.name }).from(tenants).where(eq(tenants.id, tenantId)),
  ]);
  const built = lists.map((list) => ({ ...list, items: list.result?.entries.map((entry) => entry.item()) ?? [] }));
  const [actions, contactNames] = await Promise.all([
    lastActions(tenantId, built.flatMap((list) => list.items.map((item) => item.key))),
    memberNames(getDatabase(), contacts.page.map(({ contact }) => contact.actorUserId)),
  ]);
  return {
    clinicName: clinic!.name,
    recovered,
    lists: built.map(({ type, available, result, items }) => {
      const { count = 0, entries: _entries, ...extra } = result ?? {};
      return {
        type, available, total: count,
        ...(type === 'no_show_risk' ? { confirmationLinkAvailable: confirmationLinks } : {}),
        ...extra,
        items: items.map((item) => ({ type, ...item, lastAction: actions.get(item.key) ?? null })),
      };
    }),
    recentContacts: {
      total: contacts.total,
      items: contacts.page.map(({ contact, item }) => ({
        type: contact.type as RecoveryType, ...item(), contactId: contact.id, lastAction: lastActionView(contact, contactNames),
      })),
    },
  };
}

// Ações

type Reference = {
  cycle: string;
  patientId: string | null;
  appointmentId?: string | null;
  opportunityId?: string | null;
  followupId?: string | null;
  procedureId?: string | null;
};

function parseKey(value: unknown) {
  const key = typeof value === 'string' ? value.toLowerCase() : '';
  const [type, ...ids] = key.split(':');
  const found = RECOVERY_TYPES.find((item) => item === type);
  if (!found || ids.length !== (found === 'overdue_return' ? 2 : 1) || !ids.every(isUuid)) {
    throw invalidInput('Item do radar inválido.', 'RECOVERY_KEY_INVALID');
  }
  return { key, type: found, ids: ids as [string, string] };
}

const latestSession = async (tx: Transaction, tenantId: string, where: SQL, ...preferred: SQL[]) => (await tx.select({ id: attendances.id, patientId: attendances.patientId })
  .from(attendances).where(and(eq(attendances.tenantId, tenantId), eq(attendances.status, 'performed'), where))
  .orderBy(...preferred, desc(attendances.performedAt), desc(attendances.id)).limit(1))[0];

/** O registro a que a chave se refere, sempre da clínica, e a ocorrência atual da situação. */
async function findReference(tx: Transaction, tenantId: string, type: RecoveryType, [first, second]: [string, string], today: string): Promise<Reference> {
  if (type === 'no_show_risk') {
    const [row] = await tx.select({ patientId: appointments.patientId, cycle: appointmentCycle }).from(appointments)
      .where(and(eq(appointments.tenantId, tenantId), eq(appointments.id, first), isNull(appointments.deletedAt)));
    if (!row) throw itemNotFound();
    return { ...row, appointmentId: first };
  }
  if (type === 'stale_quote') {
    const [row] = await tx.select({ patientId: crmOpportunities.patientId, cycle: quoteCycle }).from(crmOpportunities)
      .where(and(eq(crmOpportunities.tenantId, tenantId), eq(crmOpportunities.id, first), isNull(crmOpportunities.deletedAt)));
    if (!row) throw itemNotFound();
    return { ...row, opportunityId: first };
  }
  if (type === 'overdue_return') {
    // A ocorrência é o atendimento que venceu: marcar depois de o paciente já ter voltado não esconde o próximo retorno.
    const interval = sql`(select p.return_interval_days from procedures p where p.tenant_id = ${tenantId} and p.id = ${second})`;
    const overdue = sql`coalesce(${attendances.performedAt} < ${startOfDay(sql`${today}::date - ${interval}`)}, false) desc`;
    const session = await latestSession(tx, tenantId, and(eq(attendances.patientId, first), eq(attendances.procedureId, second))!, overdue);
    if (!session) throw itemNotFound();
    return { cycle: session.id, patientId: session.patientId, procedureId: second };
  }
  if (type === 'overdue_installment') {
    const [row] = await tx.select({ patientId: followups.patientId, priceCents: followups.priceCents, status: followups.status }).from(followups)
      .where(and(eq(followups.tenantId, tenantId), eq(followups.id, first)));
    if (!row) throw itemNotFound();
    const [paid] = await tx.select({ cents: sql<string>`coalesce(sum(${payments.amountCents}), 0)` }).from(payments)
      .where(and(eq(payments.tenantId, tenantId), eq(payments.followupId, first), isNull(payments.deletedAt)));
    const schedule = (await loadSchedules(tx, tenantId, [first]))(first);
    const { overdueSince } = settle({ priceCents: row.priceCents, paidCents: Number(paid!.cents), cancelled: row.status === 'cancelled', installments: schedule, today });
    // Quitado entre a lista e o clique: vale o último vencimento que passou.
    const cycle = overdueSince ?? schedule.filter((item) => item.dueOn < today).at(-1)?.dueOn;
    if (!cycle) throw itemNotFound();
    return { cycle, patientId: row.patientId, followupId: first };
  }
  const session = await latestSession(tx, tenantId, eq(attendances.followupId, first));
  if (!session) throw itemNotFound();
  return { cycle: session.id, patientId: session.patientId, followupId: first };
}

/** A ocorrência em que a pessoa foi chamada: marcar pelos chamados recentes vale para ela, não para uma nova. */
async function contactReference(tx: Transaction, tenantId: string, key: string, contactId: string): Promise<Reference> {
  const [row] = await tx.select().from(recoveryActions).where(and(
    eq(recoveryActions.tenantId, tenantId), eq(recoveryActions.id, contactId), eq(recoveryActions.itemKey, key),
    eq(recoveryActions.action, 'contacted'), isNull(recoveryActions.undoneAt),
  ));
  if (!row) throw notFound('Contato não encontrado.', 'RECOVERY_CONTACT_NOT_FOUND');
  const { cycle, patientId, appointmentId, opportunityId, followupId, procedureId } = row;
  return { cycle, patientId, appointmentId, opportunityId, followupId, procedureId };
}

/** Uma ação por item de cada vez: é o que impede o duplo clique de somar duas vezes. */
const lockItem = (tx: Transaction, tenantId: string, key: string) => tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`recovery:${tenantId}:${key}`}, 0))`);

const latestAction = async (tx: Transaction, tenantId: string, key: string) => (await tx.select().from(recoveryActions)
  .where(and(eq(recoveryActions.tenantId, tenantId), eq(recoveryActions.itemKey, key), isNull(recoveryActions.undoneAt)))
  .orderBy(desc(recoveryActions.createdAt), desc(recoveryActions.id)).limit(1))[0];

const actionResponse = (row: typeof recoveryActions.$inferSelect) => ({
  id: row.id, key: row.itemKey, type: row.type, action: row.action, valueCents: row.valueCents, createdAt: row.createdAt,
});

const auditDetail = (row: typeof recoveryActions.$inferSelect) => ({
  type: row.type, action: row.action, valueCents: row.valueCents, patientId: row.patientId, appointmentId: row.appointmentId,
  opportunityId: row.opportunityId, followupId: row.followupId, procedureId: row.procedureId,
});

/**
 * Registra o que foi feito com um item. Repetir não duplica (`created: false`): a recuperação vale uma vez por
 * ocorrência, a dispensa vigente é a mesma e o contato é um por dia.
 */
export async function recordRecoveryAction(actor: ClinicSession, body: unknown, now = new Date()) {
  const input = (body ?? {}) as Record<string, unknown>;
  const { key, type, ids } = parseKey(input.key);
  const action = RECOVERY_ACTIONS.find((item) => item === input.action);
  if (!action) throw invalidInput('Ação inválida.', 'RECOVERY_ACTION_INVALID');
  let valueCents: number | null = null;
  if (action === 'recovered') {
    const value = input.valueCents;
    if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0 || value > MAX_VALUE_CENTS) {
      throw invalidInput('Informe o valor recuperado, maior que zero.', 'RECOVERY_VALUE_INVALID');
    }
    valueCents = value;
  } else if (input.valueCents !== undefined && input.valueCents !== null) {
    throw invalidInput('O valor só acompanha a ação recuperado.', 'RECOVERY_VALUE_INVALID');
  }
  const contactId = input.contactId ?? null;
  if (contactId !== null && (action === 'contacted' || typeof contactId !== 'string' || !isUuid(contactId))) {
    throw invalidInput('Contato inválido.', 'RECOVERY_CONTACT_INVALID');
  }
  if (type === 'stale_quote') await requireEntitlement(actor.tenantId, 'crm.pipeline');

  return getDatabase().transaction(async (tx) => {
    await lockItem(tx, actor.tenantId, key);
    const today = civilDateOf(now);
    const reference = contactId === null
      ? await findReference(tx, actor.tenantId, type, ids, today)
      : await contactReference(tx, actor.tenantId, key, contactId as string);
    if (reference.patientId) await requireActivePatient(tx, actor.tenantId, reference.patientId);
    if (action === 'recovered') {
      const [existing] = await tx.select().from(recoveryActions).where(and(
        eq(recoveryActions.tenantId, actor.tenantId), eq(recoveryActions.itemKey, key), eq(recoveryActions.cycle, reference.cycle),
        eq(recoveryActions.action, 'recovered'), isNull(recoveryActions.undoneAt),
      ));
      if (existing) {
        if (existing.valueCents !== valueCents) throw conflict('Este item já foi marcado como recuperado com outro valor. Desfaça antes de corrigir.', 'RECOVERY_ALREADY_RECOVERED');
        return { created: false, action: actionResponse(existing) };
      }
    } else {
      const latest = await latestAction(tx, actor.tenantId, key);
      const repeated = latest?.action === action && (action === 'dismissed'
        ? civilDateOf(latest.createdAt) > addDays(today, -DISMISS_DAYS)
        : latest.cycle === reference.cycle && civilDateOf(latest.createdAt) === today);
      if (repeated) return { created: false, action: actionResponse(latest!) };
    }
    const [row] = await tx.insert(recoveryActions).values({
      ...reference, tenantId: actor.tenantId, type, itemKey: key, action, valueCents, actorUserId: actor.userId, createdAt: now,
    }).returning();
    await recordClinicAudit(tx, {
      tenantId: actor.tenantId, actorUserId: actor.userId, action: 'crm.recovery.action', targetType: 'recovery_action', targetId: row!.id, detail: auditDetail(row!),
    });
    return { created: true, action: actionResponse(row!) };
  });
}

/** Desfaz a última ação vigente de um item. Repetir é inofensivo. */
export async function undoRecoveryAction(actor: ClinicSession, id: string, now = new Date()) {
  const missing = () => notFound('Ação não encontrada.', 'RECOVERY_ACTION_NOT_FOUND');
  if (!isUuid(id)) throw missing();
  const byId = and(eq(recoveryActions.tenantId, actor.tenantId), eq(recoveryActions.id, id));
  return getDatabase().transaction(async (tx) => {
    const [found] = await tx.select({ itemKey: recoveryActions.itemKey }).from(recoveryActions).where(byId);
    if (!found) throw missing();
    await lockItem(tx, actor.tenantId, found.itemKey);
    const [current] = await tx.select().from(recoveryActions).where(byId);
    if (current!.undoneAt) return { id, undoneAt: current!.undoneAt };
    if ((await latestAction(tx, actor.tenantId, found.itemKey))?.id !== id) {
      throw conflict('Só a última ação do item pode ser desfeita.', 'RECOVERY_NOT_LAST_ACTION');
    }
    await tx.update(recoveryActions).set({ undoneAt: now, undoneByUserId: actor.userId }).where(byId);
    await recordClinicAudit(tx, {
      tenantId: actor.tenantId, actorUserId: actor.userId, action: 'crm.recovery.undo', targetType: 'recovery_action', targetId: id, detail: auditDetail(current!),
    });
    return { id, undoneAt: now };
  });
}
