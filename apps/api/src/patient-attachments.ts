/**
 * Anexos e exames do paciente (spec 2.1 F): presign, envio direto ao storage e finalização.
 *
 * O objeto do envio é provisório. Na finalização o servidor lê o que chegou, confere o tamanho e a assinatura do
 * arquivo e grava esses mesmos bytes num objeto novo, que nunca teve URL de escrita: a URL de envio, que ainda vale
 * por alguns minutos, não troca o que foi conferido. Os dois objetos passam por `document_cleanup_jobs`: o que sobra
 * de um envio abandonado, recusado ou interrompido é apagado pela fila.
 */
import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { and, asc, desc, eq } from 'drizzle-orm';
import {
  attendances, buildProtectedAad, decryptValue, documentCleanupJobs, encryptValue, getDatabase, patientAttachments, patients,
} from '@clinicare/db';
import type { ClinicSession } from './auth-routes';
import { civilDateOf } from './civil-date';
import { retryDocumentCleanupJob } from './clinical';
import { logger } from './logger';
import { isUuid, requireActivePatient } from './patients';
import { memberNames } from './professionals';
import { downloadObjectBytes, downloadUrl, uploadObjectBytes, uploadUrl, newObjectKey } from './storage';

type Database = ReturnType<typeof getDatabase>;
type Executor = Pick<Database, 'select'>;
type AttachmentRow = typeof patientAttachments.$inferSelect;

export const ATTACHMENT_MAX_BYTES = 20_000_000;
export const ATTACHMENT_CATEGORIES = ['exam', 'document', 'prescription', 'other'] as const;
export type AttachmentCategory = (typeof ATTACHMENT_CATEGORIES)[number];
export const CATEGORY_NAMES: Record<string, string> = { exam: 'exame', document: 'documento', prescription: 'receita', other: 'outro' };
const LIMITS = { title: 200, fileName: 255, reason: 2_000 };
/** Prazo das URLs assinadas, de envio e de leitura. */
export const ATTACHMENT_URL_SECONDS = 300;
/** Prazo para finalizar; depois dele a fila pode apagar o que foi enviado. */
const UPLOAD_TOKEN_MS = 60 * 60 * 1000;

const startsWith = (bytes: Uint8Array, signature: number[], offset = 0) => signature.every((byte, index) => bytes[offset + index] === byte);
const codes = (text: string) => [...text].map((character) => character.charCodeAt(0));

/** Tipos aceitos e a assinatura que o conteúdo precisa ter: a extensão e o `Content-Type` do envio não provam nada. */
export const ATTACHMENT_TYPES: Record<string, { extension: string; matches: (bytes: Uint8Array) => boolean }> = {
  'application/pdf': { extension: 'pdf', matches: (bytes) => startsWith(bytes, codes('%PDF-')) },
  'image/jpeg': { extension: 'jpg', matches: (bytes) => startsWith(bytes, [0xff, 0xd8, 0xff]) },
  'image/png': { extension: 'png', matches: (bytes) => startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) },
  'image/webp': { extension: 'webp', matches: (bytes) => startsWith(bytes, codes('RIFF')) && startsWith(bytes, codes('WEBP'), 8) },
};

const fail = (message: string, status: 400 | 404 | 409 | 503, code?: string) => Object.assign(new Error(message), { status, ...(code ? { code } : {}) });
const invalid = (message: string) => fail(message, 400, 'ATTACHMENT_INVALID');
const patientNotFound = () => fail('Paciente não encontrado.', 404);
const attachmentNotFound = () => fail('Anexo não encontrado.', 404);
const used = () => fail('Este envio já foi salvo. Recarregue a lista de anexos.', 409, 'ATTACHMENT_UPLOAD_USED');
const sendAgain = () => invalid('O envio não vale mais. Envie o arquivo de novo.');

// Cifra

function seal(tenantId: string, id: string, column: string, value: string) {
  return encryptValue(value, buildProtectedAad(tenantId, 'patient_attachments', id, column));
}
const open = (row: AttachmentRow, column: string, ciphertext: string, nonce: string, keyVersion: number) =>
  decryptValue({ ciphertext, nonce, keyVersion }, buildProtectedAad(row.tenantId, 'patient_attachments', row.id, column, keyVersion));

export const revealTitle = (row: AttachmentRow) => open(row, 'title', row.titleCiphertext, row.titleNonce, row.titleKeyVersion);
export const revealOriginalName = (row: AttachmentRow) => row.originalNameCiphertext === null ? null
  : open(row, 'original_name', row.originalNameCiphertext, row.originalNameNonce!, row.originalNameKeyVersion!);
export const revealDeleteReason = (row: AttachmentRow) => row.deleteReasonCiphertext === null ? null
  : open(row, 'delete_reason', row.deleteReasonCiphertext, row.deleteReasonNonce!, row.deleteReasonKeyVersion!);

// Token de envio

type Upload = { id: string; tenantId: string; patientId: string; objectKey: string; contentType: string; size: number; jobId: string; expiresAt: number };

function signature(payload: string) {
  const secret = process.env.UPLOAD_SIGNING_KEY;
  if (!secret) throw new Error('UPLOAD_SIGNING_KEY is required for attachment uploads.');
  // O prefixo separa este uso da mesma chave no envio de fotos.
  return createHmac('sha256', secret).update(`patient-attachment:${payload}`).digest('base64url');
}

function signUpload(upload: Upload) {
  const payload = Buffer.from(JSON.stringify(upload)).toString('base64url');
  return `${payload}.${signature(payload)}`;
}

function readUpload(token: unknown, tenantId: string, patientId: string): Upload {
  const [payload, provided, ...rest] = typeof token === 'string' ? token.split('.') : [];
  const wanted = payload && provided && !rest.length ? Buffer.from(signature(payload)) : null;
  if (!wanted || Buffer.byteLength(provided!) !== wanted.length || !timingSafeEqual(Buffer.from(provided!), wanted)) throw invalid('Envio não autorizado.');
  const upload = JSON.parse(Buffer.from(payload!, 'base64url').toString()) as Upload;
  if (upload.tenantId !== tenantId || upload.patientId !== patientId.toLowerCase()) throw invalid('Envio não autorizado.');
  return upload;
}

// Fila de limpeza

async function reserveObject(tenantId: string, objectKey: string) {
  const [job] = await getDatabase().insert(documentCleanupJobs)
    .values({ tenantId, objectKeys: [objectKey], status: 'reserved', reservationExpiresAt: new Date(Date.now() + UPLOAD_TOKEN_MS) })
    .returning({ id: documentCleanupJobs.id });
  return job!.id;
}

/** A falha fica registrada no trabalho, que a fila tenta de novo. */
async function runCleanup(tenantId: string, jobId: string) {
  const result = await retryDocumentCleanupJob(tenantId, jobId);
  if (result.status === 'failed') logger.error('patient_attachment.cleanup_failed', { tenantId, jobId });
}

const reservation = (tenantId: string, jobId: string) => and(
  eq(documentCleanupJobs.tenantId, tenantId), eq(documentCleanupJobs.id, jobId), eq(documentCleanupJobs.status, 'reserved'),
);

async function discard(tenantId: string, jobId: string) {
  await getDatabase().update(documentCleanupJobs).set({ status: 'pending', reservationExpiresAt: null, updatedAt: new Date() }).where(reservation(tenantId, jobId));
  await runCleanup(tenantId, jobId);
}

// Validação

function requiredText(value: unknown, label: string, limit: number) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) throw invalid(`Informe ${label}.`);
  if (text.length > limit) throw invalid(`Use até ${limit} caracteres em ${label}.`);
  return text;
}

/** Só o nome, sem o caminho que algum navegador antigo manda junto. */
function fileNameOf(value: unknown) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw invalid('Nome do arquivo inválido.');
  const name = value.split(/[/\\]/).at(-1)!.trim();
  if (name.length > LIMITS.fileName) throw invalid(`Use até ${LIMITS.fileName} caracteres no nome do arquivo.`);
  return name || null;
}

function civilDate(value: unknown) {
  if (value === undefined || value === null || value === '') return null;
  const instant = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T00:00:00Z`) : null;
  if (!instant || Number.isNaN(instant.getTime()) || instant.toISOString().slice(0, 10) !== value || value < '1900-01-01') throw invalid('Data do documento inválida.');
  return value as string;
}

// Leitura

function shapes(rows: AttachmentRow[], names: Map<string, string>) {
  const person = (id: string) => ({ id, name: names.get(id) ?? '' });
  // Lista fechada de campos: a chave do objeto, o resumo e as colunas cifradas não saem do servidor.
  return rows.map((row) => ({
    id: row.id,
    patientId: row.patientId,
    attendanceId: row.attendanceId,
    title: revealTitle(row),
    fileName: revealOriginalName(row),
    category: row.category as AttachmentCategory,
    documentDate: row.documentDate,
    contentType: row.contentType,
    size: row.contentSize,
    uploadedBy: person(row.uploadedByUserId),
    createdAt: row.createdAt,
    deleted: row.deletedAt ? { at: row.deletedAt, by: person(row.deletedByUserId!), reason: revealDeleteReason(row)! } : null,
  }));
}

async function responsesOf(executor: Executor, rows: AttachmentRow[]) {
  return shapes(rows, await memberNames(executor, rows.flatMap((row) => [row.uploadedByUserId, row.deletedByUserId])));
}

/** Do mais novo para o mais antigo, com os excluídos. Ler não filtra paciente arquivado. */
export async function listAttachments(tenantId: string, patientId: string) {
  const db = getDatabase();
  const [patient] = isUuid(patientId)
    ? await db.select({ id: patients.id }).from(patients).where(and(eq(patients.tenantId, tenantId), eq(patients.id, patientId)))
    : [];
  if (!patient) throw patientNotFound();
  const rows = await db.select().from(patientAttachments)
    .where(and(eq(patientAttachments.tenantId, tenantId), eq(patientAttachments.patientId, patientId)))
    .orderBy(desc(patientAttachments.createdAt), asc(patientAttachments.id));
  return responsesOf(db, rows);
}

const attachmentWhere = (tenantId: string, id: string) => and(eq(patientAttachments.tenantId, tenantId), eq(patientAttachments.id, id));

export async function attachmentFile(tenantId: string, id: string) {
  const [row] = isUuid(id) ? await getDatabase().select().from(patientAttachments).where(attachmentWhere(tenantId, id)) : [];
  if (!row || row.deletedAt) throw attachmentNotFound();
  // Sem título nem nome original: a URL fica no histórico do navegador e nos registros do storage.
  const name = `${CATEGORY_NAMES[row.category]}-${row.documentDate ?? civilDateOf(row.createdAt)}.${ATTACHMENT_TYPES[row.contentType]!.extension}`;
  const url = await downloadUrl(row.objectKey, { expiresIn: ATTACHMENT_URL_SECONDS, contentType: row.contentType, contentDisposition: `inline; filename="${name}"` });
  if (!url) throw fail('O armazenamento de arquivos está indisponível.', 503);
  return { url, expiresInSeconds: ATTACHMENT_URL_SECONDS };
}

// Envio

export async function presignAttachment(actor: ClinicSession, patientId: string, body: unknown) {
  const input = body as { contentType?: unknown; size?: unknown } | null;
  const contentType = input?.contentType;
  if (typeof contentType !== 'string' || !Object.hasOwn(ATTACHMENT_TYPES, contentType)) throw invalid('Envie um arquivo PDF, JPEG, PNG ou WebP.');
  const size = input!.size;
  if (!Number.isInteger(size) || (size as number) < 1 || (size as number) > ATTACHMENT_MAX_BYTES) throw invalid(`O arquivo deve ter até ${ATTACHMENT_MAX_BYTES / 1_000_000} MB.`);
  const { tenantId } = actor;
  const patient = await getDatabase().transaction((tx) => requireActivePatient(tx, tenantId, patientId));
  const objectKey = newObjectKey({ tenantId, patientId: patient.id, kind: 'anexos' });
  const url = await uploadUrl(objectKey, contentType);
  const jobId = await reserveObject(tenantId, objectKey);
  const uploadToken = signUpload({ id: randomUUID(), tenantId, patientId: patient.id, objectKey, contentType, size: size as number, jobId, expiresAt: Date.now() + UPLOAD_TOKEN_MS });
  return { uploadUrl: url, uploadToken, expiresInSeconds: ATTACHMENT_URL_SECONDS };
}

/** Os bytes enviados, se forem o que foi declarado. O divergente é apagado, e o token deixa de valer. */
async function receivedBytes(upload: Upload) {
  const reject = async (message: string) => {
    await discard(upload.tenantId, upload.jobId);
    return invalid(message);
  };
  let bytes: Uint8Array;
  try {
    bytes = await downloadObjectBytes(upload.objectKey, ATTACHMENT_MAX_BYTES);
  } catch (error) {
    const name = error instanceof Error ? error.name : '';
    if (name === 'ObjectTooLarge') throw await reject('O arquivo enviado é maior que o permitido.');
    if (name === 'NoSuchKey') throw invalid('O arquivo ainda não chegou ao armazenamento. Envie de novo.');
    throw error;
  }
  if (bytes.byteLength !== upload.size) throw await reject('O arquivo enviado não tem o tamanho informado.');
  if (!ATTACHMENT_TYPES[upload.contentType]!.matches(bytes)) throw await reject('O conteúdo do arquivo não é um PDF, JPEG, PNG ou WebP do tipo informado.');
  return bytes;
}

async function requireOwnAttendance(executor: Executor, tenantId: string, patientId: string, attendanceId: string) {
  const [attendance] = await executor.select({ id: attendances.id }).from(attendances)
    .where(and(eq(attendances.tenantId, tenantId), eq(attendances.patientId, patientId), eq(attendances.id, attendanceId)));
  if (!attendance) throw invalid('O atendimento não é deste paciente.');
}

export async function createAttachment(actor: ClinicSession, patientId: string, body: unknown) {
  const input = body as { uploadToken?: unknown; title?: unknown; category?: unknown; documentDate?: unknown; attendanceId?: unknown; fileName?: unknown } | null;
  const { tenantId } = actor;
  // Primeiro o paciente: outra clínica recebe 404 antes de qualquer resposta sobre o envio.
  const patient = await getDatabase().transaction((tx) => requireActivePatient(tx, tenantId, patientId));
  const upload = readUpload(input?.uploadToken, tenantId, patient.id);
  const title = requiredText(input?.title, 'o título', LIMITS.title);
  const category = ATTACHMENT_CATEGORIES.find((value) => value === input?.category);
  if (!category) throw invalid('Categoria inválida.');
  const documentDate = civilDate(input?.documentDate);
  const attendanceId = input?.attendanceId ?? null;
  if (attendanceId !== null && (typeof attendanceId !== 'string' || !isUuid(attendanceId))) throw invalid('Atendimento inválido.');
  const fileName = fileNameOf(input?.fileName);

  const alreadySaved = async (executor: Executor) => (await executor.select({ id: patientAttachments.id }).from(patientAttachments).where(attachmentWhere(tenantId, upload.id))).length > 0;
  const db = getDatabase();
  const [pending] = await db.select({ id: documentCleanupJobs.id }).from(documentCleanupJobs).where(reservation(tenantId, upload.jobId));
  if (!pending || upload.expiresAt <= Date.now()) {
    if (await alreadySaved(db)) throw used();
    throw sendAgain();
  }
  if (attendanceId) await requireOwnAttendance(db, tenantId, patient.id, attendanceId);
  let bytes: Uint8Array;
  try {
    bytes = await receivedBytes(upload);
  } catch (error) {
    // Uma finalização simultânea do mesmo envio pode ter apagado o objeto provisório.
    if (await alreadySaved(db)) throw used();
    throw error;
  }

  const objectKey = newObjectKey({ tenantId, patientId: patient.id, kind: 'anexos' });
  const jobId = await reserveObject(tenantId, objectKey);
  let response: Awaited<ReturnType<typeof responsesOf>>[number];
  try {
    await uploadObjectBytes(objectKey, bytes, upload.contentType);
    response = await db.transaction(async (tx) => {
      await requireActivePatient(tx, tenantId, patient.id);
      if (await alreadySaved(tx)) throw used();
      const [claimed] = await tx.update(documentCleanupJobs).set({ status: 'pending', reservationExpiresAt: null, updatedAt: new Date() })
        .where(reservation(tenantId, upload.jobId)).returning({ id: documentCleanupJobs.id });
      if (!claimed) throw sendAgain();
      const sealedTitle = seal(tenantId, upload.id, 'title', title);
      const sealedName = fileName === null ? null : seal(tenantId, upload.id, 'original_name', fileName);
      const [row] = await tx.insert(patientAttachments).values({
        id: upload.id, tenantId, patientId: patient.id, attendanceId, category, documentDate, objectKey,
        contentType: upload.contentType, contentSize: bytes.byteLength, contentHash: createHash('sha256').update(bytes).digest('hex'),
        titleCiphertext: sealedTitle.ciphertext, titleNonce: sealedTitle.nonce, titleKeyVersion: sealedTitle.keyVersion,
        originalNameCiphertext: sealedName?.ciphertext ?? null, originalNameNonce: sealedName?.nonce ?? null, originalNameKeyVersion: sealedName?.keyVersion ?? null,
        uploadedByUserId: actor.userId,
      }).returning();
      // O objeto definitivo passa a ter dono: a reserva dele sai da fila sem apagar nada. Sem a reserva, a fila já pode
      // ter apagado o objeto, e o anexo não é gravado.
      const [held] = await tx.delete(documentCleanupJobs).where(reservation(tenantId, jobId)).returning({ id: documentCleanupJobs.id });
      if (!held) throw sendAgain();
      return (await responsesOf(tx, [row!]))[0]!;
    });
  } catch (error) {
    await discard(tenantId, jobId);
    throw error;
  }
  await runCleanup(tenantId, upload.jobId);
  return response;
}

// Exclusão

export async function deleteAttachment(actor: ClinicSession, id: string, body: unknown) {
  const reason = requiredText((body as { reason?: unknown } | null)?.reason, 'o motivo da exclusão', LIMITS.reason);
  const { tenantId } = actor;
  if (!isUuid(id)) throw attachmentNotFound();
  const where = attachmentWhere(tenantId, id);
  const { response, jobId } = await getDatabase().transaction(async (tx) => {
    const [owner] = await tx.select({ patientId: patientAttachments.patientId }).from(patientAttachments).where(where);
    if (!owner) throw attachmentNotFound();
    await requireActivePatient(tx, tenantId, owner.patientId);
    const [row] = await tx.select().from(patientAttachments).where(where);
    if (!row) throw attachmentNotFound();
    // O primeiro motivo não se sobrescreve.
    if (row.deletedAt) throw fail('Este anexo já foi excluído.', 409, 'ATTACHMENT_DELETED');
    const sealed = seal(tenantId, row.id, 'delete_reason', reason);
    const [deleted] = await tx.update(patientAttachments).set({
      deletedAt: new Date(), deletedByUserId: actor.userId,
      deleteReasonCiphertext: sealed.ciphertext, deleteReasonNonce: sealed.nonce, deleteReasonKeyVersion: sealed.keyVersion,
    }).where(where).returning();
    const [job] = await tx.insert(documentCleanupJobs).values({ tenantId, objectKeys: [row.objectKey], status: 'pending' }).returning({ id: documentCleanupJobs.id });
    return { response: (await responsesOf(tx, [deleted!]))[0]!, jobId: job!.id };
  });
  await runCleanup(tenantId, jobId);
  return response;
}
