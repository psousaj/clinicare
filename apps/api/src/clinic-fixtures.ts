/**
 * Uma clínica com um registro em cada seção, usada pela exportação do paciente e pelos testes do encerramento. Só para
 * teste: parte dos objetos vai na pasta do dono, como na 2.1, e parte só com o uuid, como os da 2.0.
 */
import { expect } from 'bun:test';
import { LEGAL_VERSION } from '@clinicare/config/legal';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq, sql } from 'drizzle-orm';
import {
  anamneses, appliedAnamneses, appliedAnamnesisNotes, appliedDocumentRevisions, appliedDocuments, appointmentConfirmations, appointmentItems, clinicWhatsapp, whatsappContractDeliveries, whatsappDeliveries,
  appointments, attendancePhotos, attendances, buildPatientAad, buildProtectedAad, clinicalNotes, contracts, contractVersions, crmOpportunities,
  crmOpportunityEvents, encryptValue, followupContracts, followupInstallments, followupItems, followups, getDatabase, patientAttachments,
  patientPendingOperations, patientProblems, patients, paymentRelations, payments, procedures, publicConsents, recoveryActions, searchHmac,
  signatureEvents, signatureEvidence, signatureExternalAttempts, signatureExternalReceipts, signatureOperations, signatureParticipants,
  signaturePreviewCandidates, signatureProcesses, signatureRevisions, signatureTokens, anamnesisProcedures, anamnesisVersions, applicationProducts,
  attendanceApplications, clinicAuditLog, clinicEntitlements, clinicExpenses, clinicInvitations, clinicMessageTemplates, clinicPixSettings,
  clinicSitePhotos, clinicSites, clinicSiteServices, clinicSiteSlugs, clinicStorageUsage, clinicSubscriptions, comboAnamneses, comboItems, combos,
  contractVersionPdfUploadIntents, documentCleanupJobs, eventAnamneses, eventContracts, eventItems, events, followupSnapshots, pdfUploadIntents,
  planVersionAnamneses, planVersionContracts, planVersionItems, planVersions, plans, platformAdminAuditLog, procedureVersions, professionalCommissions,
  professionals, quotes, saasFeatures, saasPlanRequests, saasSubscriptionEvents, scheduleBlocks, signatureStorageCleanupJobs, tenants,
  authUsers, platformAdmins, userTenantMemberships,
} from '@clinicare/db';
import { provisionClinic } from './admin-commands';
import { app } from './app';
import type { ClinicSession } from './auth-routes';
import { CLOSURE_GRACE_DAYS, closeClinic, recordDelivery } from './clinic-closure';
import { CLINIC_TABLES, objectKeysOf, readClinicSchema } from './clinic-data-map';
import { exportClinic } from './clinic-export';
import { encryptMaterializationContext } from './contract-materialization';
import { jpeg, png, webp } from './image-fixtures';
import { cleanupIntegrationClinics, confirmIntegrationUser } from './integration-support';
import { permissionsFor } from './permissions';
import * as storageModule from './storage';

export const ATTACK = `<script>alert("x")</script> & 'aspas'`;
export const sha = (value: Uint8Array | string) => createHash('sha256').update(value).digest('hex');
export const pdf = (label: string) => new TextEncoder().encode(`%PDF-1.4\n% ${label}\n`);
export const protect = <Column extends string>(tenantId: string, table: string, id: string, column: Column, value: string, recordId = id) => {
  const encrypted = encryptValue(value, buildProtectedAad(tenantId, table, recordId, column));
  return { [`${column}Ciphertext`]: encrypted.ciphertext, [`${column}Nonce`]: encrypted.nonce, [`${column}KeyVersion`]: encrypted.keyVersion } as
    Record<`${Column}Ciphertext` | `${Column}Nonce`, string> & Record<`${Column}KeyVersion`, number>;
};

/** Grava no storage real e devolve a chave: na pasta do dono, ou, sem ele, só o uuid, como na 2.0. */
export async function store(bytes: Uint8Array, contentType = 'application/octet-stream', owner?: storageModule.ObjectOwner) {
  const key = owner ? storageModule.newObjectKey(owner) : randomUUID();
  await storageModule.uploadObjectBytes(key, bytes, contentType);
  return key;
}

export async function newClinic(label: string) {
  const suffix = randomUUID();
  const email = `integration-export-${label}-${suffix}@example.test`;
  const { tenant, administrator } = await provisionClinic({
    tenantId: randomUUID(), clinicName: `Clínica ${label} ${suffix.slice(0, 8)}`, administratorName: `Admin ${label}`, email, password: 'integration-password-123',
  });
  const actor: ClinicSession = {
    userId: administrator.id, tenantId: tenant.id, role: 'admin', permissions: permissionsFor('admin'),
    user: { id: administrator.id, name: administrator.name, email },
    session: { id: 'session', token: 'session', expiresAt: new Date(Date.now() + 3_600_000) },
  };
  return { tenantId: tenant.id, name: tenant.name, email, actor };
}

/** Cabeçalhos com a sessão do administrador que criou a clínica. */
export async function signedIn(email: string) {
  await confirmIntegrationUser(email);
  const response = await app.request('/api/auth/sign-in/email', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': `192.0.2.${Math.floor(Math.random() * 254) + 1}` },
    body: JSON.stringify({ email, password: 'integration-password-123' }),
  });
  expect(response.status).toBe(200);
  return { cookie: response.headers.get('set-cookie')!.split(';', 1)[0]! };
}

export async function newPatient(tenantId: string, fullName: string, data: { email?: string; phone?: string; cpf?: string; notes?: string } = {}) {
  const id = randomUUID();
  const columns: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(data)) {
    const encrypted = encryptValue(value, buildPatientAad(tenantId, id, field));
    columns[`${field}Ciphertext`] = encrypted.ciphertext;
    columns[`${field}Nonce`] = encrypted.nonce;
    columns[`${field}KeyVersion`] = encrypted.keyVersion;
    if (field !== 'notes') columns[`${field}SearchHash`] = searchHmac(tenantId, field, value);
  }
  await getDatabase().insert(patients).values({ id, tenantId, fullName, birthDate: '1990-04-05', ...columns });
  return id;
}

export const SCHEMA = {
  type: 'object',
  'x-propertyOrder': ['alergia', 'qual', 'turnos', 'aviso', 'detalhe'],
  properties: {
    turnos: { title: 'Turnos preferidos', type: 'array', items: { enum: ['manhã', 'tarde'] } },
    alergia: { title: 'Tem alergia?', type: 'boolean' },
    qual: { title: `Qual alergia? ${ATTACK}`, type: 'string' },
    aviso: { title: 'Consentimento', description: 'Li e concordo com o procedimento.', type: 'string', 'x-kind': 'notice' },
    detalhe: { title: 'Pergunta que não apareceu', type: 'string', 'x-visibleWhen': { field: 'alergia', equals: false } },
  },
};

/** Um registro em cada seção, com um exemplo cancelado ou excluído de cada coisa. */
export async function seedFull(tenantId: string, patientId: string, professionalId: string, tag: string) {
  const db = getDatabase();
  const at = (value: string) => new Date(value);
  const ids = {
    procedure: randomUUID(), followup: randomUUID(), cancelledFollowup: randomUUID(), item: randomUUID(), appointment: randomUUID(), cancelledAppointment: randomUUID(),
    attendance: randomUUID(), cancelledAttendance: randomUUID(), anamnesis: randomUUID(), submitted: randomUUID(), draft: randomUUID(), payment: randomUUID(), deletedPayment: randomUUID(),
    contract: randomUUID(), applied: randomUUID(), cancelledContract: randomUUID(), document: randomUUID(), revision: randomUUID(), signedRevision: randomUUID(),
    process: randomUUID(), participant: randomUUID(), representative: randomUUID(), operation: randomUUID(), attempt: randomUUID(), rejectedAttempt: randomUUID(),
  };
  await db.insert(procedures).values({ id: ids.procedure, tenantId, name: `Limpeza de Pele ${tag}`, durationMinutes: 60, priceCents: 15000, sessionSchema: SCHEMA });
  await db.insert(followups).values([
    { id: ids.followup, tenantId, patientId, offerType: 'procedure', offerId: ids.procedure, offerNameSnapshot: `Oferta ${tag}`, priceCents: 30000, createdAt: at('2026-03-01T12:00:00Z') },
    { id: ids.cancelledFollowup, tenantId, patientId, offerType: 'procedure', offerId: randomUUID(), offerNameSnapshot: `Oferta desistida ${tag}`, priceCents: 100, status: 'cancelled', cancelledAt: at('2026-03-03T12:00:00Z'), cancellationReason: `Desistência ${tag}`, createdAt: at('2026-03-02T12:00:00Z') },
  ]);
  await db.insert(followupItems).values({ id: ids.item, tenantId, followupId: ids.followup, procedureId: ids.procedure, procedureName: `Limpeza de Pele ${tag}`, sessionsTotal: 2, sessionsPerformed: 1, durationMinutes: 60, priceCents: 15000, sessionSchema: SCHEMA });
  await db.insert(patientPendingOperations).values({ tenantId, patientId, kind: `pendencia-${tag}`, resolvedAt: at('2026-03-09T12:00:00Z') });
  await db.insert(appointments).values([
    { id: ids.appointment, tenantId, patientId, professionalUserId: professionalId, startsAt: at('2026-03-10T17:00:00Z'), endsAt: at('2026-03-10T18:00:00Z'), status: 'confirmed', fitIn: true, ...protect(tenantId, 'appointments', ids.appointment, 'notes', `Nota do agendamento ${tag} ${ATTACK}`) },
    { id: ids.cancelledAppointment, tenantId, patientId, startsAt: at('2026-03-20T17:00:00Z'), endsAt: at('2026-03-20T18:00:00Z'), status: 'cancelled', deletedAt: at('2026-03-19T12:00:00Z') },
  ]);
  await db.insert(appointmentItems).values({ tenantId, appointmentId: ids.appointment, followupId: ids.followup, followupItemId: ids.item, procedureId: ids.procedure, procedureName: `Limpeza de Pele ${tag}`, minutesEach: 60, confirmationStatus: 'confirmed' });
  const confirmation = { tenantId, appointmentId: ids.appointment, expiresAt: at('2026-03-10T17:00:00Z') };
  await db.insert(appointmentConfirmations).values([
    { ...confirmation, tokenHash: sha(`confirmation-old-${tag}-${patientId}`), createdAt: at('2026-03-08T12:00:00Z'), updatedAt: at('2026-03-09T11:00:00Z'), revokedAt: at('2026-03-09T11:00:00Z') },
    { ...confirmation, tokenHash: sha(`confirmation-${tag}-${patientId}`), createdAt: at('2026-03-09T12:00:00Z'), updatedAt: at('2026-03-09T13:00:00Z'), confirmedAt: at('2026-03-09T15:00:00Z') },
  ]);
  await db.insert(whatsappDeliveries).values({ tenantId, appointmentId: ids.appointment, startsAt: confirmation.expiresAt, status: 'sent', createdAt: at('2026-03-09T12:00:00Z') });
  await db.insert(attendances).values([
    { id: ids.attendance, tenantId, patientId, followupId: ids.followup, followupItemId: ids.item, appointmentId: ids.appointment, performedByUserId: professionalId, procedureId: ids.procedure, procedureName: `Limpeza de Pele ${tag}`, performedAt: at('2026-03-10T17:05:00Z'), durationMinutes: 55, schemaSnapshot: SCHEMA, ...protect(tenantId, 'attendances', ids.attendance, 'data', JSON.stringify({ alergia: true, qual: `Látex ${tag}`, turnos: ['manhã', 'tarde'] })), ...protect(tenantId, 'attendances', ids.attendance, 'notes', `Evolução ${tag}`) },
    { id: ids.cancelledAttendance, tenantId, patientId, procedureId: ids.procedure, procedureName: `Limpeza de Pele ${tag}`, performedAt: at('2026-03-11T17:00:00Z'), schemaSnapshot: {}, status: 'cancelled', cancellationReason: `Lançado por engano ${tag}` },
  ]);
  const photos = {
    before: png(), after: jpeg(), during: webp(), large: png(16, 16, 2_100_000),
  };
  const own = <Kind extends storageModule.PatientFileKind>(kind: Kind) => ({ tenantId, patientId, kind });
  const photo = own('fotos-de-atendimento');
  const photoKeys = { before: await store(photos.before, undefined, photo), after: await store(photos.after), during: await store(photos.during, undefined, photo), large: await store(photos.large), deleted: await store(png(8, 8)) };
  const photoId = randomUUID();
  await db.insert(attendancePhotos).values([
    { id: photoId, tenantId, attendanceId: ids.attendance, objectKey: photoKeys.before, phase: 'before', createdAt: at('2026-03-10T17:10:00Z'), ...protect(tenantId, 'attendance_photos', photoId, 'notes', `Foto de entrada ${tag}`) },
    { tenantId, attendanceId: ids.attendance, objectKey: photoKeys.large, phase: 'before', createdAt: at('2026-03-10T17:11:00Z') },
    { tenantId, attendanceId: ids.attendance, objectKey: photoKeys.during, phase: 'during', createdAt: at('2026-03-10T17:30:00Z') },
    { tenantId, attendanceId: ids.attendance, objectKey: photoKeys.after, phase: 'after', createdAt: at('2026-03-10T18:00:00Z') },
    { tenantId, attendanceId: ids.attendance, objectKey: photoKeys.deleted, phase: 'after', createdAt: at('2026-03-10T18:01:00Z'), deletedAt: at('2026-03-10T19:00:00Z') },
  ]);
  await db.insert(anamneses).values({ id: ids.anamnesis, tenantId, title: `Ficha ${tag}` });
  const applied = { tenantId, patientId, followupId: ids.followup, anamnesisId: ids.anamnesis, version: 1, titleSnapshot: `Ficha ${tag}`, schemaSnapshot: SCHEMA, requestTokenHash: null as string | null };
  await db.insert(appliedAnamneses).values([
    { ...applied, id: ids.submitted, requestTokenHash: sha(`anamnesis-${tag}-${patientId}`), submittedAt: at('2026-03-05T12:00:00Z'), validUntil: at('2027-03-05T12:00:00Z'), ...protect(tenantId, 'applied_anamneses', ids.submitted, 'answers', JSON.stringify({ alergia: true, qual: `Pólen ${tag}`, extra: 'campo antigo' })) },
    { ...applied, id: ids.draft, ...protect(tenantId, 'applied_anamneses', ids.draft, 'draft', JSON.stringify({ alergia: false, detalhe: `Rascunho ${tag}` })) },
  ]);
  const noteId = randomUUID();
  await db.insert(appliedAnamnesisNotes).values({ id: noteId, tenantId, appliedAnamnesisId: ids.submitted, ...protect(tenantId, 'applied_anamnesis_notes', noteId, 'content', `Observação da clínica ${tag}`) });
  await db.insert(payments).values([
    { id: ids.payment, tenantId, followupId: ids.followup, amountCents: 15000, method: 'pix', appointmentId: ids.appointment, receivedAt: at('2026-03-10T18:00:00Z'), idempotencyKey: `idempotency-${tag}-${randomUUID()}`, ...protect(tenantId, 'payments', ids.payment, 'notes', `Comprovante ${tag}`) },
    { id: ids.deletedPayment, tenantId, followupId: ids.followup, amountCents: 500, method: 'cash', receivedAt: at('2026-03-11T18:00:00Z'), deletedAt: at('2026-03-12T18:00:00Z'), deletionReason: `Lançado em dobro ${tag}` },
  ]);
  // Vencimentos com o valor do acompanhamento: a primeira parcela já está quitada pelo que foi pago.
  await db.insert(followupInstallments).values([
    { tenantId, followupId: ids.followup, position: 1, dueOn: '2026-03-15', amountCents: 10_000, createdByUserId: professionalId },
    { tenantId, followupId: ids.followup, position: 2, dueOn: '2026-04-15', amountCents: 20_000, createdByUserId: professionalId },
  ]);
  await db.insert(paymentRelations).values({ tenantId, paymentId: ids.deletedPayment, relatedPaymentId: ids.payment, relationType: 'refund' });

  const original = pdf(`original ${tag}`), signed = pdf(`assinado ${tag}`);
  const originalKey = await store(original, 'application/pdf', own('contratos')), signedKey = await store(signed, 'application/pdf', own('contratos-assinados'));
  await db.insert(contracts).values({ id: ids.contract, tenantId, title: `Termo de Consentimento ${tag}`, kind: 'standard' });
  await db.insert(contractVersions).values({ tenantId, contractId: ids.contract, version: 1, content: 'Modelo' });
  const context = encryptMaterializationContext(tenantId, ids.applied, {
    patient: { name: `Nome no contrato ${tag}`, cpf: '52998224725', birthDate: '05/04/1990' },
    professional: { name: 'Profissional', registration: `CREFITO-REGISTRO-${tag}` },
    application: { date: '10/03/2026' },
  } as never);
  await db.insert(followupContracts).values([
    { id: ids.applied, tenantId, followupId: ids.followup, contractId: ids.contract, contractVersion: 1, titleSnapshot: `Termo de Consentimento ${tag}`, status: 'signed', createdAt: at('2026-03-02T12:00:00Z'), materializationContextCiphertext: context.ciphertext, materializationContextNonce: context.nonce, materializationContextKeyVersion: context.keyVersion, materializationContextDigest: context.digest, ...protect(tenantId, 'followup_contracts', ids.applied, 'content', `Texto do contrato ${tag}`), renderedPdfObjectKey: originalKey, renderedPdfHash: sha(original), renderedPdfSize: original.byteLength, renderedPdfContentType: 'application/pdf' },
    { id: ids.cancelledContract, tenantId, followupId: ids.cancelledFollowup, contractId: ids.contract, contractVersion: 1, titleSnapshot: `Termo de Consentimento ${tag}`, status: 'cancelled', createdAt: at('2026-03-02T13:00:00Z'), generationError: `erro interno ${originalKey}` },
  ]);
  await db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.constructing_applied_document', 'on', true)`);
    await tx.insert(appliedDocuments).values({ id: ids.document, tenantId, followupContractId: ids.applied, originalObjectKey: originalKey, originalHash: sha(original), originalSize: original.byteLength });
    await tx.insert(appliedDocumentRevisions).values({ id: ids.revision, tenantId, documentId: ids.document, version: 1, objectKey: originalKey, contentHash: sha(original), contentSize: original.byteLength });
    await tx.update(appliedDocuments).set({ currentRevisionId: ids.revision }).where(eq(appliedDocuments.id, ids.document));
  });
  await db.insert(appliedDocumentRevisions).values({ id: ids.signedRevision, tenantId, documentId: ids.document, version: 2, parentRevisionId: ids.revision, objectKey: signedKey, contentHash: sha(signed), contentSize: signed.byteLength, origin: 'local_handwritten' });
  await db.update(appliedDocuments).set({ currentRevisionId: ids.signedRevision }).where(eq(appliedDocuments.id, ids.document));

  await db.insert(signatureProcesses).values({ id: ids.process, tenantId, followupContractId: ids.applied });
  await db.insert(whatsappContractDeliveries).values({ tenantId, followupContractId: ids.applied, status: 'sent', sentAt: at('2026-03-03T12:00:00Z'), createdAt: at('2026-03-03T12:00:00Z') });
  await db.insert(signatureParticipants).values([
    { id: ids.participant, tenantId, processId: ids.process, role: 'patient', status: 'signed', signedAt: at('2026-03-02T14:00:00Z'), identitySnapshot: { role: 'patient', patientId, fullName: `Assinante ${tag}`, phoneLast4Hash: sha(`9999-${tag}`) } },
    { id: ids.representative, tenantId, processId: ids.process, role: 'professional', status: 'signed', signedAt: at('2026-03-02T15:00:00Z'), identitySnapshot: { role: 'professional', name: 'Representante Sigiloso', email: `representante-${tag}@example.test` } },
  ]);
  await db.insert(signatureTokens).values([
    { tenantId, participantId: ids.participant, tokenHash: sha(`token-${tag}-${patientId}`), expiresAt: at('2026-03-09T14:00:00Z'), phoneVerifiedAt: at('2026-03-02T13:30:00Z') },
    { tenantId, participantId: ids.representative, tokenHash: sha(`token-representative-${tag}-${patientId}`), expiresAt: at('2031-01-01T00:00:00Z') },
  ]);
  const fingerprint = (who: string) => ({ version: 'fingerprintjs-oss-5', visitorId: `visitor-${who}-${tag}-${patientId}`, attributes: { platform: `Plataforma-${who}`, timezone: 'America/Sao_Paulo', languages: [['pt-BR']], screenResolution: [1080, 2400], canvas: { geometry: `canvas-${who}-${tag}-${patientId}` } } });
  const candidateKey = await store(signed, 'application/pdf', own('contratos-assinados'));
  const imageKey = await store(png(), 'image/png', own('assinaturas'));
  const operation = { tenantId, documentId: ids.document, baseRevisionId: ids.revision, candidateObjectKey: candidateKey, candidateHash: sha(signed), candidateSize: signed.byteLength, signatureImageHash: sha(`imagem-${tag}-${patientId}`), acceptanceText: `Li e aceito ${tag}`, placement: { pageIndex: 0, x: 0.1, y: 0.2, width: 0.3, height: 0.1 } };
  await db.insert(signatureOperations).values([
    { ...operation, id: ids.operation, participantId: ids.participant, signatureImageObjectKey: imageKey, idempotencyKey: `operation-${tag}-${patientId}`, requestHash: sha(`request-${tag}-${patientId}`), fingerprint: fingerprint('paciente'), fingerprintDigest: sha(`digest-${tag}-${patientId}`), observedIp: '203.0.113.7', status: 'confirmed', confirmedAt: at('2026-03-02T14:00:00Z') },
    { ...operation, participantId: ids.representative, signatureImageObjectKey: await store(png(4, 4), 'image/png'), idempotencyKey: `operation-representative-${tag}-${patientId}`, requestHash: sha(`request-representative-${tag}`), acceptanceText: 'ACEITE DO REPRESENTANTE', fingerprint: fingerprint('representante'), observedIp: '198.51.100.99' },
  ]);
  const evidence = protect(tenantId, 'signature_revisions', ids.participant, 'evidence', JSON.stringify({ acceptanceText: `Aceite registrado ${tag}`, candidateHash: sha(signed) }));
  await db.insert(signatureRevisions).values({ tenantId, participantId: ids.participant, revision: 1, method: 'local_handwritten', operationId: ids.operation, documentRevisionId: ids.signedRevision, signatureImageHash: sha(`imagem-${tag}-${patientId}`), ...evidence });
  await db.insert(signatureEvidence).values([
    { tenantId, participantId: ids.participant, documentId: ids.document, eventType: 'local_confirmation', attributes: fingerprint('paciente').attributes, digest: sha(`evidence-${tag}-${patientId}`), observedIp: '203.0.113.7' },
    { tenantId, participantId: ids.representative, documentId: ids.document, eventType: 'professional_confirmation', attributes: fingerprint('representante').attributes, observedIp: '198.51.100.99' },
  ]);
  const attempt = { tenantId, participantId: ids.participant, documentId: ids.document, baseRevisionId: ids.revision, exportObjectKey: originalKey, exportHash: sha(original), exportSize: original.byteLength, exportExpiresAt: at('2026-03-09T14:00:00Z'), exportFingerprint: fingerprint('paciente') };
  await db.insert(signatureExternalAttempts).values([
    { ...attempt, id: ids.attempt, idempotencyKey: `attempt-${tag}-${patientId}`, lifecycleStatus: 'completed' },
    { ...attempt, id: ids.rejectedAttempt, idempotencyKey: `attempt-rejected-${tag}-${patientId}`, lifecycleStatus: 'return_received' },
  ]);
  const receipt = { tenantId, objectKey: await store(signed, 'application/pdf', own('contratos-assinados')), contentHash: sha(signed), contentSize: signed.byteLength };
  await db.insert(signatureExternalReceipts).values([
    { ...receipt, attemptId: ids.attempt, validationStatus: 'validated', signerIdentity: { commonName: `TITULAR ${tag}` }, certificateFingerprint: sha(`certificate-${tag}-${patientId}`) },
    { ...receipt, attemptId: ids.rejectedAttempt, validationStatus: 'invalid', signerIdentity: { commonName: 'OUTRA PESSOA QUALQUER' }, validationReport: { reason: 'signer_mismatch OUTRA PESSOA QUALQUER' } },
  ]);
  await db.insert(signaturePreviewCandidates).values({ tenantId, participantId: ids.participant, documentId: ids.document, baseRevisionId: ids.revision, objectKey: candidateKey, contentHash: sha(signed), contentSize: signed.byteLength, signatureImageHash: sha(`imagem-${tag}-${patientId}`), placement: operation.placement, idempotencyKey: `preview-${tag}-${patientId}`, fingerprint: fingerprint('paciente'), expiresAt: at('2026-03-02T14:15:00Z') });
  await db.insert(signatureEvents).values([
    { tenantId, participantId: ids.participant, type: 'signed', metadata: { actor: { name: 'Representante Sigiloso' } } },
    { tenantId, participantId: ids.representative, type: 'rejected' },
  ]);
  // Oportunidades: uma perdida, uma excluída e uma com o mesmo telefone mas sem vínculo, que não é do paciente.
  const lost = randomUUID(), removed = randomUUID(), unlinked = randomUUID();
  const lostNote = protect(tenantId, 'crm_opportunities', lost, 'lost_note', `Achou caro ${tag}`);
  const opportunity = { tenantId, patientId, origin: 'instagram', createdByUserId: professionalId };
  await db.insert(crmOpportunities).values([
    { ...opportunity, id: lost, name: `Lead ${tag}`, stage: 'lost', position: 0, lostReason: 'price', procedureId: ids.procedure, valueCents: 45000, lostNoteCiphertext: lostNote.lost_noteCiphertext, lostNoteNonce: lostNote.lost_noteNonce, lostNoteKeyVersion: lostNote.lost_noteKeyVersion, createdAt: at('2026-02-01T12:00:00Z'), lastMovedAt: at('2026-02-03T12:00:00Z'), ...protect(tenantId, 'crm_opportunities', lost, 'phone', '5585977776666'), ...protect(tenantId, 'crm_opportunities', lost, 'interest', `Interesse ${tag}`), ...protect(tenantId, 'crm_opportunities', lost, 'notes', `Conversa ${tag}`) },
    { ...opportunity, id: removed, name: `Lead excluído ${tag}`, position: 0, createdAt: at('2026-02-02T12:00:00Z'), lastMovedAt: at('2026-02-02T12:00:00Z'), deletedAt: at('2026-02-04T12:00:00Z') },
    { ...opportunity, id: unlinked, patientId: null, name: `Terceiro sem vínculo ${tag}`, position: 1, ...protect(tenantId, 'crm_opportunities', unlinked, 'notes', `Terceiro ${tag}`) },
  ]);
  const consent = { tenantId, documentVersion: LEGAL_VERSION };
  await db.insert(publicConsents).values([
    { ...consent, context: 'appointment_confirmation', appointmentId: ids.appointment, acceptedAt: at('2026-03-09T15:00:00Z') },
    { ...consent, context: 'site', opportunityId: lost, acceptedAt: at('2026-02-01T12:00:00Z') },
    { ...consent, context: 'anamnesis', appliedAnamnesisId: ids.submitted, acceptedAt: at('2026-03-05T12:00:00Z') },
  ]);
  await db.insert(crmOpportunityEvents).values([
    { tenantId, opportunityId: lost, type: 'created', toStage: 'new', actorUserId: professionalId, createdAt: at('2026-02-01T12:00:00Z') },
    { tenantId, opportunityId: lost, type: 'stage_changed', fromStage: 'new', toStage: 'lost', actorUserId: professionalId, createdAt: at('2026-02-03T12:00:00Z') },
  ]);
  // Radar: um contato desfeito e uma recuperação pela oportunidade, registrada antes de ela virar paciente.
  const radar = { tenantId, cycle: 'ciclo', actorUserId: professionalId };
  await db.insert(recoveryActions).values([
    { ...radar, type: 'no_show_risk', itemKey: `no_show_risk:${ids.appointment}`, patientId, appointmentId: ids.appointment, action: 'contacted', createdAt: at('2026-03-09T10:00:00Z'), undoneAt: at('2026-03-09T11:00:00Z'), undoneByUserId: professionalId },
    { ...radar, type: 'stale_quote', itemKey: `stale_quote:${lost}`, opportunityId: lost, action: 'recovered', valueCents: 12345, createdAt: at('2026-03-20T10:00:00Z') },
  ]);
  // Evolução retificada e depois anulada; uma alergia ativa e um problema resolvido.
  const note = randomUUID(), fix = randomUUID(), allergy = randomUUID(), resolved = randomUUID();
  const reason = protect(tenantId, 'clinical_notes', fix, 'void_reason', `Motivo da anulação ${tag}`);
  await db.insert(clinicalNotes).values({ id: note, tenantId, patientId, attendanceId: ids.attendance, occurredAt: at('2026-03-10T18:00:00Z'), createdAt: at('2026-03-10T18:05:00Z'), authorUserId: professionalId, ...protect(tenantId, 'clinical_notes', note, 'content', `Texto da evolução ${tag} ${ATTACK}`) });
  await db.insert(clinicalNotes).values({ id: fix, tenantId, patientId, replacesId: note, occurredAt: at('2026-03-11T18:00:00Z'), createdAt: at('2026-03-11T18:05:00Z'), authorUserId: professionalId, voidedAt: at('2026-03-12T12:00:00Z'), voidedByUserId: professionalId, voidReasonCiphertext: reason.void_reasonCiphertext, voidReasonNonce: reason.void_reasonNonce, voidReasonKeyVersion: reason.void_reasonKeyVersion, ...protect(tenantId, 'clinical_notes', fix, 'content', `Retificação ${tag}`) });
  await db.insert(patientProblems).values([
    { id: allergy, tenantId, patientId, kind: 'allergy', createdByUserId: professionalId, createdAt: at('2026-03-01T12:00:00Z'), ...protect(tenantId, 'patient_problems', allergy, 'content', `Alergia ${tag}`) },
    { id: resolved, tenantId, patientId, kind: 'problem', createdByUserId: professionalId, createdAt: at('2026-03-02T12:00:00Z'), resolvedAt: at('2026-03-05T12:00:00Z'), resolvedByUserId: professionalId, ...protect(tenantId, 'patient_problems', resolved, 'content', `Problema ${tag}`) },
  ]);
  // Um anexo guardado e um excluído, cujo objeto a fila já apagou.
  const report = pdf(`laudo ${tag}`);
  const attachment = randomUUID(), erased = randomUUID();
  const gone = protect(tenantId, 'patient_attachments', erased, 'delete_reason', `Paciente errado ${tag}`);
  const file = { tenantId, patientId, category: 'exam', contentType: 'application/pdf', contentSize: report.byteLength, contentHash: sha(report), uploadedByUserId: professionalId };
  const titled = (id: string, value: string) => {
    const sealed = protect(tenantId, 'patient_attachments', id, 'title', value);
    return { id, titleCiphertext: sealed.titleCiphertext, titleNonce: sealed.titleNonce, titleKeyVersion: sealed.titleKeyVersion };
  };
  const sentName = protect(tenantId, 'patient_attachments', attachment, 'original_name', `laudo-${tag}.pdf`);
  await db.insert(patientAttachments).values([
    { ...file, ...titled(attachment, `Laudo ${tag}`), attendanceId: ids.attendance, documentDate: '2026-03-12', objectKey: await store(report, 'application/pdf', own('anexos')), createdAt: at('2026-03-12T13:00:00Z'), originalNameCiphertext: sentName.original_nameCiphertext, originalNameNonce: sentName.original_nameNonce, originalNameKeyVersion: sentName.original_nameKeyVersion },
    { ...file, ...titled(erased, `Exame trocado ${tag}`), objectKey: randomUUID(), createdAt: at('2026-03-13T13:00:00Z'), deletedAt: at('2026-03-14T13:00:00Z'), deletedByUserId: professionalId, deleteReasonCiphertext: gone.delete_reasonCiphertext, deleteReasonNonce: gone.delete_reasonNonce, deleteReasonKeyVersion: gone.delete_reasonKeyVersion },
  ]);
  return { ids, photos, photoKeys, original, signed, originalKey, signedKey, report };
}

/**
 * Todo valor secreto que existe no banco, de qualquer clínica: chaves, hashes, ciphertexts, nonces e tokens. `except`
 * tira colunas pelo nome, como os resumos de documento que a exportação da clínica entrega de propósito.
 */
export async function storedSecrets(except: string[] = []) {
  const db = getDatabase();
  const columns = (await db.execute(sql`
    select table_name, column_name from information_schema.columns
    where table_schema = current_schema() and column_name ~ '(ciphertext|nonce|hash|object_key|token|digest|password|idempotency_key|certificate_fingerprint)'
  `)).rows as Array<{ table_name: string; column_name: string }>;
  const secrets = new Set<string>();
  for (const { table_name, column_name } of columns) {
    if (except.includes(column_name)) continue;
    const rows = (await db.execute(sql`select ${sql.identifier(column_name)}::text as value from ${sql.identifier(table_name)} where ${sql.identifier(column_name)} is not null`)).rows as Array<{ value: string }>;
    for (const { value } of rows) if (value.length >= 12) secrets.add(value);
  }
  return secrets;
}


/** Gatilhos de imutabilidade e a ordem das FKs não valem para a limpeza do teste. */
export async function removeSeededClinics(tenantIds: string[]) {
  await getDatabase().transaction(async (tx) => {
    await tx.execute(sql`set local session_replication_role = replica`);
    for (const table of Object.keys(CLINIC_TABLES)) for (const tenantId of tenantIds) await tx.execute(sql`delete from ${sql.identifier(table)} where tenant_id = ${tenantId}`);
  });
  await cleanupIntegrationClinics(tenantIds);
}

export type SeededIds = Awaited<ReturnType<typeof seedFull>>['ids'];

/** Valor protegido cuja linha se identifica pela própria clínica (chave Pix). */
const sealedFor = (tenantId: string, table: string, column: string, recordId: string, value: string) => encryptValue(value, buildProtectedAad(tenantId, table, recordId, column));

/**
 * O que é da clínica e não sai na pasta de nenhum paciente: catálogo, equipe, financeiro, site, funil sem paciente e
 * assinatura do sistema. Junto com `seedFull`, deixa pelo menos uma linha em cada tabela da clínica.
 */
export async function seedClinicLevel(tenantId: string, professionalId: string, platformAdminId: string, seeded: Awaited<ReturnType<typeof seedFull>>, tag: string) {
  const db = getDatabase();
  const { ids } = seeded;
  const at = (value: string) => new Date(value);
  const logo = png(32, 32), sitePhoto = jpeg(64, 48), draft = new TextEncoder().encode(`PK\u0003\u0004 rascunho ${tag}`), source = new TextEncoder().encode(`PK\u0003\u0004 fonte ${tag}`), rendered = pdf(`modelo ${tag}`);
  const template = { tenantId, kind: 'modelos-de-contrato' } as const;
  const logoKey = await store(logo, 'image/png', { tenantId, kind: 'logo' }), sitePhotoKey = await store(sitePhoto, 'image/jpeg', { tenantId, kind: 'site' });
  const draftKey = await store(draft, undefined, template), sourceKey = await store(source, undefined, template), renderedKey = await store(rendered, 'application/pdf');
  await db.update(tenants).set({ logoObjectKey: logoKey, cnpj: '11222333000181' }).where(eq(tenants.id, tenantId));
  await db.insert(professionals).values({ tenantId, userId: professionalId, registrationType: 'CREFITO', registrationNumber: `123-${tag}`, registrationState: 'CE' });
  const local = { model: randomUUID(), anamnesis: ids.anamnesis, combo: randomUUID(), plan: randomUUID(), planVersion: randomUUID(), event: randomUUID(), lead: randomUUID(), subscription: randomUUID() };
  await db.insert(procedureVersions).values({ tenantId, procedureId: ids.procedure, version: 1, sessionSchema: SCHEMA });
  await db.insert(anamnesisVersions).values({ tenantId, anamnesisId: local.anamnesis, version: 1, schema: SCHEMA });
  await db.insert(anamnesisProcedures).values({ tenantId, anamnesisId: local.anamnesis, procedureId: ids.procedure, required: true });
  await db.insert(combos).values({ id: local.combo, tenantId, name: `Combo ${tag}`, priceCents: 50_000 });
  await db.insert(comboItems).values({ tenantId, comboId: local.combo, procedureId: ids.procedure, sessions: 4 });
  await db.insert(comboAnamneses).values({ tenantId, comboId: local.combo, anamnesisId: local.anamnesis, required: true });
  await db.insert(contracts).values({ id: local.model, tenantId, title: `Modelo ${tag}`, kind: 'standard', draftDocxObjectKey: draftKey, draftDocxHash: sha(draft), draftDocxSize: draft.byteLength });
  await db.insert(contractVersions).values({ tenantId, contractId: local.model, version: 1, sourceDocxObjectKey: sourceKey, sourceDocxHash: sha(source), sourceDocxSize: source.byteLength, renderedPdfObjectKey: renderedKey, renderedPdfHash: sha(rendered), renderedPdfSize: rendered.byteLength, renderedPdfContentType: 'application/pdf' });
  await db.insert(plans).values({ id: local.plan, tenantId, name: `Plano ${tag}` });
  await db.insert(planVersions).values({ id: local.planVersion, tenantId, planId: local.plan, version: 1, priceCents: 80_000 });
  await db.insert(planVersionItems).values({ tenantId, planVersionId: local.planVersion, procedureId: ids.procedure, sessions: 2, procedureName: `Limpeza de Pele ${tag}`, durationMinutes: 60, priceCents: 15_000, sessionSchema: SCHEMA });
  await db.insert(planVersionContracts).values({ tenantId, planVersionId: local.planVersion, contractId: local.model, contractVersion: 1, title: `Modelo ${tag}`, sourceObjectKey: sourceKey });
  await db.insert(planVersionAnamneses).values({ tenantId, planVersionId: local.planVersion, anamnesisId: local.anamnesis, required: false });
  await db.insert(events).values({ id: local.event, tenantId, name: `Evento ${tag}`, eventDate: '2026-05-05' });
  await db.insert(eventItems).values({ tenantId, eventId: local.event, kind: 'procedure', procedureId: ids.procedure, sessions: 1 });
  await db.insert(eventContracts).values({ tenantId, eventId: local.event, contractId: local.model, title: `Modelo ${tag}` });
  await db.insert(eventAnamneses).values({ tenantId, eventId: local.event, anamnesisId: local.anamnesis, required: true });
  await db.insert(applicationProducts).values({ tenantId, name: `Toxina ${tag}`, nameKey: `toxina ${tag}`, unit: 'U' });
  const point = randomUUID();
  await db.insert(attendanceApplications).values({ id: point, tenantId, attendanceId: ids.attendance, position: 0, createdByUserId: professionalId, ...protect(tenantId, 'attendance_applications', point, 'content', JSON.stringify({ view: 'face_front', x: 5000, y: 5000, product: `Toxina ${tag}`, quantity: '4', unit: 'U' })) });
  await db.insert(followupSnapshots).values({ tenantId, followupId: ids.followup, kind: 'plan', sourceVersion: 1, payload: {} });

  // Equipe, operação e site
  const invitation = randomUUID();
  const invited = sealedFor(tenantId, 'clinic_invitations', 'email', invitation, `convidada-${tag}@example.test`);
  await db.insert(clinicInvitations).values({ id: invitation, tenantId, emailCiphertext: invited.ciphertext, emailNonce: invited.nonce, emailKeyVersion: invited.keyVersion, emailSearchHash: searchHmac(tenantId, 'email', `convidada-${tag}@example.test`, 1, 'clinic_invitations'), emailSearchKeyVersion: 1, role: 'reception', emailTokenHash: sha(`invite-email-${tag}-${tenantId}`), linkTokenHash: sha(`invite-link-${tag}-${tenantId}`), expiresAt: at('2030-01-01T00:00:00Z'), invitedByUserId: professionalId });
  await db.insert(clinicAuditLog).values({ tenantId, actorUserId: professionalId, action: 'clinic.profile.update', targetType: 'clinic', targetId: tenantId, detail: { fields: ['cnpj'] } });
  const expense = randomUUID();
  const reason = sealedFor(tenantId, 'clinic_expenses', 'deletion_reason', expense, `Duplicada ${tag}`);
  await db.insert(clinicExpenses).values({ id: expense, tenantId, category: 'rent', amountCents: 120_000, dueOn: '2026-03-05', createdByUserId: professionalId, deletedAt: at('2026-03-06T12:00:00Z'), deletionReasonCiphertext: reason.ciphertext, deletionReasonNonce: reason.nonce, deletionReasonKeyVersion: reason.keyVersion, ...protect(tenantId, 'clinic_expenses', expense, 'description', `Aluguel ${tag}`) });
  await db.insert(professionalCommissions).values({ tenantId, userId: professionalId, basisPoints: 3500, startsOn: '2026-01-01', createdByUserId: professionalId });
  const block = randomUUID();
  await db.insert(scheduleBlocks).values({ id: block, tenantId, startsOn: '2026-04-01', endsOn: '2026-04-03', startMinute: 480, endMinute: 720, createdByUserId: professionalId, ...protect(tenantId, 'schedule_blocks', block, 'title', `Congresso ${tag}`) });
  await db.insert(clinicMessageTemplates).values({ tenantId, kind: 'confirmation', body: `Lembrete ${tag}` });
  const pix = sealedFor(tenantId, 'clinic_pix_settings', 'key', tenantId, `pix-${tag}@example.test`);
  await db.insert(clinicPixSettings).values({ tenantId, keyType: 'email', keyCiphertext: pix.ciphertext, keyNonce: pix.nonce, keyKeyVersion: pix.keyVersion, merchantName: 'CLINICA', merchantCity: 'FORTALEZA' });
  const address = `clinica-${tag}-${tenantId.slice(0, 8)}`;
  await db.insert(clinicSiteSlugs).values({ slug: address, tenantId, publishedAt: at('2026-02-01T12:00:00Z') });
  await db.insert(clinicSites).values({ tenantId, slug: address, published: true, title: `Site ${tag}`, whatsapp: '5585999990000' });
  await db.insert(clinicSiteServices).values({ tenantId, procedureId: ids.procedure, position: 0, showPrice: true });
  await db.insert(clinicSitePhotos).values({ tenantId, position: 0, alt: `Fachada ${tag}`, width: 64, height: 48, objectKey: sitePhotoKey });

  // Funil de quem não virou paciente
  await db.insert(crmOpportunities).values({ id: local.lead, tenantId, name: `Interessada ${tag}`, origin: 'site', createdByUserId: professionalId, position: 5, ...protect(tenantId, 'crm_opportunities', local.lead, 'phone', '5585922223333'), ...protect(tenantId, 'crm_opportunities', local.lead, 'notes', `Quer saber preço ${tag}`) });
  await db.insert(crmOpportunityEvents).values({ tenantId, opportunityId: local.lead, type: 'created', toStage: 'new', actorUserId: professionalId });
  await db.insert(publicConsents).values({ tenantId, documentVersion: LEGAL_VERSION, context: 'site', opportunityId: local.lead });
  await db.insert(recoveryActions).values({ tenantId, type: 'stale_quote', itemKey: `stale_quote:${local.lead}`, cycle: 'ciclo', opportunityId: local.lead, action: 'contacted', actorUserId: professionalId });
  const quote = randomUUID();
  const message = sealedFor(tenantId, 'quotes', 'message', quote, `Segue o orçamento ${tag}`);
  await db.insert(quotes).values({ id: quote, tenantId, number: 901, opportunityId: local.lead, professionalUserId: professionalId, createdByUserId: professionalId, offerKind: 'procedures', offerSnapshot: { name: `Orçamento ${tag}`, items: [{ procedureId: ids.procedure, procedureName: `Limpeza de Pele ${tag}`, sessionsTotal: 1, priceCents: 15_000 }] }, subtotalCents: 15_000, discountCents: 0, totalCents: 15_000, depositCents: 0, paymentPlan: { installments: [{ dueOn: '2026-05-01', amountCents: 15_000 }] }, validUntil: '2026-06-01', messageCiphertext: message.ciphertext, messageNonce: message.nonce, messageKeyVersion: message.keyVersion });

  // Assinatura do sistema
  await db.insert(clinicSubscriptions).values({ id: local.subscription, tenantId, planId: 'pro', status: 'active', startedAt: at('2026-01-01T00:00:00Z') });
  await db.insert(saasSubscriptionEvents).values({ tenantId, subscriptionId: local.subscription, actorPlatformAdminId: platformAdminId, toPlanId: 'pro', toStatus: 'active' });
  await db.insert(saasPlanRequests).values({ tenantId, requestedByUserId: professionalId, requestedPlanId: 'pro', status: 'pending' });
  const [feature] = await db.select({ id: saasFeatures.id }).from(saasFeatures).limit(1);
  await db.insert(clinicEntitlements).values({ tenantId, featureId: feature!.id, mode: 'grant', reason: `Cortesia interna ${tag}`, createdByAdminId: platformAdminId });
  await db.insert(platformAdminAuditLog).values({ adminId: platformAdminId, action: 'clinic.create', tenantId, detail: {} });
  await db.insert(clinicStorageUsage).values({ tenantId, files: 1, bytes: 10, measuredAt: at('2026-03-01T00:00:00Z') });

  // Filas
  const queued = await store(pdf(`fila ${tag}`), 'application/pdf');
  await db.insert(documentCleanupJobs).values({ tenantId, objectKeys: [queued], status: 'pending' });
  const intent = { tenantId, contentHash: sha(tag), contentSize: 10, contentType: 'application/pdf', expiresAt: at('2030-01-01T00:00:00Z') };
  await db.insert(contractVersionPdfUploadIntents).values({ ...intent, contractId: local.model, contractVersion: 1, objectKey: randomUUID() });
  await db.insert(pdfUploadIntents).values({ ...intent, followupContractId: ids.applied, objectKey: randomUUID() });
  await db.insert(signatureStorageCleanupJobs).values({ tenantId, participantId: ids.participant, objectKey: randomUUID(), reason: 'teste' });

  return { ...local, logo, sitePhoto, draft, source, rendered, logoKey, sitePhotoKey, draftKey, sourceKey, renderedKey, queued, address };
}

/**
 * Uma clínica semeada em todas as tabelas, encerrada há mais que a carência, exportada e com a entrega confirmada: a
 * um passo de ser apagada.
 */
export async function closedClinic(tag: string, operator: { id: string; email: string }, { export: exported = true, deliver = true, closedDaysAgo = CLOSURE_GRACE_DAYS + 1 } = {}) {
  const clinic = await newClinic(tag);
  const professionalId = randomUUID();
  await getDatabase().insert(authUsers).values({ id: professionalId, name: `Profissional ${tag}`, email: `integration-profissional-${professionalId}@example.test`, emailVerified: true });
  await getDatabase().insert(userTenantMemberships).values({ userId: professionalId, tenantId: clinic.tenantId, role: 'professional' });
  const patientId = await newPatient(clinic.tenantId, `Titular ${tag}`, { email: `titular-${professionalId}@example.test`, phone: '5585988887777' });
  const seeded = await seedFull(clinic.tenantId, patientId, professionalId, tag);
  const level = await seedClinicLevel(clinic.tenantId, professionalId, operator.id, seeded, tag);
  const closedAt = new Date(Date.now() - closedDaysAgo * 86_400_000);
  await closeClinic({ tenantId: clinic.tenantId, request: `pedido ${tag}`, operator: operator.email }, closedAt);
  if (exported) {
    const out = await mkdtemp(join(tmpdir(), 'clinicare-apagar-'));
    try {
      await exportClinic({ tenantId: clinic.tenantId, out, operator: operator.email });
    } finally {
      await rm(out, { recursive: true, force: true });
    }
    if (deliver) await recordDelivery({ tenantId: clinic.tenantId, reference: `protocolo ${tag}`, operator: operator.email });
  }
  return { ...clinic, professionalId, patientId, seeded, level };
}

/** A linha que o encerramento apagaria. Fora de `closedClinic`: desconectar exige um WuzAPI no ar. */
export async function seedWhatsapp(tenantId: string) {
  const token = encryptValue(`token-${tenantId}`, buildProtectedAad(tenantId, 'clinic_whatsapp', tenantId, 'token'));
  await getDatabase().insert(clinicWhatsapp).values({ tenantId, instanceId: `instancia-${tenantId}`, tokenCiphertext: token.ciphertext, tokenNonce: token.nonce, tokenKeyVersion: token.keyVersion });
}

export async function newOperator() {
  const email = `integration-operador-${randomUUID()}@example.test`;
  const [row] = await getDatabase().insert(platformAdmins).values({ name: 'Operador', email, passwordHash: 'sem-login', active: true }).returning({ id: platformAdmins.id });
  return { id: row!.id, email };
}

/** Conteúdo de cada objeto, ou `ausente`: serve para comparar o storage objeto a objeto. */
export async function objectDigests(keys: Iterable<string>) {
  const result: Record<string, string> = {};
  for (const key of [...keys].sort()) {
    result[key] = await storageModule.downloadObjectBytes(key).then(sha, (error: Error) => {
      if (error.name !== 'NoSuchKey') throw error;
      return 'ausente';
    });
  }
  return result;
}

export async function keysUnder(prefix?: string) {
  const keys: string[] = [];
  for await (const object of storageModule.listObjects(prefix)) keys.push(object.key);
  return keys.sort();
}

/**
 * Tudo da clínica, linha por linha e objeto por objeto: as tabelas do mapa, o cadastro dela, as contas de quem é da
 * equipe e os arquivos citados por essas linhas ou guardados sob o prefixo dela.
 */
export async function clinicSnapshot(tenantId: string) {
  const db = getDatabase();
  const rowsOf = async (query: ReturnType<typeof sql>) => ((await db.execute(query)).rows as Array<{ row: string }>).map((item) => item.row);
  const rows: Record<string, string[]> = {
    tenants: await rowsOf(sql`select t::text as row from tenants t where id = ${tenantId}`),
  };
  for (const table of Object.keys(CLINIC_TABLES)) rows[table] = await rowsOf(sql`select t::text as row from ${sql.identifier(table)} t where tenant_id = ${tenantId} order by 1`);
  const members = sql`select user_id from user_tenant_memberships where tenant_id = ${tenantId}`;
  rows.user = await rowsOf(sql`select t::text as row from "user" t where id in (${members}) order by 1`);
  rows.account = await rowsOf(sql`select t::text as row from account t where user_id in (${members}) order by 1`);
  const userIds = ((await db.execute(members)).rows as Array<{ user_id: string }>).map((row) => row.user_id);
  const schema = await readClinicSchema();
  const keys = new Set([...(await objectKeysOf(db, tenantId, schema, userIds)), ...(await keysUnder(`clinicas/${tenantId}/`))]);
  return { rows, objects: await objectDigests(keys) };
}

/**
 * Põe no contrato duas linhas de `applied_documents` anteriores à 0011 (`legacy_unsupported`, que podem repetir o
 * contrato) e um PDF renderizado que é um terceiro objeto.
 */
export async function seedLegacyDocuments(tenantId: string, followupContractId: string, tag: string) {
  const contents = [pdf(`legado um ${tag}`), pdf(`legado dois ${tag}`), pdf(`renderizado ${tag}`)];
  const keys = [await store(contents[0]!, 'application/pdf'), await store(contents[1]!, 'application/pdf'), await store(contents[2]!, 'application/pdf')];
  await getDatabase().transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.constructing_applied_document', 'on', true)`);
    await tx.insert(appliedDocuments).values([
      // A forma mais antiga: só as colunas de antes da 0011.
      { tenantId, followupContractId, legacyUnsupported: true, objectKey: keys[0]!, contentHash: sha(contents[0]!), contentType: 'application/pdf', createdAt: new Date('2026-01-01T12:00:00Z') },
      { tenantId, followupContractId, legacyUnsupported: true, originalObjectKey: keys[1]!, originalHash: sha(contents[1]!), originalSize: contents[1]!.byteLength, createdAt: new Date('2026-01-02T12:00:00Z') },
    ]);
    await tx.update(followupContracts).set({ renderedPdfObjectKey: keys[2]!, renderedPdfHash: sha(contents[2]!), renderedPdfSize: contents[2]!.byteLength, renderedPdfContentType: 'application/pdf' })
      .where(eq(followupContracts.id, followupContractId));
  });
  return { keys, hashes: contents.map((content) => sha(content)) };
}
