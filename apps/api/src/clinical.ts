import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  anamneses, anamnesisProcedures, anamnesisVersions, appliedAnamneses, appliedAnamnesisNotes, appliedDocuments,
  authUsers, documentCleanupJobs, followupContracts, followups, getDatabase, patients, procedures, professionals, tenants, appliedDocumentRevisions, userTenantMemberships,
  buildProtectedAad, decryptValue, encryptValue,
} from '@clinicare/db';
import { copyVerifiedPdfObject, deleteObject, downloadUrl, verifyPdfObject, newObjectKey } from './storage';
import { anamnesisValidUntil } from './anamnesis-validity';
import { withoutAnamnesisAlerts } from '@clinicare/config/anamnesis-alerts';
import { recordConsent } from './consents';
import { privacyPath } from '@clinicare/config/legal';
import { requireActiveContractOwner, requireActiveOwner, requireActivePatient } from './patients';

const invalid = (message: string, status = 400) => Object.assign(new Error(message), { status });
const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');
const expiry = (days: number) => new Date(Date.now() + days * 86400000);
const jsonValue = (value: unknown) => JSON.stringify(value ?? {});
const protect = (tenantId: string, table: string, id: string, column: string, value: unknown) => {
  const encrypted = encryptValue(jsonValue(value), buildProtectedAad(tenantId, table, id, column));
  return { [`${column}Ciphertext`]: encrypted.ciphertext, [`${column}Nonce`]: encrypted.nonce, [`${column}KeyVersion`]: encrypted.keyVersion };
};
const unprotect = (tenantId: string, table: string, id: string, column: string, row: any) => {
  if (!row[`${column}Ciphertext`]) return {};
  const value = decryptValue({ ciphertext: row[`${column}Ciphertext`], nonce: row[`${column}Nonce`], keyVersion: row[`${column}KeyVersion`] }, buildProtectedAad(tenantId, table, id, column));
  return JSON.parse(value);
};
const noteValue = (tenantId: string, id: string, row: any) => decryptValue({ ciphertext: row.contentCiphertext, nonce: row.contentNonce, keyVersion: row.contentKeyVersion }, buildProtectedAad(tenantId, 'applied_anamnesis_notes', id, 'content'));
const cancelledError = (message = 'Acompanhamento cancelado.') => Object.assign(new Error(message), { status: 409 });
async function followupCancelled(executor: any, tenantId: string, followupId: string) {
  const row = (await executor.select({ status: followups.status }).from(followups).where(and(eq(followups.tenantId, tenantId), eq(followups.id, followupId))))[0];
  return row?.status === 'cancelled';
}
const appliedShape = (row: any) => ({
  id: row.id, _id: row.id, tenantId: row.tenantId, patientId: row.patientId, followupId: row.followupId, procedureId: row.procedureId,
  anamnesisId: row.anamnesisId, version: row.version, title: row.titleSnapshot, titleSnapshot: row.titleSnapshot,
  schemaSnapshot: row.schemaSnapshot, required: row.required, submittedAt: row.submittedAt, validUntil: row.validUntil,
  createdAt: row.createdAt, draft: unprotect(row.tenantId, 'applied_anamneses', row.id, 'draft', row),
  answers: row.answersCiphertext ? unprotect(row.tenantId, 'applied_anamneses', row.id, 'answers', row) : null,
});

export async function createAppliedAnamnesis(tenantId: string, input: any) {
  if (!input?.patientId || !input?.anamnesisId || (!input?.followupId && !input?.procedureId) || (input?.followupId && input?.procedureId)) throw invalid('Paciente, oferta avulsa ou acompanhamento e anamnese são obrigatórios.');
  const db = getDatabase();
  return db.transaction(async (tx) => {
    await requireActivePatient(tx, tenantId, input.patientId);
    const followup = input.followupId
      ? (await tx.select().from(followups).where(and(eq(followups.tenantId, tenantId), eq(followups.id, input.followupId), eq(followups.patientId, input.patientId))))[0]
      : null;
    const procedure = input.procedureId
      ? (await tx.select({ id: procedures.id }).from(procedures)
          .innerJoin(anamnesisProcedures, and(eq(anamnesisProcedures.tenantId, procedures.tenantId), eq(anamnesisProcedures.procedureId, procedures.id), eq(anamnesisProcedures.anamnesisId, input.anamnesisId)))
          .where(and(eq(procedures.tenantId, tenantId), eq(procedures.id, input.procedureId), eq(procedures.active, true))))[0]
      : null;
    const form = (await tx.select().from(anamneses).where(and(eq(anamneses.tenantId, tenantId), eq(anamneses.id, input.anamnesisId))))[0];
    const version = form && (await tx.select().from(anamnesisVersions).where(and(eq(anamnesisVersions.tenantId, tenantId), eq(anamnesisVersions.anamnesisId, form.id), eq(anamnesisVersions.version, form.currentVersion))))[0];
    if ((!followup && !procedure) || !form || !version) throw invalid('Paciente, procedimento, acompanhamento ou anamnese não encontrados.', 404);
    if (followup?.status === 'cancelled') throw cancelledError();
    const [row] = await tx.insert(appliedAnamneses).values({ tenantId, patientId: input.patientId, followupId: followup?.id ?? null, procedureId: procedure?.id ?? null, anamnesisId: form.id, version: version.version, titleSnapshot: form.title, schemaSnapshot: version.schema, validityMonths: form.validityMonths ?? 12, required: input.required !== false }).returning();
    return appliedShape(row);
  });
}

async function byToken(tx: any, token: string, includeClosed = false) {
  // O link de paciente arquivado não vale, nem o de quem foi desativado antes de arquivar revogar os links.
  const rows = await tx.select({ applied: appliedAnamneses, active: tenants.active }).from(appliedAnamneses).innerJoin(tenants, eq(tenants.id, appliedAnamneses.tenantId)).innerJoin(patients, and(eq(patients.tenantId, appliedAnamneses.tenantId), eq(patients.id, appliedAnamneses.patientId), isNull(patients.deletedAt))).where(and(eq(appliedAnamneses.requestTokenHash, hashToken(token)), eq(tenants.active, true), includeClosed ? sql`true` : and(sql`${appliedAnamneses.requestExpiresAt} > now()`, isNull(appliedAnamneses.submittedAt))));
  return rows[0]?.applied;
}
/**
 * O link para gravar: trava o paciente e relê, porque arquivar revoga o link enquanto o envio está a caminho.
 * A resposta pública não diz que há um arquivamento.
 */
async function lockedByToken(tx: any, token: string) {
  const found = await byToken(tx, token);
  if (!found) return undefined;
  try {
    await requireActivePatient(tx, found.tenantId, found.patientId);
  } catch (error) {
    if ((error as { code?: unknown }).code === 'PATIENT_ARCHIVED') return undefined;
    throw error;
  }
  return byToken(tx, token);
}
// O paciente nunca sabe quais respostas levantam alerta (ADR 0030).
const publicShape = (row: any, branding: { clinicName: string; professionalName: string | null; professionalRegistration: string | null }, description: string | null = null) => ({ title: row.titleSnapshot, description, schema: withoutAnamnesisAlerts(row.schemaSnapshot), draft: unprotect(row.tenantId, 'applied_anamneses', row.id, 'draft', row), branding });
const clearDraft = { draftCiphertext: null, draftNonce: null, draftKeyVersion: null };

export async function createAnamnesisRequest(tenantId: string, appliedId: string) {
  const token = randomBytes(32).toString('base64url');
  const row = await getDatabase().transaction(async (tx) => {
    await requireActiveOwner(tx, tenantId, appliedAnamneses, appliedId);
    const applied = (await tx.select({ followupId: appliedAnamneses.followupId }).from(appliedAnamneses).where(and(eq(appliedAnamneses.tenantId, tenantId), eq(appliedAnamneses.id, appliedId))))[0];
    if (!applied) throw invalid('Anamnese aplicada não encontrada.', 404);
    if (applied.followupId && await followupCancelled(tx, tenantId, applied.followupId)) throw cancelledError();
    return (await tx.update(appliedAnamneses).set({ requestTokenHash: hashToken(token), requestExpiresAt: expiry(7), ...clearDraft }).where(and(eq(appliedAnamneses.tenantId, tenantId), eq(appliedAnamneses.id, appliedId), isNull(appliedAnamneses.submittedAt))).returning())[0];
  });
  if (!row) throw invalid('Anamnese aplicada não encontrada.', 404);
  return { id: row.id, url: `/public/anamnesis/${token}`, expiresAt: row.requestExpiresAt };
}
export async function refreshAnamnesisRequest(tenantId: string, appliedId: string) { return createAnamnesisRequest(tenantId, appliedId); }
export async function readPublicAnamnesis(token: string) {
  const db = getDatabase();
  const row = await byToken(db, token);
  if (!row) return null;
  if (row.followupId && await followupCancelled(db, row.tenantId, row.followupId)) return null;
  const tenant = (await db.select({ name: tenants.name }).from(tenants).where(eq(tenants.id, row.tenantId)))[0];
  const form = (await db.select({ description: anamneses.description }).from(anamneses).where(and(eq(anamneses.tenantId, row.tenantId), eq(anamneses.id, row.anamnesisId))))[0];
  const professional = (await db.select({ name: authUsers.name, registrationType: professionals.registrationType, registrationNumber: professionals.registrationNumber, registrationState: professionals.registrationState }).from(professionals).innerJoin(authUsers, eq(authUsers.id, professionals.userId))
    // Só quem continua na equipe e atende assina a marca; com várias pessoas, o administrador mais antigo vem primeiro.
    .innerJoin(userTenantMemberships, and(eq(userTenantMemberships.userId, professionals.userId), eq(userTenantMemberships.tenantId, professionals.tenantId), eq(userTenantMemberships.active, true), inArray(userTenantMemberships.role, ['admin', 'professional'])))
    .where(and(eq(professionals.tenantId, row.tenantId), eq(professionals.active, true)))
    .orderBy(sql`${userTenantMemberships.role} <> 'admin'`, userTenantMemberships.createdAt, userTenantMemberships.userId)
    .limit(1))[0];
  const professionalRegistration = professional?.registrationType && professional.registrationNumber ? `${professional.registrationType} ${professional.registrationNumber}${professional.registrationState ? `/${professional.registrationState}` : ''}` : null;
  const shape = publicShape(row, { clinicName: tenant?.name ?? 'Clínica', professionalName: professional?.name ?? null, professionalRegistration }, form?.description ?? null);
  return { ...shape, privacyPath: privacyPath(row.tenantId) };
}
export async function readAppliedAnamnesis(tenantId: string, appliedId: string) {
  const row = (await getDatabase().select().from(appliedAnamneses).where(and(eq(appliedAnamneses.tenantId, tenantId), eq(appliedAnamneses.id, appliedId))))[0];
  return row ? appliedShape(row) : null;
}
export async function saveAnamnesisDraft(token: string, draft: unknown, consentVersion: string) {
  const db = getDatabase();
  return db.transaction(async (tx) => {
    const row = await lockedByToken(tx, token);
    if (!row || row.submittedAt) return false;
    if (row.followupId && await followupCancelled(tx, row.tenantId, row.followupId)) return false;
    await tx.update(appliedAnamneses).set(protect(row.tenantId, 'applied_anamneses', row.id, 'draft', draft)).where(and(eq(appliedAnamneses.tenantId, row.tenantId), eq(appliedAnamneses.id, row.id), isNull(appliedAnamneses.submittedAt)));
    await recordConsent(tx, row.tenantId, consentVersion, { appliedAnamnesisId: row.id });
    return true;
  });
}
export async function submitPublicAnamnesis(token: string, answers: unknown, consentVersion: string) {
  const db = getDatabase();
  return db.transaction(async (tx) => {
    const candidate = await lockedByToken(tx, token);
    if (!candidate || candidate.submittedAt) return null;
    if (candidate.followupId && await followupCancelled(tx, candidate.tenantId, candidate.followupId)) return null;
    await tx.execute(sql`select id from applied_anamneses where tenant_id = ${candidate.tenantId} and id = ${candidate.id} for update`);
    const row = (await tx.select().from(appliedAnamneses).where(and(eq(appliedAnamneses.tenantId, candidate.tenantId), eq(appliedAnamneses.id, candidate.id), isNull(appliedAnamneses.submittedAt))))[0];
    if (!row) return null;
    const submittedAt = new Date();
    const [updated] = await tx.update(appliedAnamneses).set({ ...protect(row.tenantId, 'applied_anamneses', row.id, 'answers', answers), ...clearDraft, submittedAt, validUntil: anamnesisValidUntil(submittedAt, row.validityMonths), requestExpiresAt: submittedAt }).where(and(eq(appliedAnamneses.tenantId, row.tenantId), eq(appliedAnamneses.id, row.id), isNull(appliedAnamneses.submittedAt))).returning();
    if (!updated) return null;
    await recordConsent(tx, row.tenantId, consentVersion, { appliedAnamnesisId: row.id });
    return { submitted: true, validUntil: updated.validUntil };
  });
}
export async function answerAppliedAnamnesis(tenantId: string, appliedId: string, answers: unknown) { return Boolean(await submitApplied(tenantId, appliedId, answers)); }
async function submitApplied(tenantId: string, appliedId: string, answers: unknown) {
  const db = getDatabase();
  return db.transaction(async (tx) => {
    await requireActiveOwner(tx, tenantId, appliedAnamneses, appliedId);
    await tx.execute(sql`select id from applied_anamneses where tenant_id = ${tenantId} and id = ${appliedId} for update`);
    const row = (await tx.select().from(appliedAnamneses).where(and(eq(appliedAnamneses.tenantId, tenantId), eq(appliedAnamneses.id, appliedId), isNull(appliedAnamneses.submittedAt))))[0];
    if (!row) return null;
    if (row.followupId && await followupCancelled(tx, tenantId, row.followupId)) throw cancelledError();
    const submittedAt = new Date();
    return (await tx.update(appliedAnamneses).set({ ...protect(tenantId, 'applied_anamneses', appliedId, 'answers', answers), ...clearDraft, submittedAt, validUntil: anamnesisValidUntil(submittedAt, row.validityMonths) }).where(and(eq(appliedAnamneses.tenantId, tenantId), eq(appliedAnamneses.id, appliedId), isNull(appliedAnamneses.submittedAt))).returning())[0];
  });
}
export async function addAnamnesisNote(tenantId: string, responseId: string, content: string) {
  if (!content.trim()) throw invalid('Observação obrigatória.');
  const db = getDatabase();
  return db.transaction(async (tx) => {
    await requireActiveOwner(tx, tenantId, appliedAnamneses, responseId);
    const applied = (await tx.select({ id: appliedAnamneses.id, submittedAt: appliedAnamneses.submittedAt }).from(appliedAnamneses).where(and(eq(appliedAnamneses.tenantId, tenantId), eq(appliedAnamneses.id, responseId), sql`${appliedAnamneses.submittedAt} is not null`)))[0];
    if (!applied) return null;
    const id = randomUUID(); const encrypted = encryptValue(content.trim(), buildProtectedAad(tenantId, 'applied_anamnesis_notes', id, 'content'));
    const [row] = await tx.insert(appliedAnamnesisNotes).values({ id, tenantId, appliedAnamnesisId: applied.id, contentCiphertext: encrypted.ciphertext, contentNonce: encrypted.nonce, contentKeyVersion: encrypted.keyVersion }).returning();
    return { id: row.id, content: noteValue(tenantId, row.id, row), createdAt: row.createdAt };
  });
}
export async function listAnamnesisNotes(tenantId: string, responseId: string) {
  const applied = (await getDatabase().select({ id: appliedAnamneses.id }).from(appliedAnamneses).where(and(eq(appliedAnamneses.tenantId, tenantId), eq(appliedAnamneses.id, responseId), sql`${appliedAnamneses.submittedAt} is not null`)))[0];
  if (!applied) return null;
  const rows = await getDatabase().select().from(appliedAnamnesisNotes).where(and(eq(appliedAnamnesisNotes.tenantId, tenantId), eq(appliedAnamnesisNotes.appliedAnamnesisId, responseId))).orderBy(desc(appliedAnamnesisNotes.createdAt));
  return rows.map((row) => ({ id: row.id, content: noteValue(tenantId, row.id, row), createdAt: row.createdAt }));
}

const documentShape = (row: any, revision: any = null) => ({
  id: row.id, _id: row.id, followupContractId: row.followupContractId, originalHash: row.originalHash,
  originalSize: row.originalSize, currentRevisionId: row.currentRevisionId, legacyUnsupported: row.legacyUnsupported ?? false, createdAt: row.createdAt,
  head: revision ? { id: revision.id, version: revision.version, parentRevisionId: revision.parentRevisionId, contentHash: revision.contentHash, contentSize: revision.contentSize, createdAt: revision.createdAt } : null,
});
async function ownedContract(tenantId: string, followupContractId: string) {
  return (await getDatabase().select({
    id: followupContracts.id,
    contractId: followupContracts.contractId,
    contractVersion: followupContracts.contractVersion,
    renderedPdfObjectKey: followupContracts.renderedPdfObjectKey,
    renderedPdfHash: followupContracts.renderedPdfHash,
    renderedPdfSize: followupContracts.renderedPdfSize,
    renderedPdfContentType: followupContracts.renderedPdfContentType,
  }).from(followupContracts).where(and(eq(followupContracts.tenantId, tenantId), eq(followupContracts.id, followupContractId))))[0];
}
const validSha256 = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{64}$/i.test(value);
const validPdf = (contentType: string, contentHash: unknown, size: unknown) => contentType === 'application/pdf' && validSha256(contentHash) && Number.isSafeInteger(size) && (size as number) > 0;
const validIntentId = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);

/** Applied documents always materialize the immutable PDF copied onto the follow-up contract. */
export async function presignAppliedDocument(tenantId: string, followupContractId: string, contentType?: unknown, contentHash?: unknown, size?: unknown) {
  const contract = await ownedContract(tenantId, followupContractId);
  if (!contract) throw invalid('Contrato aplicado não encontrado.', 404);
  if (!validPdf(contract.renderedPdfContentType ?? '', contract.renderedPdfHash, contract.renderedPdfSize) || !contract.renderedPdfObjectKey) {
    throw invalid('O contrato aplicado não possui PDF renderizado verificado.');
  }
  // Keep this compatibility endpoint read-only. If a caller supplies metadata,
  // it must exactly match the immutable contract snapshot; it never selects an
  // upload object or creates an overwrite-capable presigned PUT.
  if (contentType !== undefined || contentHash !== undefined || size !== undefined) {
    if (contentType !== contract.renderedPdfContentType || typeof contentHash !== 'string' || contentHash.toLowerCase() !== contract.renderedPdfHash!.toLowerCase() || size !== contract.renderedPdfSize) {
      throw invalid('Os metadados do PDF não correspondem ao contrato aplicado.');
    }
  }
  return { objectKey: undefined, contentHash: contract.renderedPdfHash!.toLowerCase(), contentSize: contract.renderedPdfSize!, contentType: contract.renderedPdfContentType! };
}

type CleanupStatus = 'reserved' | 'pending' | 'processing' | 'completed' | 'failed';
const CLEANUP_LEASE_MS = 5 * 60 * 1000;
const cleanupLease = () => new Date(Date.now() + CLEANUP_LEASE_MS);
type CleanupResult = { status: CleanupStatus; error?: string };

async function claimCleanupJob(tenantId: string, jobId: string) {
  const claimToken = randomUUID();
  const now = new Date();
  const rows = await getDatabase().update(documentCleanupJobs).set({
    status: 'processing', claimToken, claimExpiresAt: cleanupLease(),
    attempts: sql`${documentCleanupJobs.attempts} + 1`, attemptedAt: now, updatedAt: now,
  }).where(and(
    eq(documentCleanupJobs.tenantId, tenantId), eq(documentCleanupJobs.id, jobId),
    sql`(${documentCleanupJobs.status} in ('pending', 'failed') or (${documentCleanupJobs.status} = 'processing' and ${documentCleanupJobs.claimExpiresAt} < now()))`,
  )).returning();
  return rows[0] ? { ...(rows[0] as any), claimToken } : null;
}

async function heartbeatCleanupJob(tenantId: string, jobId: string, claimToken: string) {
  const rows = await getDatabase().update(documentCleanupJobs).set({ claimExpiresAt: cleanupLease(), updatedAt: new Date() }).where(and(
    eq(documentCleanupJobs.tenantId, tenantId), eq(documentCleanupJobs.id, jobId), eq(documentCleanupJobs.status, 'processing'), eq(documentCleanupJobs.claimToken, claimToken), sql`${documentCleanupJobs.claimExpiresAt} >= now()`,
  )).returning({ id: documentCleanupJobs.id });
  if (!rows[0]) throw new Error('A limpeza perdeu o lease durante o processamento.');
}

async function heartbeatReservedCleanupJob(tenantId: string, jobId: string) {
  const rows = await getDatabase().update(documentCleanupJobs).set({ reservationExpiresAt: cleanupLease(), updatedAt: new Date() }).where(and(eq(documentCleanupJobs.tenantId, tenantId), eq(documentCleanupJobs.id, jobId), eq(documentCleanupJobs.status, 'reserved'), sql`${documentCleanupJobs.reservationExpiresAt} >= now()`)).returning({ id: documentCleanupJobs.id });
  if (!rows[0]) throw new Error('A reserva de materialização expirou.');
}

async function withReservedCleanupHeartbeat<T>(tenantId: string, jobId: string, operation: () => Promise<T>) {
  const timer = setInterval(() => { void heartbeatReservedCleanupJob(tenantId, jobId).catch(() => undefined); }, Math.max(1_000, Math.floor(CLEANUP_LEASE_MS / 3)));
  try { return await operation(); } finally { clearInterval(timer); }
}

async function releaseReservedCleanupJob(tenantId: string, jobId: string) {
  await getDatabase().update(documentCleanupJobs).set({ status: 'pending', reservationExpiresAt: null, updatedAt: new Date() }).where(and(eq(documentCleanupJobs.tenantId, tenantId), eq(documentCleanupJobs.id, jobId), eq(documentCleanupJobs.status, 'reserved')));
}

async function documentOwnsCleanupKeys(tenantId: string, documentId: string, objectKeys: string[]) {
  const document = (await getDatabase().select({ originalObjectKey: appliedDocuments.originalObjectKey, currentRevisionId: appliedDocuments.currentRevisionId }).from(appliedDocuments).where(and(eq(appliedDocuments.tenantId, tenantId), eq(appliedDocuments.id, documentId))))[0];
  if (!document) return false;
  const revision = document.currentRevisionId ? (await getDatabase().select({ objectKey: appliedDocumentRevisions.objectKey }).from(appliedDocumentRevisions).where(and(eq(appliedDocumentRevisions.tenantId, tenantId), eq(appliedDocumentRevisions.id, document.currentRevisionId))))[0] : undefined;
  const ownedKeys = new Set([document.originalObjectKey, revision?.objectKey].filter((key): key is string => Boolean(key)));
  return objectKeys.every((objectKey) => ownedKeys.has(objectKey));
}

/** Runs one durable cleanup job. O agendamento está em `document-cleanup.ts`. */
export async function retryDocumentCleanupJob(tenantId: string, jobId: string): Promise<CleanupResult> {
  const job = await claimCleanupJob(tenantId, jobId);
  if (!job) return { status: 'processing' };
  const objectKeys = Array.isArray(job.objectKeys) ? (job.objectKeys as unknown[]).filter((key): key is string => typeof key === 'string' && key.length > 0) : [];
  try {
    await heartbeatCleanupJob(tenantId, jobId, job.claimToken);
    const owned = job.documentId ? await documentOwnsCleanupKeys(tenantId, job.documentId, objectKeys) : false;
    if (!owned) for (const objectKey of objectKeys) { await deleteObject(objectKey); await heartbeatCleanupJob(tenantId, jobId, job.claimToken); }
    await getDatabase().update(documentCleanupJobs).set({ status: 'completed', completedAt: new Date(), lastError: null, claimToken: null, claimExpiresAt: null, updatedAt: new Date() }).where(and(eq(documentCleanupJobs.tenantId, tenantId), eq(documentCleanupJobs.id, jobId), eq(documentCleanupJobs.status, 'processing'), eq(documentCleanupJobs.claimToken, job.claimToken)));
    return { status: 'completed' };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await getDatabase().update(documentCleanupJobs).set({ status: 'failed', lastError: message, claimToken: null, claimExpiresAt: null, updatedAt: new Date() }).where(and(eq(documentCleanupJobs.tenantId, tenantId), eq(documentCleanupJobs.id, jobId), eq(documentCleanupJobs.status, 'processing'), eq(documentCleanupJobs.claimToken, job.claimToken)));
    return { status: 'failed', error: message };
  }
}

async function reconcileReservedCleanupJobs(tenantId: string) {
  const jobs = await getDatabase().select().from(documentCleanupJobs).where(and(eq(documentCleanupJobs.tenantId, tenantId), eq(documentCleanupJobs.status, 'reserved'), sql`${documentCleanupJobs.reservationExpiresAt} is not null and ${documentCleanupJobs.reservationExpiresAt} < now()`));
  return inBatches(jobs, async (job) => { await releaseReservedCleanupJob(tenantId, job.id); return retryDocumentCleanupJob(tenantId, job.id); });
}

/** A fila pode ter acumulado: poucos por vez, para não tomar o pool de conexões da API. */
async function inBatches<T, R>(items: T[], task: (item: T) => Promise<R>) {
  const results: R[] = [];
  for (let start = 0; start < items.length; start += 10) results.push(...await Promise.all(items.slice(start, start + 10).map(task)));
  return results;
}

export async function retryDocumentCleanupJobs(tenantId: string) {
  const jobs = await getDatabase().select({ id: documentCleanupJobs.id }).from(documentCleanupJobs).where(and(eq(documentCleanupJobs.tenantId, tenantId), sql`(${documentCleanupJobs.status} in ('pending', 'failed') or (${documentCleanupJobs.status} = 'processing' and ${documentCleanupJobs.claimExpiresAt} < now()))`));
  const results = await inBatches(jobs, (job) => retryDocumentCleanupJob(tenantId, job.id));
  return results.concat(await reconcileReservedCleanupJobs(tenantId));
}

export async function materializeAppliedDocument(tenantId: string, followupContractId: string, _input: unknown = {}) {
  const result = await materializeAppliedDocumentResult(tenantId, followupContractId, _input);
  return result.document;
}

export async function materializeAppliedDocumentResult(tenantId: string, followupContractId: string, _input: unknown = {}) {
  const contract = await ownedContract(tenantId, followupContractId);
  if (!contract) throw invalid('Contrato aplicado não encontrado.', 404);
  if (!contract.renderedPdfObjectKey || !validPdf(contract.renderedPdfContentType ?? '', contract.renderedPdfHash, contract.renderedPdfSize)) {
    throw invalid('O contrato aplicado não possui PDF renderizado verificado.');
  }
  const db = getDatabase();
  // Lock only long enough to validate the immutable source and reserve the
  // destination cleanup job. Storage I/O happens after this transaction commits.
  const preparation = await db.transaction(async (tx) => {
    await requireActiveContractOwner(tx, tenantId, followupContractId);
    await tx.execute(sql`select id from followup_contracts where tenant_id = ${tenantId} and id = ${followupContractId} for update`);
    const lockedContract = (await tx.select().from(followupContracts).where(and(eq(followupContracts.tenantId, tenantId), eq(followupContracts.id, followupContractId))))[0];
    if (!lockedContract?.renderedPdfObjectKey || !validPdf(lockedContract.renderedPdfContentType ?? '', lockedContract.renderedPdfHash, lockedContract.renderedPdfSize)) throw invalid('O contrato aplicado não possui PDF renderizado verificado.');
    const existing = (await tx.select().from(appliedDocuments).where(and(eq(appliedDocuments.tenantId, tenantId), eq(appliedDocuments.followupContractId, followupContractId))))[0];
    if (existing) {
      if (existing.legacyUnsupported) throw invalid('O documento legado não pode ser materializado; migre-o com uma operação verificada.');
      return { existingId: existing.id };
    }
    const [owner] = await tx.select({ patientId: followups.patientId }).from(followups).where(and(eq(followups.tenantId, tenantId), eq(followups.id, lockedContract.followupId)));
    if (!owner) throw invalid('Contrato aplicado não encontrado.', 404);
    const destinationKey = newObjectKey({ tenantId, patientId: owner.patientId, kind: 'contratos' });
    const jobResult = await tx.insert(documentCleanupJobs).values({ tenantId, objectKeys: [destinationKey], status: 'reserved', reservationExpiresAt: cleanupLease() }).returning() as any;
    const job = jobResult[0];
    return { lockedContract, destinationKey, jobId: job.id };
  });
  if ('existingId' in preparation) return { document: await getAppliedDocument(tenantId, preparation.existingId), existing: true as const };

  const { lockedContract, destinationKey, jobId } = preparation;
  try {
    await heartbeatReservedCleanupJob(tenantId, jobId);
    await withReservedCleanupHeartbeat(tenantId, jobId, async () => {
      const verified = await verifyPdfObject(lockedContract.renderedPdfObjectKey!, lockedContract.renderedPdfHash!, lockedContract.renderedPdfSize!);
      if (!verified) throw invalid('O PDF renderizado verificado não está disponível ou não corresponde aos metadados.');
      await heartbeatReservedCleanupJob(tenantId, jobId);
      await copyVerifiedPdfObject(lockedContract.renderedPdfObjectKey!, destinationKey, lockedContract.renderedPdfHash!, lockedContract.renderedPdfSize!);
      await heartbeatReservedCleanupJob(tenantId, jobId);
    });
  } catch (error) {
    await releaseReservedCleanupJob(tenantId, jobId);
    const cleanup = await retryDocumentCleanupJob(tenantId, jobId);
    if (cleanup.status === 'failed') throw invalid(`Não foi possível materializar o documento e a limpeza ficou pendente: ${cleanup.error}` , 503);
    throw error;
  }

  let document;
  try {
    document = await db.transaction(async (tx) => {
      // A cópia corre fora de transação: o paciente pode ter sido arquivado nesse meio tempo. Ao recusar, o `catch`
      // abaixo solta a reserva e a fila apaga a cópia.
      await requireActiveContractOwner(tx, tenantId, followupContractId);
      const id = randomUUID(), revisionId = randomUUID();
      await tx.execute(sql`select set_config('app.constructing_applied_document', 'on', true)`);
      const rowResult = await tx.insert(appliedDocuments).values({ id, tenantId, followupContractId, originalObjectKey: destinationKey, originalHash: lockedContract.renderedPdfHash, originalSize: lockedContract.renderedPdfSize }).returning() as any;
      const row = rowResult[0];
      const revisionResult = await tx.insert(appliedDocumentRevisions).values({ id: revisionId, tenantId, documentId: id, version: 1, parentRevisionId: null, objectKey: destinationKey, contentHash: lockedContract.renderedPdfHash, contentSize: lockedContract.renderedPdfSize }).returning() as any;
      const revision = revisionResult[0];
      const updatedResult = await tx.update(appliedDocuments).set({ currentRevisionId: revision.id }).where(and(eq(appliedDocuments.tenantId, tenantId), eq(appliedDocuments.id, id), isNull(appliedDocuments.currentRevisionId))).returning();
      const updated = updatedResult[0];
      // Keep the outbox row through this transaction. If the process dies after
      // this commit, the retry can see that the copied key is now owned and
      // reconcile the job without deleting the document's object.
      const [held] = await tx.update(documentCleanupJobs).set({ documentId: id, status: 'pending', reservationExpiresAt: null, updatedAt: new Date() }).where(and(eq(documentCleanupJobs.tenantId, tenantId), eq(documentCleanupJobs.id, jobId), eq(documentCleanupJobs.status, 'reserved'))).returning({ id: documentCleanupJobs.id });
      // Sem a reserva, a fila já pode ter apagado (ou estar apagando) a cópia: nada pode apontar para ela.
      if (!held) throw invalid('A reserva de materialização expirou.');
      await tx.execute(sql`select set_config('app.constructing_applied_document', 'off', true)`);
      return documentShape(updated ?? row, revision);
    });
  } catch (error) {
    await releaseReservedCleanupJob(tenantId, jobId);
    const cleanup = await retryDocumentCleanupJob(tenantId, jobId);
    if (cleanup.status === 'failed') throw invalid(`A materialização falhou e a limpeza ficou pendente: ${cleanup.error}`, 503);
    throw error;
  }

  // The materialization transaction has committed, so reconciliation can now
  // safely complete the job without treating the copied object as orphaned.
  const cleanup = await retryDocumentCleanupJob(tenantId, jobId);
  if (cleanup.status === 'failed') throw invalid(`O documento foi materializado, mas a limpeza ficou pendente: ${cleanup.error}`, 503);
  return { document, existing: false as const };
}
export async function listAppliedDocuments(tenantId: string, followupContractId: string) {
  if (!await ownedContract(tenantId, followupContractId)) return null;
  const rows = await getDatabase().select().from(appliedDocuments).where(and(eq(appliedDocuments.tenantId, tenantId), eq(appliedDocuments.followupContractId, followupContractId))).orderBy(desc(appliedDocuments.createdAt));
  return Promise.all(rows.map(async (row) => { const revision = row.currentRevisionId ? (await getDatabase().select().from(appliedDocumentRevisions).where(and(eq(appliedDocumentRevisions.tenantId, tenantId), eq(appliedDocumentRevisions.id, row.currentRevisionId))))[0] : null; return documentShape(row, revision); }));
}
export async function getAppliedDocument(tenantId: string, documentId: string) {
  const row = (await getDatabase().select().from(appliedDocuments).where(and(eq(appliedDocuments.tenantId, tenantId), eq(appliedDocuments.id, documentId))))[0];
  if (!row) return null;
  if (!row.currentRevisionId) return row.legacyUnsupported ? documentShape(row) : null;
  const revision = (await getDatabase().select().from(appliedDocumentRevisions).where(and(eq(appliedDocumentRevisions.tenantId, tenantId), eq(appliedDocumentRevisions.id, row.currentRevisionId))))[0];
  return revision ? { ...documentShape(row, revision), originalUrl: await downloadUrl(row.originalObjectKey), url: await downloadUrl(revision.objectKey) } : null;
}
export async function deleteAppliedDocument(tenantId: string, documentId: string) {
  const db = getDatabase();
  const prepared = await db.transaction(async (tx) => {
    // Lock and snapshot the aggregate before touching storage. The cleanup job
    // is written in this same transaction, so a post-commit process crash is
    // recoverable without retaining the aggregate rows.
    const [owner] = await tx.select({ followupContractId: appliedDocuments.followupContractId }).from(appliedDocuments)
      .where(and(eq(appliedDocuments.tenantId, tenantId), eq(appliedDocuments.id, documentId)));
    if (owner) await requireActiveContractOwner(tx, tenantId, owner.followupContractId);
    await tx.execute(sql`select id from applied_documents where tenant_id = ${tenantId} and id = ${documentId} for update`);
    const row = (await tx.select().from(appliedDocuments).where(and(eq(appliedDocuments.tenantId, tenantId), eq(appliedDocuments.id, documentId))))[0];
    if (!row) return null;
    // Only document-owned materialized keys are eligible. In particular, never
    // include followup_contracts.rendered_pdf_object_key (the catalog source).
    const revisions = await tx.select({ objectKey: appliedDocumentRevisions.objectKey }).from(appliedDocumentRevisions).where(and(eq(appliedDocumentRevisions.tenantId, tenantId), eq(appliedDocumentRevisions.documentId, documentId)));
    const objectKeys = [...new Set([row.originalObjectKey, ...revisions.map((revision) => revision.objectKey)].filter((key): key is string => Boolean(key)))];
    const jobResult = await tx.insert(documentCleanupJobs).values({ tenantId, documentId, objectKeys, status: 'pending' }).returning() as any;
    const job = jobResult[0];
    await tx.execute(sql`select set_config('app.purging_applied_document', 'on', true)`);
    // The composite FK intentionally prevents clearing HEAD during ordinary
    // operation; this controlled aggregate purge is the one exception.
    await tx.update(appliedDocuments).set({ currentRevisionId: null }).where(and(eq(appliedDocuments.tenantId, tenantId), eq(appliedDocuments.id, documentId)));
    await tx.delete(appliedDocumentRevisions).where(and(eq(appliedDocumentRevisions.tenantId, tenantId), eq(appliedDocumentRevisions.documentId, documentId)));
    await tx.delete(appliedDocuments).where(and(eq(appliedDocuments.tenantId, tenantId), eq(appliedDocuments.id, documentId)));
    return { objectKeys, jobId: job.id };
  });
  if (!prepared) return null;

  const cleanup = await retryDocumentCleanupJob(tenantId, prepared.jobId);
  // The aggregate is already durably deleted. Return the durable failure to the
  // caller rather than pretending that object cleanup succeeded.
  return { deleted: true, objectKeys: prepared.objectKeys, cleanup };
}
