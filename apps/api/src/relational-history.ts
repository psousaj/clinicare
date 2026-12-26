import { and, asc, desc, eq, inArray, isNull } from 'drizzle-orm';
import { appliedAnamneses, appointments, attendances, attendancePhotos, followupItems, followups, getDatabase, patients, payments, decryptValue, buildProtectedAad } from '@clinicare/db';
import { applicationSummaries } from './application-map';
import { paymentResponse as readPayment } from './payments';
import { patientResponse } from './patients';
import { patientConfirmations } from './appointment-confirmations';
import { memberNames } from './professionals';
import { downloadUrl } from './storage';

const idShape = (row: any) => ({ ...row, _id: row.id });

// Lista fechada: a linha do agendamento tem as colunas cifradas das notas, que não saem do servidor.
const appointmentDetails = (row: typeof appointments.$inferSelect) => ({
  id: row.id, _id: row.id, patientId: row.patientId, professionalUserId: row.professionalUserId,
  startsAt: row.startsAt, endsAt: row.endsAt, status: row.status, noShowReason: row.noShowReason,
  createdAt: row.createdAt, updatedAt: row.updatedAt,
});

const attendanceNotes = (tenantId: string, row: any): string | null => {
  if (!row.notesCiphertext) return null;
  try {
    return decryptValue(
      { ciphertext: row.notesCiphertext, nonce: row.notesNonce, keyVersion: row.notesKeyVersion },
      buildProtectedAad(tenantId, 'attendances', row.id, 'notes'),
    );
  } catch {
    return null;
  }
};

export async function getRelationalHistory(tenantId: string, patientId: string, actorId?: string | null, includePhotoUrls = true, includeCustomFields = true, includePayments = false) {
  const db = getDatabase();
  const patient = (await db.select().from(patients).where(and(eq(patients.tenantId, tenantId), eq(patients.id, patientId))))[0];
  if (!patient) return null;
  const followupRows = await db.select().from(followups).where(and(eq(followups.tenantId, tenantId), eq(followups.patientId, patientId)));
  const followupIds = followupRows.map((row) => row.id);
  const [appointmentRows, attendanceRows, paymentRows, anamnesisRows] = await Promise.all([
    db.select().from(appointments).where(and(eq(appointments.tenantId, tenantId), eq(appointments.patientId, patientId), isNull(appointments.deletedAt))),
    db.select().from(attendances).where(and(eq(attendances.tenantId, tenantId), eq(attendances.patientId, patientId))).orderBy(desc(attendances.performedAt)),
    includePayments && followupIds.length ? db.select().from(payments).where(and(eq(payments.tenantId, tenantId), inArray(payments.followupId, followupIds), isNull(payments.deletedAt))) : [],
    db.select().from(appliedAnamneses).where(and(eq(appliedAnamneses.tenantId, tenantId), eq(appliedAnamneses.patientId, patientId))),
  ]);
  const itemRows = followupIds.length ? await db.select().from(followupItems).where(and(eq(followupItems.tenantId, tenantId), inArray(followupItems.followupId, followupIds))) : [];
  const attendanceIds = attendanceRows.map((row) => row.id);
  const photoRows = attendanceIds.length
    ? await db.select().from(attendancePhotos).where(and(eq(attendancePhotos.tenantId, tenantId), inArray(attendancePhotos.attendanceId, attendanceIds), isNull(attendancePhotos.deletedAt))).orderBy(asc(attendancePhotos.createdAt))
    : [];
  const photosByAttendance = new Map<string, any[]>();
  for (const photo of photoRows) {
    const list = photosByAttendance.get(photo.attendanceId) ?? [];
    list.push(photo);
    photosByAttendance.set(photo.attendanceId, list);
  }
  const photosWithUrl = new Map<string, any[]>();
  await Promise.all(
    [...photosByAttendance.entries()].map(async ([attendanceId, photos]) => {
      photosWithUrl.set(attendanceId, await Promise.all(photos.map(async (photo) => ({
        id: photo.id, _id: photo.id, attendanceId: photo.attendanceId, phase: photo.phase, createdAt: photo.createdAt,
        ...(includePhotoUrls ? { url: await downloadUrl(photo.objectKey) } : {}),
      }))));
    }),
  );
  const names = await memberNames(db, [...appointmentRows.map((row) => row.professionalUserId), ...attendanceRows.map((row) => row.performedByUserId)]);
  const confirmed = await patientConfirmations(db, tenantId, appointmentRows);
  // O histórico é só de quem tem `clinical`: a recepção não chega aqui, nem sabe que há mapa.
  const maps = await applicationSummaries(db, tenantId, attendanceIds);
  // O registro de cobrança do avulso não é acompanhamento: não vira evento, e o atendimento sai como avulso.
  const charges = new Set(followupRows.filter((row) => row.offerType === 'procedure').map((row) => row.id));
  const attendanceDetails = (row: any) => ({
    standalone: !row.followupId || charges.has(row.followupId),
    id: row.id, _id: row.id, patientId: row.patientId, appointmentId: row.appointmentId, performedByUserId: row.performedByUserId,
    performedByName: names.get(row.performedByUserId) ?? null,
    followupId: row.followupId, followupItemId: row.followupItemId, procedureId: row.procedureId,
    procedureName: row.procedureName, performedAt: row.performedAt, durationMinutes: row.durationMinutes,
    status: row.status, cancellationReason: row.cancellationReason,
    createdAt: row.createdAt, updatedAt: row.updatedAt,
    ...(includeCustomFields ? {
      schemaSnapshot: row.schemaSnapshot,
      ...(row.dataCiphertext ? {
        data: JSON.parse(decryptValue(
          { ciphertext: row.dataCiphertext, nonce: row.dataNonce, keyVersion: row.dataKeyVersion },
          buildProtectedAad(tenantId, 'attendances', row.id, 'data'),
        )),
      } : {}),
    } : {}),
    notes: attendanceNotes(tenantId, row),
    photos: photosWithUrl.get(row.id) ?? [],
    photoCount: (photosByAttendance.get(row.id) ?? []).length,
    ...(maps.has(row.id) ? { applicationMap: maps.get(row.id) } : {}),
  });
  const now = new Date();
  const answers = (row: any) => row.answersCiphertext ? JSON.parse(decryptValue({ ciphertext: row.answersCiphertext, nonce: row.answersNonce, keyVersion: row.answersKeyVersion }, buildProtectedAad(tenantId, 'applied_anamneses', row.id, 'answers'))) : undefined;
const anamnesisDetails = (row: any) => ({ id: row.id, _id: row.id, patientId: row.patientId, followupId: row.followupId, procedureId: row.procedureId, anamnesisId: row.anamnesisId, version: row.version, title: row.titleSnapshot, titleSnapshot: row.titleSnapshot, schemaSnapshot: row.schemaSnapshot, required: row.required, submittedAt: row.submittedAt, validUntil: row.validUntil, createdAt: row.createdAt, answers: answers(row) });
  const paymentMethodNames: Record<string, string> = { cash: 'dinheiro', pix: 'Pix', credit_card: 'cartão de crédito', debit_card: 'cartão de débito' };
  const events: any[] = [
    ...followupRows.filter((row) => !charges.has(row.id)).map((row) => ({ type: 'followup', at: row.createdAt, title: `Acompanhamento: ${row.offerNameSnapshot}`, details: { ...idShape(row), offerName: row.offerNameSnapshot, items: itemRows.filter((item) => item.followupId === row.id).map(idShape) } })),
    ...appointmentRows.map((row) => ({ type: 'appointment', at: row.startsAt, title: `Agendamento · ${({ planned: 'agendado', confirmed: 'confirmado', rescheduled: 'remarcado', cancelled: 'cancelado', no_show: 'faltou' } as Record<string, string>)[row.status] ?? row.status}`, details: { ...appointmentDetails(row), professionalName: names.get(row.professionalUserId!) ?? null, patientConfirmedAt: confirmed.get(row.id) ?? null } })),
    ...attendanceRows.map((row) => {
      const label = row.status === 'cancelled' ? 'cancelado' : 'realizado';
      return { type: 'attendance', at: row.performedAt, title: `${row.procedureName} ${label}`, details: attendanceDetails(row) };
    }),
    ...paymentRows.map((row) => ({ type: 'payment', at: row.receivedAt, title: `Pagamento: ${paymentMethodNames[row.method] ?? row.method}`, details: readPayment(row) })),
    ...anamnesisRows.map((row) => {
      const answered = row.submittedAt !== null;
      const expired = row.validUntil !== null && row.validUntil < now;
      const status = answered ? (expired ? 'vencida' : 'respondida') : 'pendente';
      return { type: 'anamnesis', at: row.submittedAt ?? row.createdAt, title: `${row.titleSnapshot} · ${status}`, details: anamnesisDetails(row) };
    }),
  ];
  const pending = events.filter((event) => (event.type === 'appointment' && event.details.status === 'planned') || (event.type === 'anamnesis' && /pendente|vencida/.test(event.title)));
  return { patient: patientResponse(patient, actorId), events: events.sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime()), pending };
}
