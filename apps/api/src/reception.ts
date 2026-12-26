/** Recepção: fila de hoje, chegada do paciente e caixa do dia (ADR 0019). */
import { and, asc, eq, gte, inArray, isNull, lt, sql } from 'drizzle-orm';
import { appointmentItems, appointments, followups, getDatabase, patients, payments } from '@clinicare/db';
import type { ClinicSession } from './auth-routes';
import { civilDateOf, civilDayStart, nextCivilDate } from './civil-date';
import { requireCivilDate } from './finance-input';
import { outstandingCents, paidByFollowup } from './finance-overview';
import { isUuid, requireActiveOwner } from './patients';
import { PAYMENT_METHODS, type PaymentMethod } from './payments';
import { memberNames } from './professionals';
import { reservingStatuses } from './scheduling';

const notFound = () => Object.assign(new Error('Agendamento não encontrado.'), { status: 404 });
const notAllowed = (message: string) => Object.assign(new Error(message), { status: 409, code: 'ARRIVAL_NOT_ALLOWED' });
const awaitsService = (status: string) => (reservingStatuses as readonly string[]).includes(status);

/** Do primeiro instante do dia civil ao primeiro do seguinte, no fuso da clínica. */
const boundsOf = (date: string) => ({ start: civilDayStart(date), end: civilDayStart(nextCivilDate(date)) });

/** Saldo de cada paciente, pela mesma definição do "a receber". */
async function openBalances(tenantId: string, patientIds: string[]) {
  if (!patientIds.length) return new Map<string, number>();
  const db = getDatabase();
  const paid = paidByFollowup(db, tenantId);
  const rows = await db.select({ patientId: followups.patientId, cents: sql<string>`sum(${outstandingCents(paid)})` })
    .from(followups).leftJoin(paid, eq(paid.followupId, followups.id))
    .where(and(eq(followups.tenantId, tenantId), inArray(followups.patientId, patientIds), sql`${followups.status} <> 'cancelled'`))
    .groupBy(followups.patientId);
  return new Map(rows.map((row) => [row.patientId, Number(row.cents)]));
}

/** Agendamentos que têm item avulso: a cobrança dele só nasce com o atendimento (ADR 0018). */
async function withStandaloneItem(tenantId: string, appointmentIds: string[]) {
  if (!appointmentIds.length) return new Set<string>();
  const rows = await getDatabase().select({ appointmentId: appointmentItems.appointmentId }).from(appointmentItems)
    .where(and(eq(appointmentItems.tenantId, tenantId), inArray(appointmentItems.appointmentId, appointmentIds), isNull(appointmentItems.followupItemId)));
  return new Set(rows.map((row) => row.appointmentId));
}

/** A fila de hoje, em ordem de horário. O que é de cobrança só sai para quem tem `payments`. */
export async function getReceptionToday({ tenantId, permissions }: ClinicSession, now = new Date()) {
  const date = civilDateOf(now);
  const { start, end } = boundsOf(date);
  const db = getDatabase();
  const rows = await db.select({ appointment: appointments, patientName: patients.fullName }).from(appointments)
    .innerJoin(patients, and(eq(patients.tenantId, appointments.tenantId), eq(patients.id, appointments.patientId), isNull(patients.deletedAt)))
    .where(and(eq(appointments.tenantId, tenantId), isNull(appointments.deletedAt), gte(appointments.startsAt, start), lt(appointments.startsAt, end)))
    .orderBy(asc(appointments.startsAt), asc(appointments.id));
  const names = await memberNames(db, rows.map((row) => row.appointment.professionalUserId));
  const money = permissions.includes('payments')
    ? {
      balances: await openBalances(tenantId, [...new Set(rows.map((row) => row.appointment.patientId))]),
      standalone: await withStandaloneItem(tenantId, rows.map((row) => row.appointment.id)),
    }
    : null;
  return {
    date,
    appointments: rows.map(({ appointment, patientName }) => ({
      id: appointment.id,
      patient: { id: appointment.patientId, name: patientName },
      startsAt: appointment.startsAt,
      professional: appointment.professionalUserId
        ? { userId: appointment.professionalUserId, name: names.get(appointment.professionalUserId) ?? '' }
        : null,
      status: appointment.status,
      arrivedAt: appointment.arrivedAt,
      fitIn: appointment.fitIn,
      ...(money ? {
        openBalanceCents: money.balances.get(appointment.patientId) ?? 0,
        chargeOnAttendance: awaitsService(appointment.status) && money.standalone.has(appointment.id),
      } : {}),
    })),
  };
}

type Transaction = Parameters<Parameters<ReturnType<typeof getDatabase>['transaction']>[0]>[0];

/** Trava o paciente e depois o agendamento: chegadas simultâneas, falta e remarcação entram em fila. */
async function lockedAppointment(tx: Transaction, tenantId: string, id: string) {
  if (!isUuid(id)) throw notFound();
  await requireActiveOwner(tx, tenantId, appointments, id);
  const [row] = await tx.select().from(appointments)
    .where(and(eq(appointments.tenantId, tenantId), eq(appointments.id, id), isNull(appointments.deletedAt))).for('update');
  if (!row) throw notFound();
  return row;
}

async function writeArrival(tx: Transaction, tenantId: string, id: string, arrivedAt: Date | null, arrivedByUserId: string | null) {
  await tx.update(appointments).set({ arrivedAt, arrivedByUserId, updatedAt: new Date() })
    .where(and(eq(appointments.tenantId, tenantId), eq(appointments.id, id)));
}

export async function registerArrival({ tenantId, userId }: ClinicSession, id: string, now = new Date()) {
  return getDatabase().transaction(async (tx) => {
    const row = await lockedAppointment(tx, tenantId, id);
    if (!awaitsService(row.status) || civilDateOf(row.startsAt) !== civilDateOf(now)) {
      throw notAllowed('A chegada só pode ser registrada em um agendamento de hoje que ainda vai ser atendido.');
    }
    // Repetir não muda o horário já gravado.
    if (row.arrivedAt) return { id: row.id, status: row.status, arrivedAt: row.arrivedAt };
    await writeArrival(tx, tenantId, id, now, userId);
    return { id: row.id, status: row.status, arrivedAt: now };
  });
}

export async function undoArrival({ tenantId }: ClinicSession, id: string) {
  return getDatabase().transaction(async (tx) => {
    const row = await lockedAppointment(tx, tenantId, id);
    if (row.status === 'confirmed') throw notAllowed('O atendimento já foi registrado: a chegada não pode mais ser desfeita.');
    if (row.arrivedAt) await writeArrival(tx, tenantId, id, null, null);
    return { id: row.id, status: row.status, arrivedAt: null };
  });
}

type ByMethod = Record<PaymentMethod, number>;
const emptyByMethod = () => Object.fromEntries(PAYMENT_METHODS.map((method) => [method, 0])) as ByMethod;
const totalOf = (byMethod: ByMethod) => Object.values(byMethod).reduce((sum, cents) => sum + cents, 0);

/**
 * Caixa de um dia civil, pelo instante do recebimento. Sem `finance`, só entra o que a própria pessoa registrou,
 * e o corte é na consulta: o resto nem é somado.
 */
export async function getReceptionCash({ tenantId, userId, permissions }: ClinicSession, dateInput?: string, now = new Date()) {
  const date = dateInput === undefined ? civilDateOf(now) : requireCivilDate(dateInput, 'Data');
  const { start, end } = boundsOf(date);
  const clinicWide = permissions.includes('finance');
  const db = getDatabase();
  const rows = await db.select({ userId: payments.recordedByUserId, method: payments.method, cents: sql<string>`sum(${payments.amountCents})` })
    .from(payments)
    .where(and(
      eq(payments.tenantId, tenantId), isNull(payments.deletedAt), gte(payments.receivedAt, start), lt(payments.receivedAt, end),
      clinicWide ? undefined : eq(payments.recordedByUserId, userId),
    ))
    .groupBy(payments.recordedByUserId, payments.method);

  const byMethod = emptyByMethod();
  const people = new Map<string | null, ByMethod>();
  for (const row of rows) {
    const method = row.method as PaymentMethod;
    byMethod[method] += Number(row.cents);
    const own = people.get(row.userId) ?? emptyByMethod();
    own[method] += Number(row.cents);
    people.set(row.userId, own);
  }
  const cash = { date, scope: clinicWide ? 'clinic' as const : 'own' as const, byMethod, totalCents: totalOf(byMethod) };
  if (!clinicWide) return cash;

  const names = await memberNames(db, [...people.keys()]);
  const byPerson = [...people].map(([id, own]) => ({ userId: id, name: id ? names.get(id) ?? '' : null, byMethod: own, totalCents: totalOf(own) }))
    // Por nome; o que não tem registro de quem recebeu fica por último.
    .sort((one, other) => Number(one.name === null) - Number(other.name === null) || (one.name ?? '').localeCompare(other.name ?? '', 'pt-BR'));
  return { ...cash, byPerson };
}
