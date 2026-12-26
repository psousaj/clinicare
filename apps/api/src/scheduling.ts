import { and, asc, desc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import {
  buildProtectedAad, decryptValue, encryptValue, getDatabase,
  followupItems, followups, procedures, appointments, appointmentItems, attendances, attendancePhotos,
} from '@clinicare/db';
import { downloadUrl, uploadUrl, newObjectKey, parseObjectKey, isRecentUpload, RESEND_UPLOAD_MESSAGE } from './storage';
import { civilDateOf } from './civil-date';
import { notOfArchivedPatient, requireActiveOwner, requireActivePatient } from './patients';
import { memberNames, requireAttendingMember } from './professionals';
import { patientConfirmations, revokeAppointmentConfirmation } from './appointment-confirmations';
import { lockSchedule, resolveFitIn } from './schedule-blocks';
import { paymentsByAppointment } from './payments';

const invalid = (message: string) => Object.assign(new Error(message), { status: 400 });
const notFound = (message: string) => Object.assign(new Error(message), { status: 404 });
const conflict = (message: string) => Object.assign(new Error(message), { status: 409 });
const activeAppointmentStatuses = ['planned', 'confirmed', 'rescheduled'] as const;
/** Só o que ainda vai acontecer segura sessão: a do agendamento confirmado já está em `sessionsPerformed`. */
export const reservingStatuses = ['planned', 'rescheduled'] as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const idShape = (row: any) => ({ ...row, _id: row.id });
const photoShape = (tenantId: string, row: any) => ({ id: row.id, _id: row.id, attendanceId: row.attendanceId, objectKey: row.objectKey, contentHash: row.contentHash, phase: row.phase, notes: unprotect(row, tenantId, 'attendance_photos', row.id, 'notes'), createdAt: row.createdAt });
const validUuid = (value: unknown): value is string => typeof value === 'string' && UUID.test(value);
const uploadSecret = () => {
  const secret = process.env.UPLOAD_SIGNING_KEY;
  if (!secret) throw new Error('UPLOAD_SIGNING_KEY is required for photo uploads.');
  return secret;
};
const photoUploadToken = (tenantId: string, attendanceId: string, key: string, contentHash = '') => createHmac('sha256', uploadSecret()).update(`${tenantId}:${attendanceId}:${key}:${contentHash}`).digest('base64url');

const protect = (tenantId: string, table: string, id: string, column: string, value: unknown) => {
  if (value == null || (typeof value === 'string' && !value.trim())) return { [`${column}Ciphertext`]: null, [`${column}Nonce`]: null, [`${column}KeyVersion`]: null };
  const encrypted = encryptValue(typeof value === 'string' ? value : JSON.stringify(value), buildProtectedAad(tenantId, table, id, column));
  return { [`${column}Ciphertext`]: encrypted.ciphertext, [`${column}Nonce`]: encrypted.nonce, [`${column}KeyVersion`]: encrypted.keyVersion };
};

function unprotect(row: any, tenantId: string, table: string, id: string, column: string): unknown {
  const ciphertext = row[`${column}Ciphertext`], nonce = row[`${column}Nonce`], keyVersion = row[`${column}KeyVersion`];
  if (!ciphertext) return null;
  if (!nonce || !keyVersion) throw new Error(`Invalid encrypted ${table} ${column} value.`);
  const value = decryptValue({ ciphertext, nonce, keyVersion }, buildProtectedAad(tenantId, table, id, column));
  if (column === 'data') {
    try { return JSON.parse(value); } catch { return value; }
  }
  return value;
}

// `notes` é dado clínico: quem não tem a permissão recebe a resposta sem o campo (nem chega a ser decifrado).
function appointmentResponse(row: any, items: any[], extras: { names: Map<string, string>; confirmed: Map<string, Date>; payments?: Map<string, unknown[]> }, includeNotes = true) {
  return { id: row.id, _id: row.id, tenantId: row.tenantId, patientId: row.patientId, professionalUserId: row.professionalUserId, professionalName: extras.names.get(row.professionalUserId) ?? null, fitIn: row.fitIn, arrivedAt: row.arrivedAt, patientConfirmedAt: extras.confirmed.get(row.id) ?? null, startsAt: row.startsAt, endsAt: row.endsAt, status: row.status, noShowReason: row.noShowReason, deletedAt: row.deletedAt, createdAt: row.createdAt, updatedAt: row.updatedAt, ...(includeNotes ? { notes: unprotect(row, row.tenantId, 'appointments', row.id, 'notes') } : {}), ...(extras.payments?.has(row.id) ? { payments: extras.payments.get(row.id) } : {}), items: items.map(idShape) };
}
/** Acompanhamentos que são só o registro de cobrança de um avulso (ADR 0018). */
async function standaloneCharges(executor: any, tenantId: string, followupIds: Array<string | null>): Promise<Set<string>> {
  const ids = [...new Set(followupIds.filter((id): id is string => !!id))];
  if (!ids.length) return new Set();
  const rows = await executor.select({ id: followups.id }).from(followups)
    .where(and(eq(followups.tenantId, tenantId), eq(followups.offerType, 'procedure'), inArray(followups.id, ids)));
  return new Set(rows.map((row: { id: string }) => row.id));
}
function attendanceShape(row: any) {
  return { id: row.id, _id: row.id, tenantId: row.tenantId, patientId: row.patientId, followupId: row.followupId, followupItemId: row.followupItemId, appointmentId: row.appointmentId, performedByUserId: row.performedByUserId, procedureId: row.procedureId, procedureName: row.procedureName, performedAt: row.performedAt, durationMinutes: row.durationMinutes, status: row.status, cancellationReason: row.cancellationReason, createdAt: row.createdAt, updatedAt: row.updatedAt };
}
async function appointmentExtras(executor: any, tenantId: string, rows: any[]) {
  return { names: await memberNames(executor, rows.map((row) => row.professionalUserId)), confirmed: await patientConfirmations(executor, tenantId, rows) };
}
async function attendanceResponse(row: any, executor = getDatabase(), includePhotoUrls = true, includeCustomFields = true, names?: Map<string, string>, charges?: Set<string>) {
  // Avulso é o atendimento sem acompanhamento: com o registro de cobrança, ou antigo, sem nenhum.
  const standalone = !row.followupId || (charges ?? await standaloneCharges(executor, row.tenantId, [row.followupId])).has(row.followupId);
  const performedByName = (names ?? await memberNames(executor, [row.performedByUserId])).get(row.performedByUserId) ?? null;
  const photos = await executor.select().from(attendancePhotos)
    .where(and(eq(attendancePhotos.tenantId, row.tenantId), eq(attendancePhotos.attendanceId, row.id), isNull(attendancePhotos.deletedAt)))
    .orderBy(asc(attendancePhotos.createdAt));
  return { ...attendanceShape(row), standalone, performedByName, ...(includeCustomFields ? { schemaSnapshot: row.schemaSnapshot, data: unprotect(row, row.tenantId, 'attendances', row.id, 'data') } : {}), notes: unprotect(row, row.tenantId, 'attendances', row.id, 'notes'), photos: await Promise.all(photos.map(async (photo: any) => ({ ...photoShape(row.tenantId, photo), ...(includePhotoUrls ? { url: await downloadUrl(photo.objectKey) } : {}) }))) };
}

async function readAppointment(tenantId: string, id: string, executor: any, includeNotes = true) {
  const row = (await executor.select().from(appointments).where(and(eq(appointments.tenantId, tenantId), eq(appointments.id, id)))).at(0);
  if (!row) return null;
  const items = await executor.select().from(appointmentItems)
    .where(and(eq(appointmentItems.tenantId, tenantId), eq(appointmentItems.appointmentId, id)))
    .orderBy(asc(appointmentItems.createdAt));
  return appointmentResponse(row, items, await appointmentExtras(executor, tenantId, [row]), includeNotes);
}

async function lockAppointment(tx: any, tenantId: string, id: string) {
  const result = await tx.execute(sql`select id from appointments where tenant_id = ${tenantId} and id = ${id} for update`);
  return result.rows?.length > 0;
}
async function lockItems(tx: any, tenantId: string, ids: string[]) {
  for (const id of [...new Set(ids)].sort()) await tx.execute(sql`select id from followup_items where tenant_id = ${tenantId} and id = ${id} for update`);
}
async function reservationCount(tx: any, tenantId: string, itemId: string, excludeAppointmentId?: string) {
  const rows = await tx.select({ total: sql<number>`coalesce(sum(${appointmentItems.quantity}), 0)` })
    .from(appointmentItems)
    .innerJoin(appointments, and(eq(appointments.tenantId, appointmentItems.tenantId), eq(appointments.id, appointmentItems.appointmentId)))
    .where(and(
      eq(appointmentItems.tenantId, tenantId), eq(appointmentItems.followupItemId, itemId),
      inArray(appointments.status, [...reservingStatuses]), isNull(appointments.deletedAt),
      sql`${appointmentItems.confirmationStatus} <> 'deselected'`,
      excludeAppointmentId ? sql`${appointments.id} <> ${excludeAppointmentId}` : sql`true`,
    ));
  return Number(rows[0]?.total ?? 0);
}

export async function listAppointments(tenantId: string, from: Date, to: Date, includeNotes = true, includePayments = false) {
  if (!Number.isFinite(from.getTime()) || !Number.isFinite(to.getTime()) || to <= from) throw invalid('Período de agendamentos inválido.');
  const rows = await getDatabase().select().from(appointments).where(and(
    eq(appointments.tenantId, tenantId), sql`${appointments.startsAt} >= ${from}`, sql`${appointments.startsAt} < ${to}`,
    isNull(appointments.deletedAt), inArray(appointments.status, [...activeAppointmentStatuses]),
    notOfArchivedPatient(tenantId, appointments.patientId),
  )).orderBy(asc(appointments.startsAt));
  const items = rows.length ? await getDatabase().select().from(appointmentItems).where(and(eq(appointmentItems.tenantId, tenantId), inArray(appointmentItems.appointmentId, rows.map((row) => row.id)))) : [];
  // Só o agendamento em aberto leva os pagamentos: é nele que a tela precisa saber o que já entrou.
  const open = rows.filter((row) => (reservingStatuses as readonly string[]).includes(row.status)).map((row) => row.id);
  const extras = { ...await appointmentExtras(getDatabase(), tenantId, rows), ...(includePayments ? { payments: await paymentsByAppointment(tenantId, open) } : {}) };
  return rows.map((row) => appointmentResponse(row, items.filter((item) => item.appointmentId === row.id), extras, includeNotes));
}

export async function createAppointment(tenantId: string, input: any, includeNotes = true) {
  if (!validUuid(input?.patientId) || !Array.isArray(input?.items) || !input.items.length) throw invalid('Agendamento inválido.');
  const startsAt = new Date(input.startsAt), endsAt = new Date(input.endsAt);
  if (!Number.isFinite(startsAt.getTime()) || !Number.isFinite(endsAt.getTime()) || endsAt <= startsAt) throw invalid('Agendamento inválido.');
  return getDatabase().transaction(async (tx) => {
    // A trava da agenda vem antes da do paciente e das do acompanhamento.
    await lockSchedule(tx, tenantId);
    await requireActivePatient(tx, tenantId, input.patientId);
    await lockItems(tx, tenantId, input.items.map((item: any) => item.followupItemId).filter(validUuid));
    const normalized: any[] = [], seen = new Set<string>(); let minutes = 0;
    for (const entry of input.items) {
      const quantity = entry?.quantity ?? 1;
      if (!Number.isInteger(quantity) || quantity < 1) throw invalid('Agendamento inválido.');
      const key = entry.followupItemId ?? entry.procedureId;
      if (!validUuid(key) || seen.has(key)) throw invalid('Procedimento repetido no agendamento; use a quantidade.');
      seen.add(key);
      if (validUuid(entry.followupItemId)) {
        const item = (await tx.select({ item: followupItems, followup: followups }).from(followupItems)
          .innerJoin(followups, and(eq(followups.tenantId, followupItems.tenantId), eq(followups.id, followupItems.followupId)))
          .where(and(eq(followupItems.tenantId, tenantId), eq(followupItems.id, entry.followupItemId), eq(followups.patientId, input.patientId)))).at(0);
        if (!item || item.followup.status !== 'active') throw notFound('Procedimento não pertence a um acompanhamento ativo deste paciente.');
        if (item.item.cancelledAt) throw conflict(`${item.item.procedureName}: não será realizado neste evento.`);
        assertEventDay(item.followup, startsAt);
        const reserved = await reservationCount(tx, tenantId, item.item.id);
        if (quantity > item.item.sessionsTotal - item.item.sessionsPerformed - reserved) throw conflict(`${item.item.procedureName}: sessões insuficientes para reservar.`);
        minutes += quantity * item.item.durationMinutes;
        normalized.push({ tenantId, followupId: item.item.followupId, followupItemId: item.item.id, procedureId: item.item.procedureId, procedureName: item.item.procedureName, quantity, minutesEach: item.item.durationMinutes });
      } else {
        const procedure = (await tx.select().from(procedures).where(and(eq(procedures.tenantId, tenantId), eq(procedures.id, entry.procedureId), eq(procedures.active, true)))).at(0);
        if (!procedure || !procedure.standalone) throw notFound('Procedimento não encontrado.');
        if (quantity !== 1) throw conflict(`${procedure.name}: procedimento avulso permite uma única sessão.`);
        minutes += procedure.durationMinutes;
        normalized.push({ tenantId, procedureId: procedure.id, procedureName: procedure.name, quantity, minutesEach: procedure.durationMinutes });
      }
    }
    const capacity = Math.round((endsAt.getTime() - startsAt.getTime()) / 60000);
    if (minutes > capacity) throw conflict(`Os procedimentos somam ${minutes} min e o agendamento tem ${capacity} min.`);
    const id = crypto.randomUUID();
    const professionalUserId = input.professionalUserId == null ? null : await requireAttendingMember(tx, tenantId, input.professionalUserId);
    const fitIn = await resolveFitIn(tx, tenantId, { professionalUserId, startsAt, endsAt }, input.fitIn === true);
    await tx.insert(appointments).values({ id, tenantId, patientId: input.patientId, professionalUserId, startsAt, endsAt, fitIn, status: 'planned', ...protect(tenantId, 'appointments', id, 'notes', includeNotes ? input.notes : null) });
    await tx.insert(appointmentItems).values(normalized.map((item) => ({ ...item, appointmentId: id })));
    return readAppointment(tenantId, id, tx, includeNotes);
  });
}

// Evento: execução só no dia civil do evento (fuso da clínica); não sobra execução para depois.
function assertEventDay(followup: { offerType: string; eventDate: string | null }, instant: Date) {
  if (followup.offerType === 'event' && followup.eventDate && civilDateOf(instant) !== followup.eventDate) throw conflict('Acompanhamento de evento só pode ser agendado ou realizado na data do evento.');
}

// Valor realizado do evento: sessão de procedimento avulso pelo preço da sessão; combo pelo preço do pacote, uma vez, quando todo o pacote foi realizado.
function eventRealizedCents(items: any[]) {
  let total = 0;
  const packages = new Map<string, any[]>();
  for (const item of items) {
    if (!item.comboId) total += item.sessionsPerformed * item.priceCents;
    else packages.set(item.comboId, [...(packages.get(item.comboId) ?? []), item]);
  }
  for (const rows of packages.values()) if (rows.every((row) => row.sessionsPerformed >= row.sessionsTotal)) total += rows[0].packagePriceCents ?? 0;
  return total;
}

// Combo escolhido é pacote fechado: o ato de baixa precisa cobrir todas as sessões restantes de todos os itens do combo.
async function assertAtomicCombos(tx: any, tenantId: string, chosen: any[]) {
  const quantityByItem = new Map<string, number>();
  for (const item of chosen) if (item.followupItemId) quantityByItem.set(item.followupItemId, (quantityByItem.get(item.followupItemId) ?? 0) + (item.quantity ?? 1));
  const picked = quantityByItem.size ? await tx.select().from(followupItems).where(and(eq(followupItems.tenantId, tenantId), inArray(followupItems.id, [...quantityByItem.keys()]))) : [];
  const checked = new Set<string>();
  for (const row of picked.filter((entry: any) => entry.comboId)) {
    const key = `${row.followupId}:${row.comboId}`;
    if (checked.has(key)) continue;
    checked.add(key);
    const owner = (await tx.select().from(followups).where(and(eq(followups.tenantId, tenantId), eq(followups.id, row.followupId)))).at(0);
    if (owner?.offerType !== 'event') continue;
    const pack = await tx.select().from(followupItems).where(and(eq(followupItems.tenantId, tenantId), eq(followupItems.followupId, row.followupId), eq(followupItems.comboId, row.comboId)));
    if (pack.some((member: any) => (quantityByItem.get(member.id) ?? 0) !== member.sessionsTotal - member.sessionsPerformed)) throw conflict(`${row.comboName}: o combo é um pacote fechado e deve ser baixado inteiro, com todas as sessões restantes de todos os procedimentos no mesmo ato.`);
  }
}

async function recomputeFollowup(tx: any, tenantId: string, followupId: string) {
  const items = await tx.select().from(followupItems).where(and(eq(followupItems.tenantId, tenantId), eq(followupItems.followupId, followupId)));
  const owner = (await tx.select({ offerType: followups.offerType }).from(followups).where(and(eq(followups.tenantId, tenantId), eq(followups.id, followupId)))).at(0);
  if (owner?.offerType === 'event') await tx.update(followups).set({ priceCents: eventRealizedCents(items) }).where(and(eq(followups.tenantId, tenantId), eq(followups.id, followupId)));
  const complete = items.length > 0 && items.every((item: any) => item.sessionsPerformed >= item.sessionsTotal);
  await tx.update(followups).set({
    status: sql`case when ${followups.status} = 'cancelled' then 'cancelled' when ${complete} then 'completed' else 'active' end`,
    completedAt: sql`case when ${followups.status} = 'cancelled' then ${followups.completedAt} when ${complete} then coalesce(${followups.completedAt}, now()) else null end`,
    updatedAt: new Date(),
  }).where(and(eq(followups.tenantId, tenantId), eq(followups.id, followupId)));
}

/**
 * Cancelar o avulso cancela o registro de cobrança, em vez de reabri-lo como sessão a fazer. Os pagamentos ficam,
 * como no cancelamento de um acompanhamento. Devolve `false` se o acompanhamento não tem a forma do registro do
 * avulso (um item, de uma sessão, sem outra realizada): um `procedure` anterior à 2.0 não é cancelado por aqui.
 */
async function cancelStandaloneCharge(tx: any, tenantId: string, followupId: string, reason: string) {
  const rows = await tx.update(followups)
    .set({ status: 'cancelled', cancellationReason: reason, cancelledAt: new Date(), completedAt: null, updatedAt: new Date() })
    .where(and(
      eq(followups.tenantId, tenantId), eq(followups.id, followupId), eq(followups.offerType, 'procedure'), ne(followups.status, 'cancelled'),
      sql`(select count(*) = 1 and bool_and(i.sessions_total = 1 and i.sessions_performed = 0) from followup_items i where i.tenant_id = ${followups.tenantId} and i.followup_id = ${followups.id})`,
    )).returning({ id: followups.id });
  return rows.length > 0;
}

const itemsSignature = (items: any[]) => items.map((item) => `${item?.followupItemId ?? item?.procedureId}:${item?.quantity ?? 1}`).sort().join('|');

/** O pedido muda algo do agendamento gravado? Campo ausente não conta. */
function changesAppointment(existing: any, items: any[], input: any) {
  const moved = (value: unknown, current: Date) => value !== undefined && new Date(value as string).getTime() !== current.getTime();
  return (input?.status !== undefined && input.status !== existing.status)
    || moved(input?.startsAt, existing.startsAt) || moved(input?.endsAt, existing.endsAt)
    || (input?.professionalUserId !== undefined && input.professionalUserId !== existing.professionalUserId)
    || (input?.items !== undefined && (!Array.isArray(input.items) || itemsSignature(input.items) !== itemsSignature(items)));
}

export async function updateAppointment(tenantId: string, id: string, input: any, includeNotes = true) {
  return getDatabase().transaction(async (tx) => {
    // Só quem pode mudar de horário ou de profissional entra na fila da agenda, e antes das outras travas.
    if (input?.startsAt !== undefined || input?.endsAt !== undefined || input?.professionalUserId !== undefined) await lockSchedule(tx, tenantId);
    await requireActiveOwner(tx, tenantId, appointments, id);
    if (!validUuid(id) || !(await lockAppointment(tx, tenantId, id))) return null;
    const existing = (await tx.select().from(appointments).where(and(eq(appointments.tenantId, tenantId), eq(appointments.id, id)))).at(0);
    if (!existing) return null;
    const status = input?.status;
    if (status === 'no_show' && (typeof input?.reason !== 'string' || !input.reason.trim())) throw invalid('Informe o motivo do não comparecimento.');
    if (status && !['planned', 'confirmed', 'rescheduled', 'cancelled', 'no_show'].includes(status)) throw invalid('Status de agendamento inválido.');
    // `confirmed` é atendimento realizado: o agendamento não muda mais, para nenhum papel. Reenviar o que já está gravado não grava nada.
    if (existing.status === 'confirmed') {
      if (status === 'cancelled') throw conflict('Atendimentos confirmados não podem ser excluídos ou cancelados.');
      const items = input?.items === undefined ? [] : await tx.select().from(appointmentItems).where(and(eq(appointmentItems.tenantId, tenantId), eq(appointmentItems.appointmentId, id)));
      if (changesAppointment(existing, items, input)) throw conflict('Agendamento já confirmado: status, horário, itens e profissional não podem mais ser alterados.');
      return readAppointment(tenantId, id, tx, includeNotes);
    }
    // Confirmation creates attendances and advances contracted sessions atomically. It
    // must go through /confirm rather than being smuggled into a generic PATCH.
    if (status === 'confirmed') throw conflict('Use a rota de confirmação para confirmar o agendamento.');
    if (status === 'no_show' && existing.endsAt > new Date()) throw conflict('Um agendamento só pode ser marcado como falta depois do horário final.');
    if (['cancelled', 'no_show'].includes(existing.status) && status && status !== existing.status) throw conflict('Agendamento já encerrado.');
    if (status === 'cancelled' && ['cancelled', 'no_show'].includes(existing.status)) throw conflict('Agendamento já encerrado.');
    if (status === 'no_show' && ['cancelled', 'no_show'].includes(existing.status)) throw conflict('Estado do agendamento não permite marcar falta.');
    // Quem chegou não faltou: desfaça a chegada antes.
    if (status === 'no_show' && existing.arrivedAt) throw Object.assign(conflict('A chegada deste paciente foi registrada. Desfaça a chegada para marcar a falta.'), { code: 'ARRIVAL_REGISTERED' });
    const startsAt = input?.startsAt ? new Date(input.startsAt) : existing.startsAt;
    const endsAt = input?.endsAt ? new Date(input.endsAt) : existing.endsAt;
    if (!(endsAt > startsAt)) throw invalid('O fim deve ser depois do início.');
    const items = await tx.select().from(appointmentItems).where(and(eq(appointmentItems.tenantId, tenantId), eq(appointmentItems.appointmentId, id)));
    await lockItems(tx, tenantId, items.map((item: any) => item.followupItemId).filter((value: unknown): value is string => !!value));
    if (status === 'planned' || status === 'rescheduled' || input?.startsAt) {
      for (const item of items.filter((x: any) => x.followupItemId && x.confirmationStatus !== 'deselected')) {
        const row = (await tx.select().from(followupItems).where(and(eq(followupItems.tenantId, tenantId), eq(followupItems.id, item.followupItemId!)))).at(0);
        const owner = row ? (await tx.select().from(followups).where(and(eq(followups.tenantId, tenantId), eq(followups.id, row.followupId)))).at(0) : null;
        if (owner) assertEventDay(owner, startsAt);
        if (row?.cancelledAt) throw conflict(`${row.procedureName}: não será realizado neste evento.`);
        if (!row || item.quantity > row.sessionsTotal - row.sessionsPerformed - await reservationCount(tx, tenantId, item.followupItemId!, id)) throw conflict('Sessões insuficientes para o reagendamento.');
      }
    }
    // Só a troca é validada: remarcar um agendamento antigo não exige que o profissional dele continue ativo.
    const requested = input?.professionalUserId;
    const changesProfessional = requested !== undefined && requested !== existing.professionalUserId;
    if (changesProfessional && ['cancelled', 'no_show'].includes(existing.status)) throw conflict('Agendamento encerrado: o profissional não pode mais ser trocado.');
    const professionalUserId = !changesProfessional ? undefined
      : requested === null ? null : await requireAttendingMember(tx, tenantId, requested);
    // Remarcado, o paciente ainda não chegou para o novo horário.
    const moved = startsAt.getTime() !== existing.startsAt.getTime();
    // Só quem muda de horário ou de profissional, e continua em aberto, é conferido; o resto mantém o que tem.
    const retimed = moved || endsAt.getTime() !== existing.endsAt.getTime() || changesProfessional;
    const fitIn = retimed && (reservingStatuses as readonly string[]).includes(status || existing.status)
      ? await resolveFitIn(tx, tenantId, { appointmentId: id, professionalUserId: professionalUserId === undefined ? existing.professionalUserId : professionalUserId, startsAt, endsAt }, input?.fitIn === true)
      : undefined;
    // Horário novo, cancelamento ou falta invalidam o link e a confirmação do paciente; trocar o profissional não.
    if (moved || status === 'cancelled' || status === 'no_show') await revokeAppointmentConfirmation(tx, tenantId, id);
    await tx.update(appointments).set({ startsAt, endsAt, ...(moved ? { arrivedAt: null, arrivedByUserId: null } : {}), ...(professionalUserId !== undefined ? { professionalUserId } : {}), ...(fitIn !== undefined ? { fitIn } : {}), ...(status ? { status, noShowReason: status === 'no_show' ? input.reason.trim() : null } : {}), updatedAt: new Date() }).where(and(eq(appointments.tenantId, tenantId), eq(appointments.id, id)));
    return readAppointment(tenantId, id, tx, includeNotes);
  });
}
export async function deleteAppointment(tenantId: string, id: string, includeNotes = true) { return updateAppointment(tenantId, id, { status: 'cancelled' }, includeNotes); }

export async function listAttendances(tenantId: string, includePhotoUrls = true, includeCustomFields = true) {
  const rows = await getDatabase().select().from(attendances).where(and(eq(attendances.tenantId, tenantId), eq(attendances.status, 'performed'))).orderBy(desc(attendances.performedAt));
  const names = await memberNames(getDatabase(), rows.map((row) => row.performedByUserId));
  const charges = await standaloneCharges(getDatabase(), tenantId, rows.map((row) => row.followupId));
  return Promise.all(rows.map((row) => attendanceResponse(row, getDatabase(), includePhotoUrls, includeCustomFields, names, charges)));
}

export async function getAttendance(tenantId: string, id: string, includePhotoUrls = true, includeCustomFields = true) {
  if (!validUuid(id)) throw notFound('Atendimento não encontrado.');
  const row = (await getDatabase().select().from(attendances).where(and(eq(attendances.tenantId, tenantId), eq(attendances.id, id)))).at(0);
  return row ? attendanceResponse(row, getDatabase(), includePhotoUrls, includeCustomFields) : null;
}

const isPlainObject = (value: unknown) => !!value && typeof value === 'object' && !Array.isArray(value);

/** O que o registro e a edição do atendimento aceitam no corpo. `null` vale como campo vazio. */
function assertAttendanceFields(input: unknown) {
  if (!isPlainObject(input)) throw invalid('Dados do atendimento inválidos.');
  const { durationMinutes, data, notes } = input as Record<string, unknown>;
  if (durationMinutes != null && (!Number.isInteger(durationMinutes) || (durationMinutes as number) < 1 || (durationMinutes as number) > 1440)) throw invalid('A duração deve estar entre 1 e 1440 minutos.');
  if (data != null && !isPlainObject(data)) throw invalid('Dados do atendimento inválidos.');
  if (notes != null && typeof notes !== 'string') throw invalid('Observações do atendimento inválidas.');
}

export async function updateAttendance(tenantId: string, id: string, input: any, includePhotoUrls = true, includeCustomFields = true) {
  if (!validUuid(id)) throw notFound('Atendimento não encontrado.');
  assertAttendanceFields(input);
  const duration = input.durationMinutes;
  return getDatabase().transaction(async (tx) => {
    await requireActiveOwner(tx, tenantId, attendances, id);
    await tx.execute(sql`select id from attendances where tenant_id = ${tenantId} and id = ${id} for update`);
    const existing = (await tx.select().from(attendances).where(and(eq(attendances.tenantId, tenantId), eq(attendances.id, id)))).at(0);
    if (!existing) return null;
    if (existing.status !== 'performed') throw conflict('Atendimentos cancelados não podem ser alterados.');
    const patch: any = { updatedAt: new Date() };
    if (duration !== undefined) patch.durationMinutes = duration;
    if (input?.data !== undefined) Object.assign(patch, protect(tenantId, 'attendances', id, 'data', input.data));
    if (input?.notes !== undefined) Object.assign(patch, protect(tenantId, 'attendances', id, 'notes', input.notes));
    const changed = (await tx.update(attendances).set(patch).where(and(eq(attendances.tenantId, tenantId), eq(attendances.id, id), eq(attendances.status, 'performed'))).returning()).at(0);
    return changed ? attendanceResponse(changed, tx, includePhotoUrls, includeCustomFields) : null;
  });
}

/** Item de um avulso registrado direto, sem agendamento: as mesmas exigências do agendamento. */
async function directStandaloneItem(tx: any, tenantId: string, procedureId: string) {
  const procedure = (await tx.select().from(procedures).where(and(eq(procedures.tenantId, tenantId), eq(procedures.id, procedureId), eq(procedures.active, true)))).at(0);
  if (!procedure || !procedure.standalone) throw notFound('Procedimento não encontrado.');
  return { id: null, followupItemId: null, procedureId, procedureName: procedure.name, minutesEach: procedure.durationMinutes, quantity: 1 };
}

/**
 * Registro interno de cobrança de um avulso realizado (ADR 0018): uma sessão já feita, com nome e preço do
 * procedimento congelados agora. Nasce concluído, então não oferece sessão nem disputa a oferta em aberto.
 */
async function chargeStandalone(tx: any, tenantId: string, patientId: string, procedure: typeof procedures.$inferSelect, performedAt: Date, durationMinutes: number) {
  const followupId = randomUUID(), followupItemId = randomUUID();
  await tx.insert(followups).values({
    id: followupId, tenantId, patientId, offerType: 'procedure', offerId: procedure.id, status: 'completed', completedAt: performedAt,
    offerNameSnapshot: procedure.name, priceCents: procedure.priceCents,
  });
  await tx.insert(followupItems).values({
    id: followupItemId, tenantId, followupId, procedureId: procedure.id, procedureName: procedure.name, sessionsTotal: 1, sessionsPerformed: 1,
    durationMinutes, priceCents: procedure.priceCents, sessionSchema: procedure.sessionSchema,
  });
  return { followupId, followupItemId };
}

/** `input` do registro já vem validado por `createAttendance`; a confirmação só informa o profissional. */
async function perform(tx: any, tenantId: string, appointmentId: string | null, selected: string[] | undefined, input: any, actorUserId: string, returnAttendance = false, includePhotoUrls = true, includeCustomFields = true) {
  let appointment = appointmentId ? (await tx.select().from(appointments).where(and(eq(appointments.tenantId, tenantId), eq(appointments.id, appointmentId)))).at(0) : null;
  // O paciente do agendamento não muda, então dá para travá-lo antes do próprio agendamento.
  const patientId = appointment?.patientId ?? input?.patientId;
  if (validUuid(patientId)) await requireActivePatient(tx, tenantId, patientId);
  if (appointmentId && (!appointment || !(await lockAppointment(tx, tenantId, appointmentId)))) throw notFound('Agendamento não encontrado.');
  if (appointmentId) appointment = (await tx.select().from(appointments).where(and(eq(appointments.tenantId, tenantId), eq(appointments.id, appointmentId)))).at(0);
  if (appointmentId && !appointment) throw notFound('Agendamento não encontrado.');
  if (appointment && !['planned', 'rescheduled'].includes(appointment.status)) throw conflict('Somente agendamentos planejados ou remarcados podem ser confirmados.');
  const items: any[] = appointmentId
    ? await tx.select().from(appointmentItems).where(and(eq(appointmentItems.tenantId, tenantId), eq(appointmentItems.appointmentId, appointmentId))).orderBy(asc(appointmentItems.id))
    : input?.followupItemId ? [{ id: null, followupItemId: input.followupItemId, quantity: 1 }] : [];
  const directPatientId = appointment?.patientId ?? input?.patientId;
  if (!validUuid(directPatientId)) throw invalid('Paciente é obrigatório.');
  if (!appointmentId && !input?.followupItemId) items.push(await directStandaloneItem(tx, tenantId, input.procedureId));
  // Quem realizou: o profissional do agendamento; sem ele, o informado; sem ele, a pessoa logada.
  const informed = input?.professionalUserId == null ? null : await requireAttendingMember(tx, tenantId, input.professionalUserId);
  const performedByUserId = appointment?.professionalUserId ?? informed ?? actorUserId;
  if (selected) {
    if (!selected.length || selected.some((id) => !validUuid(id)) || new Set(selected).size !== selected.length) throw notFound('Item de agendamento não encontrado.');
    const ids = new Set(items.map((item) => item.id));
    if (selected.some((id) => !ids.has(id))) throw notFound('Item de agendamento não encontrado.');
  }
  const chosen = items.filter((item: any) => !selected || selected.includes(item.id));
  if (!chosen.length) throw invalid('Selecione ao menos um item.');
  await lockItems(tx, tenantId, chosen.map((item: any) => item.followupItemId).filter((value: any): value is string => !!value));
  await assertAtomicCombos(tx, tenantId, chosen);
  if (selected && appointmentId) {
    for (const item of items) if (!selected.includes(item.id)) {
      await tx.update(appointmentItems).set({ confirmationStatus: 'deselected' }).where(and(eq(appointmentItems.tenantId, tenantId), eq(appointmentItems.id, item.id)));
    }
  }
  let firstAttendance: any = null;
  for (const item of chosen) {
    const current = item.followupItemId ? (await tx.select({ item: followupItems, followup: followups }).from(followupItems).innerJoin(followups, and(eq(followups.tenantId, followupItems.tenantId), eq(followups.id, followupItems.followupId))).where(and(eq(followupItems.tenantId, tenantId), eq(followupItems.id, item.followupItemId), eq(followups.patientId, directPatientId)))).at(0) : null;
    const procedure = !item.followupItemId
      ? (await tx.select().from(procedures).where(and(eq(procedures.tenantId, tenantId), eq(procedures.id, item.procedureId))))[0]
      : null;
    if (item.followupItemId && (!current || current.followup.status !== 'active')) throw notFound('Procedimento não pertence ao paciente deste atendimento.');
    if (current?.item.cancelledAt) throw conflict(`${current.item.procedureName}: não será realizado neste evento.`);
    if (current) assertEventDay(current.followup, input?.performedAt ? new Date(input.performedAt) : new Date());
    const repetitions = item.quantity ?? 1;
    for (let occurrence = 0; occurrence < repetitions; occurrence++) {
      if (current && current.item.sessionsPerformed + 1 > current.item.sessionsTotal) throw conflict(`${current.item.procedureName}: todas as sessões já foram realizadas.`);
      const aid = input?.id ?? crypto.randomUUID();
      const performedAt = input?.performedAt ? new Date(input.performedAt) : new Date();
      const durationMinutes = input?.durationMinutes ?? current?.item.durationMinutes ?? item.minutesEach;
      const link = current
        ? { followupId: current.item.followupId, followupItemId: current.item.id }
        : await chargeStandalone(tx, tenantId, directPatientId, procedure, performedAt, item.minutesEach);
      const [createdAttendance] = await tx.insert(attendances).values({ id: aid, tenantId, patientId: directPatientId, ...link, appointmentId, performedByUserId, procedureId: current?.item.procedureId ?? item.procedureId, procedureName: current?.item.procedureName ?? item.procedureName, performedAt, durationMinutes, schemaSnapshot: current?.item.sessionSchema ?? procedure?.sessionSchema ?? {}, status: 'performed', ...protect(tenantId, 'attendances', aid, 'data', input?.data ?? null), ...protect(tenantId, 'attendances', aid, 'notes', input?.notes ?? null) }).returning();
      firstAttendance ??= createdAttendance;
      if (current) {
        await tx.update(followupItems).set({ sessionsPerformed: sql`${followupItems.sessionsPerformed} + 1` }).where(and(eq(followupItems.tenantId, tenantId), eq(followupItems.id, current.item.id)));
        await recomputeFollowup(tx, tenantId, current.item.followupId);
      }
    }
    if (item.id) await tx.update(appointmentItems).set({ confirmationStatus: 'confirmed' }).where(and(eq(appointmentItems.tenantId, tenantId), eq(appointmentItems.id, item.id)));
  }
  if (appointment) await tx.update(appointments).set({ status: 'confirmed', updatedAt: new Date() }).where(and(eq(appointments.tenantId, tenantId), eq(appointments.id, appointment.id)));
  if (returnAttendance && firstAttendance) return attendanceResponse(firstAttendance, tx, includePhotoUrls, includeCustomFields);
  return appointmentId ? readAppointment(tenantId, appointmentId, tx) : null;
}

// O mesmo texto para todo caso: não revela se o id é de outra clínica.
const attendanceIdConflict = () => Object.assign(new Error('Não foi possível registrar. Confira no histórico se o atendimento já está lá antes de salvar de novo.'), { status: 409, code: 'ATTENDANCE_ID_CONFLICT' });
const sameText = (sent: unknown, stored: unknown) => (typeof sent === 'string' && sent.trim() ? sent : null) === stored;

/** O atendimento já gravado com este id, se o envio é a repetição dele. A trava põe envios iguais em fila. */
async function replayedStandalone(tx: any, tenantId: string, id: string, input: any, actorUserId: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`attendance:${id}`}, 0))`);
  const row = (await tx.select().from(attendances).where(eq(attendances.id, id))).at(0);
  if (!row) return null;
  // A duração do item é a padrão do dia do primeiro envio: mudar o catálogo depois não quebra o reenvio.
  const charge = row.tenantId === tenantId && row.followupItemId
    ? (await tx.select({ durationMinutes: followupItems.durationMinutes }).from(followupItems)
        .innerJoin(followups, and(eq(followups.tenantId, followupItems.tenantId), eq(followups.id, followupItems.followupId)))
        .where(and(eq(followupItems.tenantId, tenantId), eq(followupItems.id, row.followupItemId), eq(followups.offerType, 'procedure')))).at(0)
    : null;
  // Campo omitido vale o que a API usaria: a pessoa logada e a duração padrão.
  const same = !!charge && row.status === 'performed' && !row.appointmentId
    && row.patientId === String(input.patientId).toLowerCase() && row.procedureId === input.procedureId.toLowerCase()
    && row.performedByUserId === (input.professionalUserId ?? actorUserId)
    && row.durationMinutes === (input.durationMinutes ?? charge.durationMinutes)
    && (input.performedAt == null || row.performedAt.getTime() === new Date(input.performedAt).getTime())
    && sameText(input.notes, unprotect(row, tenantId, 'attendances', id, 'notes'))
    && JSON.stringify(input.data ?? null) === JSON.stringify(unprotect(row, tenantId, 'attendances', id, 'data'));
  if (!same) throw attendanceIdConflict();
  return row;
}

/**
 * Registro direto: sessão de acompanhamento (`followupItemId`) ou avulso (`procedureId`). No avulso o `id` pode vir
 * do navegador: repetir o envio devolve o atendimento já gravado, sem segunda cobrança.
 */
export async function createAttendance(tenantId: string, input: any, actorUserId: string, includePhotoUrls = true, includeCustomFields = true) {
  assertAttendanceFields(input);
  if (input.performedAt != null && (typeof input.performedAt !== 'string' || !Number.isFinite(Date.parse(input.performedAt)))) throw invalid('Data do atendimento inválida.');
  const standalone = !input.appointmentId && !input.followupItemId;
  const target = standalone ? input.procedureId : input.followupItemId;
  if (!input.appointmentId && !validUuid(target)) throw notFound('Procedimento contratado não encontrado.');
  if (standalone && input.id != null && !validUuid(input.id)) throw invalid('Identificador do atendimento inválido.');
  // O id escolhido pelo navegador só vale no avulso direto.
  const id = standalone && input.id != null ? (input.id as string).toLowerCase() : undefined;
  return getDatabase().transaction(async (tx) => {
    const existing = id ? await replayedStandalone(tx, tenantId, id, input, actorUserId) : null;
    if (existing) return attendanceResponse(existing, tx as any, includePhotoUrls, includeCustomFields);
    return perform(tx, tenantId, input.appointmentId ?? null, undefined, { ...input, id }, actorUserId, true, includePhotoUrls, includeCustomFields);
  });
}
export async function confirmAppointment(tenantId: string, id: string, actorUserId: string, selected?: string[], professionalUserId?: unknown) {
  return getDatabase().transaction((tx) => perform(tx, tenantId, id, selected, { professionalUserId }, actorUserId));
}
export async function presignAttendancePhoto(tenantId: string, attendanceId: string, contentType: string, contentHash: string | null) {
  if (!validUuid(attendanceId) || !/^image\/(jpeg|png|webp)$/.test(contentType)) throw invalid('Imagem inválida.');
  const attendance = await getDatabase().transaction(async (tx) => {
    await requireActiveOwner(tx, tenantId, attendances, attendanceId);
    return (await tx.select({ id: attendances.id, patientId: attendances.patientId }).from(attendances).where(and(eq(attendances.tenantId, tenantId), eq(attendances.id, attendanceId)))).at(0);
  });
  if (!attendance) throw notFound('Atendimento não encontrado.');
  const key = newObjectKey({ tenantId, patientId: attendance.patientId, kind: 'fotos-de-atendimento' }), signedUploadUrl = await uploadUrl(key, contentType);
  return { uploadUrl: signedUploadUrl, objectKey: key, uploadToken: photoUploadToken(tenantId, attendanceId, key, contentHash ?? ''), expiresInSeconds: 300 };
}

export async function addAttendancePhoto(tenantId: string, attendanceId: string, input: any) {
  if (!validUuid(attendanceId)) throw notFound('Atendimento não encontrado.');
  if (!input || typeof input.objectKey !== 'string' || !parseObjectKey(input.objectKey) || typeof input.uploadToken !== 'string' || !['before', 'during', 'after'].includes(input.phase)) throw invalid('Foto inválida.');
  const expected = photoUploadToken(tenantId, attendanceId, input.objectKey, typeof input.contentHash === 'string' ? input.contentHash : '');
  const provided = Buffer.from(input.uploadToken), wanted = Buffer.from(expected);
  if (provided.length !== wanted.length || !timingSafeEqual(provided, wanted)) throw notFound('Upload de foto não autorizado.');
  // O token não vence: sem isto, um envio antigo podia ser salvo enquanto a limpeza de órfãos o apagava.
  if (!await isRecentUpload(input.objectKey)) throw invalid(RESEND_UPLOAD_MESSAGE);
  const id = randomUUID();
  return getDatabase().transaction(async (tx) => {
    await requireActiveOwner(tx, tenantId, attendances, attendanceId);
    const attendance = (await tx.select({ id: attendances.id }).from(attendances).where(and(eq(attendances.tenantId, tenantId), eq(attendances.id, attendanceId)))).at(0);
    if (!attendance) throw notFound('Atendimento não encontrado.');
    const [photo] = await tx.insert(attendancePhotos).values({ id, tenantId, attendanceId, objectKey: input.objectKey, contentHash: input.contentHash ?? null, phase: input.phase, ...protect(tenantId, 'attendance_photos', id, 'notes', input.notes ?? null) }).returning();
    return photoShape(tenantId, photo);
  });
}

export async function removeAttendancePhoto(tenantId: string, attendanceId: string, photoId: string) {
  if (!validUuid(attendanceId) || !validUuid(photoId)) throw notFound('Foto não encontrada.');
  return getDatabase().transaction(async (tx) => {
    await requireActiveOwner(tx, tenantId, attendances, attendanceId);
    const photo = (await tx.select().from(attendancePhotos).where(and(
      eq(attendancePhotos.tenantId, tenantId), eq(attendancePhotos.attendanceId, attendanceId), eq(attendancePhotos.id, photoId), isNull(attendancePhotos.deletedAt),
    ))).at(0);
    if (!photo) throw notFound('Foto não encontrada.');
    await tx.update(attendancePhotos).set({ deletedAt: new Date() }).where(and(eq(attendancePhotos.tenantId, tenantId), eq(attendancePhotos.id, photoId)));
    return { deleted: true, objectKey: photo.objectKey };
  });
}

export async function cancelAttendance(tenantId: string, id: string, reason: string, includePhotoUrls = true, includeCustomFields = true) {
  if (!reason.trim()) throw invalid('Motivo do cancelamento é obrigatório.');
  return getDatabase().transaction(async (tx) => {
    await requireActiveOwner(tx, tenantId, attendances, id);
    await tx.execute(sql`select id from attendances where tenant_id = ${tenantId} and id = ${id} for update`);
    const row = (await tx.select().from(attendances).where(and(eq(attendances.tenantId, tenantId), eq(attendances.id, id), eq(attendances.status, 'performed')))).at(0);
    if (!row) throw notFound('Atendimento não encontrado.');
    const changed = (await tx.update(attendances).set({ status: 'cancelled', cancellationReason: reason.trim(), updatedAt: new Date() }).where(and(eq(attendances.tenantId, tenantId), eq(attendances.id, id), eq(attendances.status, 'performed'))).returning()).at(0);
    if (!changed) throw notFound('Atendimento já cancelado.');
    if (row.followupItemId) {
      await tx.execute(sql`select id from followup_items where tenant_id = ${tenantId} and id = ${row.followupItemId} for update`);
      const performed = (await tx.select({ count: sql<number>`count(*)` }).from(attendances).where(and(eq(attendances.tenantId, tenantId), eq(attendances.followupItemId, row.followupItemId), eq(attendances.status, 'performed')))).at(0);
      await tx.update(followupItems).set({ sessionsPerformed: Number(performed?.count ?? 0) }).where(and(eq(followupItems.tenantId, tenantId), eq(followupItems.id, row.followupItemId)));
      if (row.followupId && !await cancelStandaloneCharge(tx, tenantId, row.followupId, reason.trim())) await recomputeFollowup(tx, tenantId, row.followupId);
    }
    return attendanceResponse(changed, tx, includePhotoUrls, includeCustomFields);
  });
}
