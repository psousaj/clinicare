/**
 * Evolução clínica e problemas do paciente (spec 2.1 G, ADR 0022).
 *
 * O texto gravado nunca muda: retificar cria outra evolução que aponta para a anterior, e anular só marca, com
 * motivo. Problema é criado e resolvido. Ler não filtra paciente arquivado (é histórico); toda escrita passa por
 * `requireActivePatient`, que trava o paciente e assim serializa as retificações dele. O plano é conferido nas rotas.
 */
import { and, asc, eq } from 'drizzle-orm';
import { attendances, buildProtectedAad, clinicalNotes, decryptValue, encryptValue, getDatabase, patientProblems, patients } from '@clinicare/db';
import type { ClinicSession } from './auth-routes';
import { civilDateOf } from './civil-date';
import { isUuid, requireActivePatient } from './patients';
import { memberNames, memberRegistrations } from './professionals';

type Database = ReturnType<typeof getDatabase>;
type Executor = Pick<Database, 'select'>;
type NoteRow = typeof clinicalNotes.$inferSelect;
type ProblemRow = typeof patientProblems.$inferSelect;

export const CLINICAL_TEXT_LIMIT = 20_000;
export const PROBLEM_KINDS = ['problem', 'allergy', 'medication', 'observation'] as const;
export type ProblemKind = (typeof PROBLEM_KINDS)[number];

const fail = (message: string, status: 400 | 403 | 404 | 409, code?: string) => Object.assign(new Error(message), { status, ...(code ? { code } : {}) });
const invalidNote = (message: string) => fail(message, 400, 'CLINICAL_NOTE_INVALID');
const invalidProblem = (message: string) => fail(message, 400, 'PATIENT_PROBLEM_INVALID');
const patientNotFound = () => fail('Paciente não encontrado.', 404);
const noteNotFound = () => fail('Evolução não encontrada.', 404);
const problemNotFound = () => fail('Registro não encontrado.', 404);
const alreadyReplaced = () => fail('Esta evolução já foi retificada. Recarregue a página.', 409, 'NOTE_ALREADY_REPLACED');
const voided = () => fail('Esta evolução foi anulada.', 409, 'NOTE_VOIDED');

// Cifra

function seal(tenantId: string, table: string, id: string, column: string, value: string) {
  return encryptValue(value, buildProtectedAad(tenantId, table, id, column));
}
const open = (tenantId: string, table: string, id: string, column: string, ciphertext: string, nonce: string, keyVersion: number) =>
  decryptValue({ ciphertext, nonce, keyVersion }, buildProtectedAad(tenantId, table, id, column, keyVersion));

/** O motivo de uma evolução anulada. */
export const revealVoidReason = (row: NoteRow) =>
  open(row.tenantId, 'clinical_notes', row.id, 'void_reason', row.voidReasonCiphertext!, row.voidReasonNonce!, row.voidReasonKeyVersion!);

// Validação

function requiredText(value: unknown, label: string, invalid: (message: string) => Error) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) throw invalid(`Informe ${label}.`);
  if (text.length > CLINICAL_TEXT_LIMIT) throw invalid(`Use até ${CLINICAL_TEXT_LIMIT.toLocaleString('pt-BR')} caracteres.`);
  return text;
}

/** Instante com fuso: só a data seria lida como meia-noite UTC, que aqui é o dia anterior. */
const INSTANT = /^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

function occurrence(value: unknown) {
  const day = typeof value === 'string' ? INSTANT.exec(value)?.[1] : undefined;
  const instant = new Date(day ? value as string : Number.NaN);
  if (!day || day < '1900-01-01' || Number.isNaN(instant.getTime()) || new Date(`${day}T00:00:00Z`).toISOString().slice(0, 10) !== day) throw invalidNote('Data inválida.');
  if (civilDateOf(instant) > civilDateOf(new Date())) throw invalidNote('A data não pode ser futura.');
  return instant;
}

const optionalId = (value: unknown, label: string) => {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || !isUuid(value)) throw invalidNote(`${label} inválido.`);
  return value.toLowerCase();
};

// Respostas

const personOf = (names: Map<string, string>, id: string) => ({ id, name: names.get(id) ?? '' });
const authorOf = (names: Map<string, string>, registrations: Map<string, string>, id: string) =>
  ({ ...personOf(names, id), registration: registrations.get(id) ?? null });

async function peopleOf(executor: Executor, tenantId: string, ids: Array<string | null>) {
  return { names: await memberNames(executor, ids), registrations: await memberRegistrations(executor, tenantId, ids) };
}

async function noteShapes(executor: Executor, tenantId: string, rows: NoteRow[]) {
  const { names, registrations } = await peopleOf(executor, tenantId, rows.flatMap((row) => [row.authorUserId, row.voidedByUserId]));
  const replacedBy = new Map(rows.flatMap((row) => (row.replacesId ? [[row.replacesId, row.id] as const] : [])));
  // Lista fechada de campos: as colunas cifradas não saem do servidor.
  return rows.map((row) => ({
    id: row.id,
    patientId: row.patientId,
    attendanceId: row.attendanceId,
    occurredAt: row.occurredAt,
    content: open(tenantId, 'clinical_notes', row.id, 'content', row.contentCiphertext, row.contentNonce, row.contentKeyVersion),
    author: authorOf(names, registrations, row.authorUserId),
    createdAt: row.createdAt,
    replacesId: row.replacesId,
    replacedById: replacedBy.get(row.id) ?? null,
    voided: row.voidedAt ? {
      at: row.voidedAt,
      by: personOf(names, row.voidedByUserId!),
      reason: revealVoidReason(row),
    } : null,
  }));
}

async function problemShapes(executor: Executor, tenantId: string, rows: ProblemRow[]) {
  const { names, registrations } = await peopleOf(executor, tenantId, rows.flatMap((row) => [row.createdByUserId, row.resolvedByUserId]));
  return rows.map((row) => ({
    id: row.id,
    patientId: row.patientId,
    kind: row.kind as ProblemKind,
    content: open(tenantId, 'patient_problems', row.id, 'content', row.contentCiphertext, row.contentNonce, row.contentKeyVersion),
    author: authorOf(names, registrations, row.createdByUserId),
    createdAt: row.createdAt,
    resolvedAt: row.resolvedAt,
    resolvedBy: row.resolvedByUserId ? personOf(names, row.resolvedByUserId) : null,
  }));
}

/** Para as leituras: o paciente precisa ser da clínica, arquivado ou não. */
async function requireOwnPatient(executor: Executor, tenantId: string, patientId: string) {
  const [row] = isUuid(patientId)
    ? await executor.select({ id: patients.id }).from(patients).where(and(eq(patients.tenantId, tenantId), eq(patients.id, patientId)))
    : [];
  if (!row) throw patientNotFound();
}

const notesOf = (executor: Executor, tenantId: string, patientId: string) => executor.select().from(clinicalNotes)
  .where(and(eq(clinicalNotes.tenantId, tenantId), eq(clinicalNotes.patientId, patientId)))
  .orderBy(asc(clinicalNotes.occurredAt), asc(clinicalNotes.createdAt), asc(clinicalNotes.id));

/** A evolução como sai na lista, com quem a retificou. */
async function noteResponse(executor: Executor, tenantId: string, patientId: string, noteId: string) {
  const shapes = await noteShapes(executor, tenantId, await notesOf(executor, tenantId, patientId));
  return shapes.find((note) => note.id === noteId)!;
}

// Evolução

export async function listClinicalNotes(tenantId: string, patientId: string) {
  const db = getDatabase();
  await requireOwnPatient(db, tenantId, patientId);
  return noteShapes(db, tenantId, await notesOf(db, tenantId, patientId));
}

/** Retificar e anular são só do autor ou do administrador. */
function requireNoteAuthor(actor: ClinicSession, note: NoteRow) {
  if (actor.role !== 'admin' && note.authorUserId !== actor.userId) {
    throw fail('Só quem escreveu a evolução ou um administrador pode retificá-la ou anulá-la.', 403, 'NOTE_AUTHOR_REQUIRED');
  }
}

const isUniqueViolation = (error: unknown) => {
  const code = (value: unknown) => (value as { code?: unknown } | null)?.code;
  return code(error) === '23505' || code((error as { cause?: unknown } | null)?.cause) === '23505';
};

export async function createClinicalNote(actor: ClinicSession, patientId: string, body: unknown) {
  const input = body as { content?: unknown; occurredAt?: unknown; attendanceId?: unknown; replacesId?: unknown } | null;
  const content = requiredText(input?.content, 'o texto da evolução', invalidNote);
  const occurredAt = occurrence(input?.occurredAt);
  const attendanceId = optionalId(input?.attendanceId, 'Atendimento');
  const replacesId = optionalId(input?.replacesId, 'Retificação');
  const { tenantId } = actor;
  try {
    return await getDatabase().transaction(async (tx) => {
      const patient = await requireActivePatient(tx, tenantId, patientId);
      if (attendanceId) {
        const [attendance] = await tx.select({ id: attendances.id }).from(attendances)
          .where(and(eq(attendances.tenantId, tenantId), eq(attendances.patientId, patient.id), eq(attendances.id, attendanceId)));
        if (!attendance) throw invalidNote('O atendimento não é deste paciente.');
      }
      if (replacesId) {
        const rows = await notesOf(tx, tenantId, patient.id);
        const original = rows.find((row) => row.id === replacesId);
        if (!original) throw noteNotFound();
        requireNoteAuthor(actor, original);
        if (original.voidedAt) throw voided();
        if (rows.some((row) => row.replacesId === replacesId)) throw alreadyReplaced();
      }
      const id = crypto.randomUUID();
      const sealed = seal(tenantId, 'clinical_notes', id, 'content', content);
      await tx.insert(clinicalNotes).values({
        id, tenantId, patientId: patient.id, attendanceId, replacesId, occurredAt, authorUserId: actor.userId,
        contentCiphertext: sealed.ciphertext, contentNonce: sealed.nonce, contentKeyVersion: sealed.keyVersion,
      });
      return noteResponse(tx, tenantId, patient.id, id);
    });
  } catch (error) {
    // A trava do paciente já serializa; o índice único segura o resto.
    if (replacesId && isUniqueViolation(error)) throw alreadyReplaced();
    throw error;
  }
}

export async function voidClinicalNote(actor: ClinicSession, noteId: string, body: unknown) {
  const reason = requiredText((body as { reason?: unknown } | null)?.reason, 'o motivo da anulação', invalidNote);
  const { tenantId } = actor;
  if (!isUuid(noteId)) throw noteNotFound();
  const where = and(eq(clinicalNotes.tenantId, tenantId), eq(clinicalNotes.id, noteId));
  return getDatabase().transaction(async (tx) => {
    const [owner] = await tx.select({ patientId: clinicalNotes.patientId }).from(clinicalNotes).where(where);
    if (!owner) throw noteNotFound();
    await requireActivePatient(tx, tenantId, owner.patientId);
    const [note] = await tx.select().from(clinicalNotes).where(where);
    if (!note) throw noteNotFound();
    requireNoteAuthor(actor, note);
    // O primeiro motivo não se sobrescreve.
    if (note.voidedAt) throw voided();
    const sealed = seal(tenantId, 'clinical_notes', note.id, 'void_reason', reason);
    await tx.update(clinicalNotes).set({
      voidedAt: new Date(), voidedByUserId: actor.userId,
      voidReasonCiphertext: sealed.ciphertext, voidReasonNonce: sealed.nonce, voidReasonKeyVersion: sealed.keyVersion,
    }).where(where);
    return noteResponse(tx, tenantId, note.patientId, note.id);
  });
}

// Problemas, alergias, medicamentos e observações

export async function listPatientProblems(tenantId: string, patientId: string) {
  const db = getDatabase();
  await requireOwnPatient(db, tenantId, patientId);
  const rows = await db.select().from(patientProblems)
    .where(and(eq(patientProblems.tenantId, tenantId), eq(patientProblems.patientId, patientId)))
    .orderBy(asc(patientProblems.createdAt), asc(patientProblems.id));
  return problemShapes(db, tenantId, rows);
}

export async function createPatientProblem(actor: ClinicSession, patientId: string, body: unknown) {
  const input = body as { kind?: unknown; content?: unknown } | null;
  const kind = PROBLEM_KINDS.find((value) => value === input?.kind);
  if (!kind) throw invalidProblem('Tipo inválido.');
  const content = requiredText(input?.content, 'a descrição', invalidProblem);
  const { tenantId } = actor;
  return getDatabase().transaction(async (tx) => {
    const patient = await requireActivePatient(tx, tenantId, patientId);
    const id = crypto.randomUUID();
    const sealed = seal(tenantId, 'patient_problems', id, 'content', content);
    const [row] = await tx.insert(patientProblems).values({
      id, tenantId, patientId: patient.id, kind, createdByUserId: actor.userId,
      contentCiphertext: sealed.ciphertext, contentNonce: sealed.nonce, contentKeyVersion: sealed.keyVersion,
    }).returning();
    return (await problemShapes(tx, tenantId, [row!]))[0]!;
  });
}

/** Repetir é inofensivo: a primeira resolução fica. */
export async function resolvePatientProblem(actor: ClinicSession, problemId: string) {
  const { tenantId } = actor;
  if (!isUuid(problemId)) throw problemNotFound();
  const where = and(eq(patientProblems.tenantId, tenantId), eq(patientProblems.id, problemId));
  return getDatabase().transaction(async (tx) => {
    const [owner] = await tx.select({ patientId: patientProblems.patientId }).from(patientProblems).where(where);
    if (!owner) throw problemNotFound();
    await requireActivePatient(tx, tenantId, owner.patientId);
    let [row] = await tx.select().from(patientProblems).where(where);
    if (!row) throw problemNotFound();
    if (!row.resolvedAt) [row] = await tx.update(patientProblems).set({ resolvedAt: new Date(), resolvedByUserId: actor.userId }).where(where).returning();
    return (await problemShapes(tx, tenantId, [row!]))[0]!;
  });
}
