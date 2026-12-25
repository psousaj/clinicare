/**
 * Painel do dia (spec, seção H): uma leitura só, no dia civil da clínica. O que a pessoa não pode ver fica fora da
 * resposta, nunca zerado. Cada fonte é lida por si: a que falhar sai em `unavailable`, para a tela inicial continuar
 * servindo a agenda e ninguém ler falha como "nada a fazer".
 */
import { and, asc, desc, eq, gte, inArray, isNull, lt, sql } from 'drizzle-orm';
import { appointments, attendances, followups, getDatabase, patients, payments } from '@clinicare/db';
import { countPendingConfirmations } from './appointment-confirmations';
import type { ClinicSession } from './auth-routes';
import { civilDateOf, civilDayStart, civilTimeOf, clinicTimeZone, nextCivilDate } from './civil-date';
import { countNewSiteOpportunities } from './crm';
import { hasEntitlement } from './entitlements';
import { countExpensesDue } from './expenses';
import { outstandingCents, paidByFollowup } from './finance-overview';
import { logger } from './logger';
import { notOfArchivedPatient } from './patients';
import type { Permission } from './permissions';
import { countAcceptedQuotes } from './quote-reads';
import { readDebts } from './receivables';
import { getRecoveryCounts } from './recovery';
import type { SaasFeature } from './saas-plans';
import { listAppointments } from './scheduling';
import { countPendingRepresentativeSignatures } from './signatures';

type Day = { date: string; start: Date; end: Date };

/** Os mesmos agendamentos da agenda, para todos que a veem: o profissional também vê os da equipe. */
async function readAgenda(tenantId: string, { start, end }: Day) {
  const rows = await listAppointments(tenantId, start, end, false);
  const names = new Map(rows.length
    ? (await getDatabase().select({ id: patients.id, fullName: patients.fullName }).from(patients)
      .where(and(eq(patients.tenantId, tenantId), inArray(patients.id, rows.map((row) => row.patientId))))).map((row) => [row.id, row.fullName])
    : []);
  return rows.map((row) => ({
    appointmentId: row.id,
    startsAt: row.startsAt,
    endsAt: row.endsAt,
    time: civilTimeOf(row.startsAt),
    patient: { id: row.patientId, name: names.get(row.patientId) ?? '' },
    professional: row.professionalUserId ? { userId: row.professionalUserId, name: row.professionalName ?? '' } : null,
    procedures: [...row.items]
      .sort((one, other) => one.createdAt.getTime() - other.createdAt.getTime() || one.id.localeCompare(other.id))
      .map((item) => ({ name: item.procedureName, quantity: item.quantity })),
    status: row.status,
    patientConfirmedAt: row.patientConfirmedAt,
    fitIn: row.fitIn,
  }));
}

/** Quem foi atendido hoje e deve: o saldo dos acompanhamentos com sessão realizada, como no radar. */
async function receivablesOfTheDay(tenantId: string, { start, end }: Day) {
  const db = getDatabase();
  const paid = paidByFollowup(db, tenantId);
  const balance = sql<string>`sum(${outstandingCents(paid)})`;
  const attendedToday = db.select({ patientId: attendances.patientId }).from(attendances).where(and(
    eq(attendances.tenantId, tenantId), eq(attendances.status, 'performed'), gte(attendances.performedAt, start), lt(attendances.performedAt, end),
  ));
  const rows = await db.select({ patientId: patients.id, name: patients.fullName, balanceCents: balance }).from(followups)
    .innerJoin(patients, and(eq(patients.tenantId, followups.tenantId), eq(patients.id, followups.patientId)))
    .leftJoin(paid, eq(paid.followupId, followups.id))
    .where(and(
      eq(followups.tenantId, tenantId), isNull(patients.deletedAt), sql`${followups.status} <> 'cancelled'`, inArray(followups.patientId, attendedToday),
      sql`exists (select 1 from attendances done where done.tenant_id = followups.tenant_id and done.followup_id = followups.id and done.status = 'performed')`,
    ))
    .groupBy(patients.id, patients.fullName)
    .having(sql`${balance} > 0`)
    .orderBy(desc(balance), asc(patients.fullName), asc(patients.id));
  return rows.map((row) => ({ ...row, balanceCents: Number(row.balanceCents) }));
}

async function receivedOfTheDay(tenantId: string, { start, end }: Day) {
  const [row] = await getDatabase().select({ cents: sql<string>`coalesce(sum(${payments.amountCents}), 0)` }).from(payments)
    .where(and(eq(payments.tenantId, tenantId), isNull(payments.deletedAt), gte(payments.receivedAt, start), lt(payments.receivedAt, end)));
  return Number(row!.cents);
}

/** Recebido e somas são totais da clínica (`finance`); a lista por paciente é de quem cobra (`payments`). */
async function readPayments(tenantId: string, day: Day, finance: boolean) {
  const [receivables, receivedTodayCents] = await Promise.all([
    receivablesOfTheDay(tenantId, day),
    finance ? receivedOfTheDay(tenantId, day) : undefined,
  ]);
  return {
    receivables,
    ...(receivedTodayCents === undefined ? {} : {
      receivedTodayCents, receivableTotalCents: receivables.reduce((sum, row) => sum + row.balanceCents, 0),
    }),
  };
}

/** Sem baixa: já terminou e continua planejado ou remarcado, como na agenda. */
async function overdueAppointments(tenantId: string, now: Date) {
  const [row] = await getDatabase().select({ count: sql<string>`count(*)`, oldest: sql<string | null>`extract(epoch from min(${appointments.startsAt}))` })
    .from(appointments).where(and(
      eq(appointments.tenantId, tenantId), isNull(appointments.deletedAt), inArray(appointments.status, ['planned', 'rescheduled']),
      lt(appointments.endsAt, now), notOfArchivedPatient(tenantId, appointments.patientId),
    ));
  return { count: Number(row!.count), oldestDate: row!.oldest === null ? null : civilDateOf(new Date(Number(row!.oldest) * 1000)) };
}

type Todo = { type: string; count: number; target: Record<string, string> } & Record<string, unknown>;

/** Do mais urgente ao que pode esperar. */
const URGENCY = [
  // Vence hoje: o agendamento é de amanhã (ou do próximo dia aberto).
  'appointment_confirmations', 'radar_no_show_risk',
  // Alguém esperando resposta.
  'site_opportunities', 'accepted_quotes',
  // Registro do que já aconteceu, que trava sessões, saldo e contratos.
  'overdue_appointments', 'representative_signatures',
  'expenses_due', 'overdue_installments',
  // Recuperação: dinheiro já devido antes de venda a retomar.
  'radar_open_balance', 'radar_stale_quote', 'radar_overdue_return',
];
const RADAR_LISTS = ['no_show_risk', 'open_balance', 'stale_quote', 'overdue_return'] as const;

export async function getDashboardToday(actor: ClinicSession, now = new Date()) {
  const { tenantId } = actor;
  const can = (permission: Permission) => actor.permissions.includes(permission);
  const has = (feature: SaasFeature) => hasEntitlement(tenantId, feature);
  const date = civilDateOf(now);
  const day = { date, start: civilDayStart(date), end: civilDayStart(nextCivilDate(date)) };
  const unavailable: string[] = [];
  const todo: Todo[] = [];

  async function attempt<T>(source: string, load: () => Promise<T>): Promise<T | undefined> {
    try {
      return await load();
    } catch (error) {
      // Só nome e código: a mensagem de uma falha de banco pode carregar dados.
      logger.error('dashboard.source_failed', {
        tenantId, source, errorName: error instanceof Error ? error.name : 'UnknownError',
        ...(error && typeof error === 'object' && 'code' in error ? { errorCode: String(error.code) } : {}),
      });
      unavailable.push(source);
      return undefined;
    }
  }
  const add = (type: string, count: number, target: Todo['target'], extra: Record<string, unknown> = {}) => {
    if (count > 0) todo.push({ type, count, target, ...extra });
  };

  const [agenda, money] = await Promise.all([
    can('schedule') ? attempt('agenda', () => readAgenda(tenantId, day)) : undefined,
    can('payments') ? attempt('payments', () => readPayments(tenantId, day, can('finance'))) : undefined,

    can('payments') && attempt('overdue_installments', async () => {
      // Sem exigir `finance.installments`: o cronograma gravado continua valendo. A soma é de `finance`.
      const overdue = (await readDebts(getDatabase(), tenantId, date, { dueBefore: date }))
        .flatMap((debt) => debt.installments.filter((item) => item.status === 'overdue'));
      add('overdue_installments', overdue.length, { area: 'receivables', status: 'overdue' },
        can('finance') ? { amountCents: overdue.reduce((sum, item) => sum + item.openCents, 0) } : {});
    }),

    can('schedule') && attempt('overdue_appointments', async () => {
      const { count, oldestDate } = await overdueAppointments(tenantId, now);
      add('overdue_appointments', count, { area: 'appointments', view: 'overdue', ...(oldestDate ? { from: oldestDate } : {}) });
    }),

    can('schedule') && attempt('appointment_confirmations', async () => {
      if (!(await has('appointments.patient_confirmation'))) return;
      const { count, date: confirmationDate, isTomorrow } = await countPendingConfirmations(tenantId, now);
      add('appointment_confirmations', count, { area: 'appointments', view: 'confirmations', date: confirmationDate }, { date: confirmationDate, isTomorrow });
    }),

    can('crm') && attempt('radar', async () => {
      const counts = await getRecoveryCounts(tenantId, now);
      if (!counts) return;
      // O risco de falta são as mesmas pessoas das confirmações do dia: só entra quando elas não estão no painel.
      const confirmations = await has('appointments.patient_confirmation');
      for (const list of RADAR_LISTS) {
        if (list !== 'no_show_risk' || !confirmations) add(`radar_${list}`, counts[list] ?? 0, { area: 'recovery', list });
      }
    }),

    can('crm') && attempt('site_opportunities', async () => {
      if (await has('crm.pipeline')) add('site_opportunities', await countNewSiteOpportunities(tenantId), { area: 'opportunities', stage: 'new', origin: 'site' });
    }),

    can('crm') && attempt('accepted_quotes', async () => {
      // Só quem ainda pode abrir: sem o recurso, a pendência não teria saída.
      if (await has('sales.quotes')) add('accepted_quotes', await countAcceptedQuotes(tenantId), { area: 'opportunities', stage: 'won' });
    }),

    can('clinic.manage') && attempt('representative_signatures', async () => {
      if (await has('dashboard.document_tasks')) add('representative_signatures', await countPendingRepresentativeSignatures(tenantId), { area: 'signatures' });
    }),

    can('finance') && attempt('expenses_due', async () => {
      if (await has('finance.reports')) add('expenses_due', await countExpensesDue(tenantId, date), { area: 'expenses', status: 'open' });
    }),
  ]);

  return {
    date,
    timeZone: clinicTimeZone(),
    ...(agenda ? { agenda } : {}),
    ...(money ? { payments: money } : {}),
    todo: todo.sort((one, other) => URGENCY.indexOf(one.type) - URGENCY.indexOf(other.type)),
    unavailable: unavailable.sort(),
  };
}
