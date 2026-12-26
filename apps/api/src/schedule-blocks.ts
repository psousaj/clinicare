/**
 * Bloqueios da agenda e o conflito de horário (ADR 0020). Quem cria ou muda horário, de agendamento ou de bloqueio,
 * toma a trava da agenda da clínica antes de qualquer outra: a ordem é agenda, paciente, acompanhamento.
 */
import { and, asc, eq, gt, gte, inArray, isNull, lt, lte, ne, or, sql } from 'drizzle-orm';
import {
  appointments, buildProtectedAad, decryptValue, encryptValue, getDatabase, patients, scheduleBlocks,
} from '@clinicare/db';
import type { ClinicSession } from './auth-routes';
import { civilDateOf, civilDayStart, civilTimeOf, nextCivilDate } from './civil-date';
import { requireCivilDate } from './finance-input';
import { isUuid, notOfArchivedPatient } from './patients';
import { memberNames, requireAttendingMember } from './professionals';
import { blockOccurrences, blocksInterval, weekdayOf, type BlockSchedule, type Interval } from './schedule-block-occurrences';

type Transaction = Parameters<Parameters<ReturnType<typeof getDatabase>['transaction']>[0]>[0];
type Executor = Pick<ReturnType<typeof getDatabase>, 'select'>;
type BlockRow = typeof scheduleBlocks.$inferSelect;

export const TITLE_LIMIT = 120;
/** Maior período que a consulta de ocorrências aceita, em dias, com as duas pontas. */
export const RANGE_LIMIT_DAYS = 62;
/** O que ainda vai acontecer ocupa a agenda. Os mesmos estados de `reservingStatuses`. */
const OPEN = ['planned', 'rescheduled'];

export async function lockSchedule(tx: Transaction, tenantId: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`schedule:${tenantId}`}, 0))`);
}

const aad = (tenantId: string, id: string) => buildProtectedAad(tenantId, 'schedule_blocks', id, 'title');
const encryptedTitle = (tenantId: string, id: string, title: string) => {
  const value = encryptValue(title, aad(tenantId, id));
  return { titleCiphertext: value.ciphertext, titleNonce: value.nonce, titleKeyVersion: value.keyVersion };
};
const titleOf = (row: BlockRow) => decryptValue(
  { ciphertext: row.titleCiphertext, nonce: row.titleNonce, keyVersion: row.titleKeyVersion }, aad(row.tenantId, row.id),
);

/** Do profissional e da clínica toda. Agendamento sem profissional só é alcançado pelo bloqueio da clínica. */
const appliesTo = (professionalUserId: string | null) => or(
  isNull(scheduleBlocks.professionalUserId),
  professionalUserId === null ? undefined : eq(scheduleBlocks.professionalUserId, professionalUserId),
);
/** Os que podem ter ocorrência entre dois dias civis. */
const activeBetween = (from: string, to: string) => and(
  lte(scheduleBlocks.startsOn, to), or(isNull(scheduleBlocks.endsOn), gte(scheduleBlocks.endsOn, from)),
);

export type Slot = Interval & { professionalUserId: string | null; appointmentId?: string };

const refused = (message: string, code: 'SCHEDULE_BLOCKED' | 'SCHEDULE_OVERLAP') => Object.assign(new Error(message), { status: 409, code });
const hours = ({ startsAt, endsAt }: Interval) => `${civilTimeOf(startsAt)} às ${civilTimeOf(endsAt)}`;

/** A recusa que o horário pede, ou `null` se está livre. Não diz de quem é o outro horário. */
async function conflictOf(tx: Transaction, tenantId: string, slot: Slot) {
  const blocks = await tx.select().from(scheduleBlocks).where(and(
    eq(scheduleBlocks.tenantId, tenantId), appliesTo(slot.professionalUserId), activeBetween(civilDateOf(slot.startsAt), civilDateOf(slot.endsAt)),
  )).orderBy(asc(scheduleBlocks.startMinute), asc(scheduleBlocks.id));
  const block = blocks.find((row) => blocksInterval(row, slot));
  if (block) return refused(`Este horário está bloqueado: ${titleOf(block)}.`, 'SCHEDULE_BLOCKED');
  const [other] = await tx.select({ startsAt: appointments.startsAt, endsAt: appointments.endsAt }).from(appointments).where(and(
    eq(appointments.tenantId, tenantId), inArray(appointments.status, OPEN), isNull(appointments.deletedAt),
    slot.professionalUserId === null ? isNull(appointments.professionalUserId) : eq(appointments.professionalUserId, slot.professionalUserId),
    lt(appointments.startsAt, slot.endsAt), gt(appointments.endsAt, slot.startsAt),
    slot.appointmentId ? ne(appointments.id, slot.appointmentId) : undefined,
    notOfArchivedPatient(tenantId, appointments.patientId),
  )).orderBy(asc(appointments.startsAt), asc(appointments.id)).limit(1);
  return other ? refused(`Já há outro agendamento neste horário, das ${hours(other)}.`, 'SCHEDULE_OVERLAP') : null;
}

/**
 * O valor de `fitIn` a gravar: falso em horário livre; verdadeiro em horário ocupado marcado como encaixe. Ocupado
 * sem encaixe é recusado. Chame com a trava da agenda já tomada.
 */
export async function resolveFitIn(tx: Transaction, tenantId: string, slot: Slot, requested: boolean) {
  const conflict = await conflictOf(tx, tenantId, slot);
  if (conflict && !requested) throw conflict;
  return !!conflict;
}

const invalid = (fields: Record<string, string>) => Object.assign(new Error('Revise os campos do bloqueio.'), { status: 400, code: 'SCHEDULE_BLOCK_INVALID', fields });
const notFound = () => Object.assign(new Error('Bloqueio não encontrado.'), { status: 404, code: 'SCHEDULE_BLOCK_NOT_FOUND' });

const isDate = (value: unknown): value is string => {
  try { requireCivilDate(value, 'Data'); return true; } catch { return false; }
};
const isMinute = (value: unknown, min: number, max: number): value is number => Number.isInteger(value) && (value as number) >= min && (value as number) <= max;

type BlockContent = BlockSchedule & { title: string; professionalUserId: string | null };

/** O corpo de criar e de substituir. Sem repetição e sem `endsOn`, o bloqueio é de um dia só. */
export function blockContent(input: unknown): BlockContent {
  const body = (input ?? {}) as Record<string, unknown>;
  const fields: Record<string, string> = {};
  const title = typeof body.title === 'string' ? body.title.trim() : '';
  if (!title || title.length > TITLE_LIMIT) fields.title = `Informe um título de até ${TITLE_LIMIT} caracteres.`;
  const professionalUserId = body.professionalUserId ?? null;
  if (professionalUserId !== null && typeof professionalUserId !== 'string') fields.professionalUserId = 'Profissional inválido.';
  const given = body.weekdays ?? [];
  const weekdays = Array.isArray(given) && given.every((day) => isMinute(day, 0, 6)) ? [...new Set(given as number[])].sort() : null;
  if (!weekdays) fields.weekdays = 'Dias da semana inválidos: use de 0 (domingo) a 6 (sábado).';
  if (!isDate(body.startsOn)) fields.startsOn = 'Informe o primeiro dia (AAAA-MM-DD).';
  if (body.endsOn != null && !isDate(body.endsOn)) fields.endsOn = 'Último dia inválido (AAAA-MM-DD).';
  else if (isDate(body.startsOn) && isDate(body.endsOn) && body.endsOn < body.startsOn) fields.endsOn = 'O último dia não pode ser antes do primeiro.';
  if (!isMinute(body.startMinute, 0, 1439)) fields.startMinute = 'Horário de início inválido.';
  if (!isMinute(body.endMinute, 1, 1440) || (isMinute(body.startMinute, 0, 1439) && body.endMinute <= body.startMinute)) fields.endMinute = 'O fim deve ser depois do início.';
  if (Object.keys(fields).length) throw invalid(fields);
  const startsOn = body.startsOn as string;
  const content = {
    title, professionalUserId: professionalUserId as string | null, weekdays: weekdays!, startsOn,
    endsOn: (body.endsOn as string | null | undefined) ?? (weekdays!.length ? null : startsOn),
    startMinute: body.startMinute as number, endMinute: body.endMinute as number,
  };
  // Intervalo curto em que nenhum dia escolhido cai: o bloqueio nunca valeria.
  if (content.weekdays.length && content.endsOn && !hasWeekday(content)) throw invalid({ weekdays: 'Nenhum dia do período cai nos dias escolhidos.' });
  return content;
}

function hasWeekday({ startsOn, endsOn, weekdays }: BlockSchedule) {
  for (let date = startsOn, seen = 0; date <= endsOn! && seen < 7; date = nextCivilDate(date), seen++) if (weekdays.includes(weekdayOf(date))) return true;
  return false;
}

const blockResponse = (row: BlockRow, names: Map<string, string>) => ({
  id: row.id, title: titleOf(row), professionalUserId: row.professionalUserId,
  professionalName: row.professionalUserId ? names.get(row.professionalUserId) ?? null : null,
  startsOn: row.startsOn, endsOn: row.endsOn, weekdays: row.weekdays, startMinute: row.startMinute, endMinute: row.endMinute,
});
const respond = async (executor: Executor, row: BlockRow) => blockResponse(row, await memberNames(executor, [row.professionalUserId]));

/** Os agendamentos em aberto, ainda por terminar, que caem no bloqueio. Só informa: nada é alterado. */
async function affectedBy(tx: Transaction, tenantId: string, block: BlockContent, now: Date) {
  const rows = await tx.select({ appointment: appointments, patientName: patients.fullName }).from(appointments)
    .innerJoin(patients, and(eq(patients.tenantId, appointments.tenantId), eq(patients.id, appointments.patientId), isNull(patients.deletedAt)))
    .where(and(
      eq(appointments.tenantId, tenantId), inArray(appointments.status, OPEN), isNull(appointments.deletedAt),
      gt(appointments.endsAt, now), gt(appointments.endsAt, civilDayStart(block.startsOn)),
      block.endsOn ? lt(appointments.startsAt, civilDayStart(nextCivilDate(block.endsOn))) : undefined,
      block.professionalUserId === null ? undefined : eq(appointments.professionalUserId, block.professionalUserId),
    ))
    .orderBy(asc(appointments.startsAt), asc(appointments.id));
  const hit = rows.filter(({ appointment }) => blocksInterval(block, appointment));
  const names = await memberNames(tx, hit.map(({ appointment }) => appointment.professionalUserId));
  return hit.map(({ appointment, patientName }) => ({
    id: appointment.id, patientId: appointment.patientId, patientName,
    professionalUserId: appointment.professionalUserId,
    professionalName: appointment.professionalUserId ? names.get(appointment.professionalUserId) ?? null : null,
    startsAt: appointment.startsAt, endsAt: appointment.endsAt,
  }));
}

/** Ocorrências do período, em ordem de início. Cada uma leva o bloqueio inteiro, para a tela poder editar. */
export async function listBlockOccurrences(tenantId: string, fromInput: unknown, toInput: unknown) {
  const from = requireCivilDate(fromInput, 'Data inicial'), to = requireCivilDate(toInput, 'Data final');
  const days = (Date.parse(to) - Date.parse(from)) / 86_400_000 + 1;
  if (days < 1 || days > RANGE_LIMIT_DAYS) throw Object.assign(new Error(`Consulte um período de 1 a ${RANGE_LIMIT_DAYS} dias.`), { status: 400, code: 'PERIOD_INVALID' });
  const db = getDatabase();
  const rows = await db.select().from(scheduleBlocks).where(and(eq(scheduleBlocks.tenantId, tenantId), activeBetween(from, to)))
    .orderBy(asc(scheduleBlocks.startMinute), asc(scheduleBlocks.id));
  const names = await memberNames(db, rows.map((row) => row.professionalUserId));
  return rows.flatMap((row) => {
    const block = blockResponse(row, names);
    return [...blockOccurrences(row, from, to)].map((occurrence) => ({ ...block, ...occurrence }));
  }).sort((one, other) => one.startsAt.getTime() - other.startsAt.getTime());
}

export async function createScheduleBlock({ tenantId, userId }: ClinicSession, input: unknown, now = new Date()) {
  const content = blockContent(input);
  return getDatabase().transaction(async (tx) => {
    await lockSchedule(tx, tenantId);
    if (content.professionalUserId !== null) await requireAttendingMember(tx, tenantId, content.professionalUserId);
    const id = crypto.randomUUID();
    const { title, ...values } = content;
    const [row] = await tx.insert(scheduleBlocks)
      .values({ id, tenantId, createdByUserId: userId, ...values, weekdays: [...values.weekdays], ...encryptedTitle(tenantId, id, title) }).returning();
    return { block: await respond(tx, row!), affectedAppointments: await affectedBy(tx, tenantId, content, now) };
  });
}

const owned = (tenantId: string, id: string) => {
  if (!isUuid(id)) throw notFound();
  return and(eq(scheduleBlocks.tenantId, tenantId), eq(scheduleBlocks.id, id));
};

export async function updateScheduleBlock({ tenantId }: ClinicSession, id: string, input: unknown, now = new Date()) {
  const content = blockContent(input);
  const where = owned(tenantId, id);
  return getDatabase().transaction(async (tx) => {
    await lockSchedule(tx, tenantId);
    const [current] = await tx.select().from(scheduleBlocks).where(where);
    if (!current) throw notFound();
    // Só a troca é validada: o bloqueio de quem saiu da equipe ainda pode ser ajustado.
    if (content.professionalUserId !== null && content.professionalUserId !== current.professionalUserId) {
      await requireAttendingMember(tx, tenantId, content.professionalUserId);
    }
    const { title, ...values } = content;
    const [row] = await tx.update(scheduleBlocks)
      .set({ ...values, weekdays: [...values.weekdays], ...encryptedTitle(tenantId, id, title), updatedAt: new Date() }).where(where).returning();
    return { block: await respond(tx, row!), affectedAppointments: await affectedBy(tx, tenantId, content, now) };
  });
}

export async function deleteScheduleBlock({ tenantId }: ClinicSession, id: string) {
  const where = owned(tenantId, id);
  return getDatabase().transaction(async (tx) => {
    await lockSchedule(tx, tenantId);
    const rows = await tx.delete(scheduleBlocks).where(where).returning({ id: scheduleBlocks.id });
    if (!rows.length) throw notFound();
    return { deleted: true as const };
  });
}
