import { afterAll, beforeAll, expect, it, spyOn } from 'bun:test';
import { LEGAL_VERSION } from '@clinicare/config/legal';
import { createHash, randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import PizZip from 'pizzip';
import {
  anamneses, appliedAnamneses, appliedAnamnesisNotes, appliedDocumentRevisions, appliedDocuments, appointmentConfirmations, appointmentItems,
  appointments, attendancePhotos, attendances, authUsers, buildPatientAad, buildProtectedAad, clinicalNotes, clinicAuditLog, closeDatabase,
  contracts, contractVersions, crmOpportunities, crmOpportunityEvents, encryptValue, followupContracts, followupInstallments, followupItems, followups, getDatabase, migrateDatabase,
  patientAttachments, patientPendingOperations, patientProblems, patients, paymentRelations, payments, procedures, publicConsents, recoveryActions, searchHmac, signatureEvents,
  signatureEvidence, signatureExternalAttempts, signatureExternalReceipts, signatureOperations, signatureParticipants,
  signaturePreviewCandidates, signatureProcesses, signatureRevisions, signatureTokens, tenants, userTenantMemberships,
} from '@clinicare/db';
import { provisionClinic } from './admin-commands';
import { app } from './app';
import type { ClinicSession } from './auth-routes';
import { encryptMaterializationContext } from './contract-materialization';
import { jpeg, png, webp } from './image-fixtures';
import { addIntegrationMember, assertSafeIntegrationDatabase, cleanupIntegrationClinics, confirmIntegrationUser, grantIntegrationPlan, integration } from './integration-support';
import { EXPORT_MAX_FILE_BYTES, exportPatient } from './patient-export';
import { permissionsFor } from './permissions';
import * as storageModule from './storage';
import * as auditModule from './clinic-audit';

const ATTACK = `<script>alert("x")</script> & 'aspas'`;
const sha = (value: Uint8Array | string) => createHash('sha256').update(value).digest('hex');
const pdf = (label: string) => new TextEncoder().encode(`%PDF-1.4\n% ${label}\n`);
const protect = <Column extends string>(tenantId: string, table: string, id: string, column: Column, value: string, recordId = id) => {
  const encrypted = encryptValue(value, buildProtectedAad(tenantId, table, recordId, column));
  return { [`${column}Ciphertext`]: encrypted.ciphertext, [`${column}Nonce`]: encrypted.nonce, [`${column}KeyVersion`]: encrypted.keyVersion } as
    Record<`${Column}Ciphertext` | `${Column}Nonce`, string> & Record<`${Column}KeyVersion`, number>;
};

/** Grava no storage real e devolve a chave opaca. */
async function store(bytes: Uint8Array, contentType = 'application/octet-stream') {
  const key = randomUUID();
  await storageModule.uploadObjectBytes(key, bytes, contentType);
  return key;
}

async function newClinic(label: string) {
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
async function signedIn(email: string) {
  await confirmIntegrationUser(email);
  const response = await app.request('/api/auth/sign-in/email', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': `192.0.2.${Math.floor(Math.random() * 254) + 1}` },
    body: JSON.stringify({ email, password: 'integration-password-123' }),
  });
  expect(response.status).toBe(200);
  return { cookie: response.headers.get('set-cookie')!.split(';', 1)[0]! };
}

async function newPatient(tenantId: string, fullName: string, data: { email?: string; phone?: string; cpf?: string; notes?: string } = {}) {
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

const SCHEMA = {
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
async function seedFull(tenantId: string, patientId: string, professionalId: string, tag: string) {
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
  await db.insert(attendances).values([
    { id: ids.attendance, tenantId, patientId, followupId: ids.followup, followupItemId: ids.item, appointmentId: ids.appointment, performedByUserId: professionalId, procedureId: ids.procedure, procedureName: `Limpeza de Pele ${tag}`, performedAt: at('2026-03-10T17:05:00Z'), durationMinutes: 55, schemaSnapshot: SCHEMA, ...protect(tenantId, 'attendances', ids.attendance, 'data', JSON.stringify({ alergia: true, qual: `Látex ${tag}`, turnos: ['manhã', 'tarde'] })), ...protect(tenantId, 'attendances', ids.attendance, 'notes', `Evolução ${tag}`) },
    { id: ids.cancelledAttendance, tenantId, patientId, procedureId: ids.procedure, procedureName: `Limpeza de Pele ${tag}`, performedAt: at('2026-03-11T17:00:00Z'), schemaSnapshot: {}, status: 'cancelled', cancellationReason: `Lançado por engano ${tag}` },
  ]);
  const photos = {
    before: png(), after: jpeg(), during: webp(), large: png(16, 16, 2_100_000),
  };
  const photoKeys = { before: await store(photos.before), after: await store(photos.after), during: await store(photos.during), large: await store(photos.large), deleted: await store(png(8, 8)) };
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
  const originalKey = await store(original, 'application/pdf'), signedKey = await store(signed, 'application/pdf');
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
  await db.insert(signatureParticipants).values([
    { id: ids.participant, tenantId, processId: ids.process, role: 'patient', status: 'signed', signedAt: at('2026-03-02T14:00:00Z'), identitySnapshot: { role: 'patient', patientId, fullName: `Assinante ${tag}`, phoneLast4Hash: sha(`9999-${tag}`) } },
    { id: ids.representative, tenantId, processId: ids.process, role: 'professional', status: 'signed', signedAt: at('2026-03-02T15:00:00Z'), identitySnapshot: { role: 'professional', name: 'Representante Sigiloso', email: `representante-${tag}@example.test` } },
  ]);
  await db.insert(signatureTokens).values([
    { tenantId, participantId: ids.participant, tokenHash: sha(`token-${tag}-${patientId}`), expiresAt: at('2026-03-09T14:00:00Z'), phoneVerifiedAt: at('2026-03-02T13:30:00Z') },
    { tenantId, participantId: ids.representative, tokenHash: sha(`token-representative-${tag}-${patientId}`), expiresAt: at('2031-01-01T00:00:00Z') },
  ]);
  const fingerprint = (who: string) => ({ version: 'fingerprintjs-oss-5', visitorId: `visitor-${who}-${tag}-${patientId}`, attributes: { platform: `Plataforma-${who}`, timezone: 'America/Sao_Paulo', languages: [['pt-BR']], screenResolution: [1080, 2400], canvas: { geometry: `canvas-${who}-${tag}-${patientId}` } } });
  const candidateKey = await store(signed, 'application/pdf');
  const imageKey = await store(png(), 'image/png');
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
  const receipt = { tenantId, objectKey: await store(signed, 'application/pdf'), contentHash: sha(signed), contentSize: signed.byteLength };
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
    { ...file, ...titled(attachment, `Laudo ${tag}`), attendanceId: ids.attendance, documentDate: '2026-03-12', objectKey: await store(report, 'application/pdf'), createdAt: at('2026-03-12T13:00:00Z'), originalNameCiphertext: sentName.original_nameCiphertext, originalNameNonce: sentName.original_nameNonce, originalNameKeyVersion: sentName.original_nameKeyVersion },
    { ...file, ...titled(erased, `Exame trocado ${tag}`), objectKey: randomUUID(), createdAt: at('2026-03-13T13:00:00Z'), deletedAt: at('2026-03-14T13:00:00Z'), deletedByUserId: professionalId, deleteReasonCiphertext: gone.delete_reasonCiphertext, deleteReasonNonce: gone.delete_reasonNonce, deleteReasonKeyVersion: gone.delete_reasonKeyVersion },
  ]);
  return { ids, photos, photoKeys, original, signed, originalKey, signedKey, report };
}

type SeededIds = Awaited<ReturnType<typeof seedFull>>['ids'];

async function download(actor: ClinicSession, patientId: string) {
  const result = await exportPatient(actor, patientId);
  if (!result) throw new Error('Exportação recusada.');
  const bytes = new Uint8Array(await new Response(result.stream).arrayBuffer());
  const archive = new PizZip(bytes, { checkCRC32: true });
  const names = Object.keys(archive.files);
  return {
    filename: result.filename,
    bytes,
    archive,
    names,
    file: (name: string) => Buffer.from(archive.files[name]!.asUint8Array()),
    text: (name: string) => archive.files[name]!.asText(),
    data: () => JSON.parse(archive.files['dados.json']!.asText()) as any,
  };
}

const auditOf = (tenantId: string, patientId: string) => getDatabase().select().from(clinicAuditLog)
  .where(and(eq(clinicAuditLog.tenantId, tenantId), eq(clinicAuditLog.action, 'patient.export'), eq(clinicAuditLog.targetId, patientId)));

/** Todo valor secreto que existe no banco, de qualquer clínica: chaves, hashes, ciphertexts, nonces e tokens. */
async function storedSecrets() {
  const db = getDatabase();
  const columns = (await db.execute(sql`
    select table_name, column_name from information_schema.columns
    where table_schema = current_schema() and column_name ~ '(ciphertext|nonce|hash|object_key|token|digest|password|idempotency_key|certificate_fingerprint)'
  `)).rows as Array<{ table_name: string; column_name: string }>;
  const secrets = new Set<string>();
  for (const { table_name, column_name } of columns) {
    const rows = (await db.execute(sql`select ${sql.identifier(column_name)}::text as value from ${sql.identifier(table_name)} where ${sql.identifier(column_name)} is not null`)).rows as Array<{ value: string }>;
    for (const { value } of rows) if (value.length >= 12) secrets.add(value);
  }
  return secrets;
}

const DATA_TABLES = [
  'public_consents', 'recovery_actions',
  'crm_opportunity_events', 'crm_opportunities',
  'signature_events', 'signature_preview_candidates', 'signature_evidence', 'signature_revisions', 'signature_external_receipts',
  'signature_external_attempts', 'signature_operations', 'signature_tokens', 'signature_participants', 'signature_processes',
  'followup_installments', 'applied_documents', 'applied_document_revisions', 'followup_contracts', 'contract_versions', 'contracts', 'payment_relations', 'payments',
  'patient_attachments', 'clinical_notes', 'patient_problems', 'attendance_photos', 'attendances', 'appointment_confirmations', 'appointment_items', 'appointments', 'applied_anamnesis_notes', 'applied_anamneses', 'anamneses',
  'followup_items', 'followups', 'procedures', 'patient_pending_operations', 'patients',
];

let clinic: Awaited<ReturnType<typeof newClinic>>;
let other: Awaited<ReturnType<typeof newClinic>>;
let professionalId: string;
let professionalEmail: string;
let patientId: string;
let emptyId: string;
let neighborId: string;
let foreignId: string;
let seeded: Awaited<ReturnType<typeof seedFull>>;

integration('exportação dos dados do paciente (LGPD)', () => {
  beforeAll(async () => {
    assertSafeIntegrationDatabase();
    await migrateDatabase();
    clinic = await newClinic('exporta');
    other = await newClinic('vizinha');
    professionalId = randomUUID();
    professionalEmail = `integration-profissional-${professionalId}@example.test`;
    await getDatabase().insert(authUsers).values({ id: professionalId, name: 'Dra. Profissional', email: professionalEmail, emailVerified: true });
    await getDatabase().insert(userTenantMemberships).values({ userId: professionalId, tenantId: clinic.tenantId, role: 'professional' });
    patientId = await newPatient(clinic.tenantId, `Joana Titular ${ATTACK}`, { email: 'joana.titular@example.test', phone: '5585988887777', cpf: '52998224725', notes: `Observações do cadastro ${ATTACK}` });
    emptyId = await newPatient(clinic.tenantId, 'Paciente Sem Nada');
    neighborId = await newPatient(clinic.tenantId, 'Vizinho De Cadastro', { email: 'vizinho.cadastro@example.test', phone: '5585911112222', notes: 'Segredo do vizinho' });
    foreignId = await newPatient(other.tenantId, 'Pessoa De Outra Clinica', { email: 'outra.clinica@example.test', phone: '5585933334444' });
    seeded = await seedFull(clinic.tenantId, patientId, professionalId, 'titular');
    await seedFull(clinic.tenantId, neighborId, professionalId, 'vizinho');
    const outsider = other.actor.userId;
    await seedFull(other.tenantId, foreignId, outsider, 'forasteiro');
  }, 60_000);

  afterAll(async () => {
    const tenantIds = [clinic?.tenantId, other?.tenantId].filter((id): id is string => !!id);
    // Gatilhos de imutabilidade e a ordem das FKs não valem para a limpeza do teste.
    await getDatabase().transaction(async (tx) => {
      await tx.execute(sql`set local session_replication_role = replica`);
      for (const table of DATA_TABLES) for (const tenantId of tenantIds) await tx.execute(sql`delete from ${sql.identifier(table)} where tenant_id = ${tenantId}`);
    });
    await cleanupIntegrationClinics(tenantIds);
    await closeDatabase();
  });

  it('exporta todas as seções, com arquivos, respostas junto das perguntas e o cancelado marcado', async () => {
    const zip = await download(clinic.actor, patientId);
    expect(zip.filename).toMatch(/^dados-do-paciente-\d{4}-\d{2}-\d{2}\.zip$/);
    const base = 'fotos/2026-03-10-limpeza-de-pele-titular';
    const term = 'contratos/2026-03-02-termo-de-consentimento-titular';
    expect(zip.names).toEqual([
      `${base}-antes-1.png`, `${base}-antes-2.png`, `${base}-durante-1.webp`, `${base}-depois-1.jpg`,
      `${term}-1-original.pdf`, `${term}-1-assinado.pdf`, 'anexos/2026-03-12-laudo-titular-1.pdf', 'dados.json', 'resumo.html',
    ]);
    for (const name of zip.names) expect(name).toMatch(/^([a-z0-9-]+\/)?[a-z0-9-]+\.[a-z]+$/);
    expect(zip.file(`${base}-antes-1.png`).equals(Buffer.from(seeded.photos.before))).toBe(true);
    // Acima dos limites do detector, a extensão ainda sai do conteúdo.
    expect(zip.file(`${base}-antes-2.png`).equals(Buffer.from(seeded.photos.large))).toBe(true);
    expect(zip.file(`${term}-1-original.pdf`).equals(Buffer.from(seeded.original))).toBe(true);
    expect(zip.file(`${term}-1-assinado.pdf`).equals(Buffer.from(seeded.signed))).toBe(true);

    const data = zip.data();
    expect(Object.keys(data)).toEqual(['sobre', 'clínica', 'cadastro', 'pendênciasDoCadastro', 'agendamentos', 'confirmações', 'atendimentos', 'anamneses', 'evolução', 'problemasEAlergias', 'acompanhamentos', 'pagamentos', 'contratos', 'anexos', 'oportunidades', 'orçamentos', 'açõesDoRadar', 'consentimentos']);
    expect(data.sobre.geradoEm).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(data.clínica.nome).toBe(clinic.name);
    expect(data.cadastro).toMatchObject({ nomeCompleto: `Joana Titular ${ATTACK}`, email: 'joana.titular@example.test', telefone: '5585988887777', cpf: '52998224725', dataDeNascimento: '1990-04-05', observações: `Observações do cadastro ${ATTACK}`, situação: 'ativo' });
    expect(data.pendênciasDoCadastro).toEqual([expect.objectContaining({ tipo: 'pendencia-titular', resolvidaEm: '2026-03-09T12:00:00.000Z' })]);
    expect(data.agendamentos).toHaveLength(2);
    expect(data.agendamentos[0]).toMatchObject({ número: 1, início: '2026-03-10T17:00:00.000Z', situação: 'atendimento realizado', profissional: 'Dra. Profissional', observações: `Nota do agendamento titular ${ATTACK}`, procedimentos: [{ nome: 'Limpeza de Pele titular', situação: 'realizado', acompanhamento: 1 }] });
    expect(data.agendamentos[1]).toMatchObject({ situação: 'cancelado', excluídoEm: '2026-03-19T12:00:00.000Z' });
    expect(data.agendamentos.map((row: any) => row.marcadoComoEncaixe)).toEqual([true, undefined]);

    expect(data['confirmações']).toEqual([
      { agendamento: 1, primeiroLinkGeradoEm: '2026-03-08T12:00:00.000Z', válidoAté: '2026-03-10T17:00:00.000Z', confirmadoPeloPacienteEm: null, invalidadoEm: '2026-03-09T11:00:00.000Z' },
      { agendamento: 1, primeiroLinkGeradoEm: '2026-03-09T12:00:00.000Z', linkAtualGeradoEm: '2026-03-09T13:00:00.000Z', válidoAté: '2026-03-10T17:00:00.000Z', confirmadoPeloPacienteEm: '2026-03-09T15:00:00.000Z', invalidadoEm: null },
    ]);

    const [visit, cancelled] = data.atendimentos;
    expect(visit).toMatchObject({ situação: 'realizado', profissional: 'Dra. Profissional', agendamento: 1, acompanhamento: 1, observações: 'Evolução titular' });
    expect(visit.ficha).toEqual([
      { pergunta: 'Tem alergia?', resposta: 'Sim' },
      { pergunta: `Qual alergia? ${ATTACK}`, resposta: 'Látex titular' },
      { pergunta: 'Turnos preferidos', resposta: ['manhã', 'tarde'] },
      { pergunta: 'Consentimento', textoInformativo: 'Li e concordo com o procedimento.' },
    ]);
    expect(visit.fotos.map((photo: any) => [photo.momento, photo.situação.split(' ')[0], photo.arquivo])).toEqual([
      ['antes', 'disponível', `${base}-antes-1.png`], ['antes', 'disponível', `${base}-antes-2.png`], ['durante', 'disponível', `${base}-durante-1.webp`],
      ['depois', 'disponível', `${base}-depois-1.jpg`], ['depois', 'excluída', undefined],
    ]);
    expect(visit.fotos[0].observações).toBe('Foto de entrada titular');
    expect(cancelled).toMatchObject({ situação: 'cancelado', motivoDoCancelamento: 'Lançado por engano titular' });

    const forms = data.anamneses;
    const answered = forms.find((form: any) => form.situação === 'respondida');
    expect(answered.respostas).toContainEqual({ pergunta: `Qual alergia? ${ATTACK}`, resposta: 'Pólen titular' });
    expect(answered.respostas).toContainEqual({ pergunta: 'extra', resposta: 'campo antigo' });
    expect(answered.observaçõesDaClínica).toEqual([expect.objectContaining({ texto: 'Observação da clínica titular' })]);
    const draft = forms.find((form: any) => form.situação === 'rascunho não enviado');
    expect(draft.enviadaEm).toBeNull();
    expect(draft.rascunhoNãoEnviado).toContainEqual({ pergunta: 'Pergunta que não apareceu', resposta: 'Rascunho titular' });

    expect(data['evolução']).toEqual([
      { número: 1, data: '2026-03-10T18:00:00.000Z', situação: 'retificada', texto: `Texto da evolução titular ${ATTACK}`, profissional: 'Dra. Profissional', atendimento: 1, retificaANúmero: null, retificadaPelaNúmero: 2, anuladaEm: null, motivoDaAnulação: null, registradaEm: '2026-03-10T18:05:00.000Z' },
      { número: 2, data: '2026-03-11T18:00:00.000Z', situação: 'anulada', texto: 'Retificação titular', profissional: 'Dra. Profissional', atendimento: null, retificaANúmero: 1, retificadaPelaNúmero: null, anuladaEm: '2026-03-12T12:00:00.000Z', motivoDaAnulação: 'Motivo da anulação titular', registradaEm: '2026-03-11T18:05:00.000Z' },
    ]);
    expect(data.problemasEAlergias).toEqual([
      { tipo: 'alergia', descrição: 'Alergia titular', profissional: 'Dra. Profissional', registradoEm: '2026-03-01T12:00:00.000Z', resolvidoEm: null },
      { tipo: 'problema', descrição: 'Problema titular', profissional: 'Dra. Profissional', registradoEm: '2026-03-02T12:00:00.000Z', resolvidoEm: '2026-03-05T12:00:00.000Z' },
    ]);

    expect(data.acompanhamentos[0]).toMatchObject({ número: 1, oferta: 'Oferta titular', valor: { centavos: 30000, formatado: 'R$ 300,00' }, procedimentos: [{ sessõesContratadas: 2, sessõesRealizadas: 1, preçoDaSessão: { centavos: 15000 } }] });
    expect(data.acompanhamentos[0].vencimentos).toEqual([
      { número: 1, vencimento: '2026-03-15', valor: { centavos: 10000, formatado: 'R$ 100,00' }, emAberto: { centavos: 0, formatado: 'R$ 0,00' }, situação: 'quitada' },
      { número: 2, vencimento: '2026-04-15', valor: { centavos: 20000, formatado: 'R$ 200,00' }, emAberto: { centavos: 15000, formatado: 'R$ 150,00' }, situação: 'atrasada' },
    ]);
    expect(data.acompanhamentos[1].vencimentos).toEqual([]);
    expect(data.acompanhamentos[1]).toMatchObject({ situação: 'cancelado', motivoDoCancelamento: 'Desistência titular' });
    expect(data.pagamentos[0]).toMatchObject({ número: 1, agendamento: 1, forma: 'Pix', valor: { centavos: 15000, formatado: 'R$ 150,00' }, observações: 'Comprovante titular', situação: 'registrado' });
    expect(data.pagamentos[1]).toMatchObject({ agendamento: null, situação: 'excluído', motivoDaExclusão: 'Lançado em dobro titular', ajustes: [{ tipo: 'estorno', pagamentoRelacionado: 1 }] });

    const [contract, replaced] = data.contratos;
    expect(contract).toMatchObject({ título: 'Termo de Consentimento titular', situação: 'assinado', texto: 'Texto do contrato titular', arquivoOriginal: `${term}-1-original.pdf`, arquivoAssinado: `${term}-1-assinado.pdf`, dadosDoPacienteNoDocumento: { nome: 'Nome no contrato titular', cpf: '52998224725', dataDeAplicação: '10/03/2026' } });
    expect(replaced).toMatchObject({ situação: 'cancelado', arquivoOriginal: null, assinaturaDoPaciente: null });
    const signature = contract.assinaturaDoPaciente;
    expect(signature).toMatchObject({ nomeRegistrado: 'Assinante titular', situação: 'assinada', assinadoEm: '2026-03-02T14:00:00.000Z' });
    expect(signature.linksDeAssinatura).toHaveLength(1);
    expect(signature.registros).toEqual([expect.objectContaining({ evento: 'confirmação da assinatura', endereçoDeIp: '203.0.113.7', dispositivo: { sistema: 'Plataforma-paciente', fusoHorário: 'America/Sao_Paulo', idiomas: 'pt-BR', resoluçãoDaTela: '1080, 2400' } })]);
    expect(signature.envios).toEqual([expect.objectContaining({ meio: 'assinatura desenhada na plataforma', situação: 'confirmada', textoDeAceite: 'Li e aceito titular', posiçãoNoDocumento: { página: 1, horizontal: 0.1, vertical: 0.2, largura: 0.3, altura: 0.1 } })]);
    expect(signature.assinaturasRegistradas).toEqual([expect.objectContaining({ textoDeAceite: 'Aceite registrado titular' })]);
    expect(signature.assinaturaExterna.flatMap((item: any) => item.recebimentos.map((receipt: any) => [receipt.validação, receipt.nomeNoCertificado]))).toEqual(expect.arrayContaining([['validada', 'TITULAR titular'], ['inválida', undefined]]));
    expect(signature.prévias).toHaveLength(1);
    expect(signature.eventos).toEqual([expect.objectContaining({ evento: 'assinatura confirmada' })]);

    expect(zip.file('anexos/2026-03-12-laudo-titular-1.pdf').equals(Buffer.from(seeded.report))).toBe(true);
    expect(data.anexos).toEqual([
      { número: 1, título: 'Laudo titular', nomeDoArquivoEnviado: 'laudo-titular.pdf', categoria: 'exame', dataDoDocumento: '2026-03-12', atendimento: 1, profissional: 'Dra. Profissional', enviadoEm: '2026-03-12T13:00:00.000Z', situação: 'disponível', excluídoEm: null, motivoDaExclusão: null, arquivo: 'anexos/2026-03-12-laudo-titular-1.pdf' },
      { número: 2, título: 'Exame trocado titular', nomeDoArquivoEnviado: null, categoria: 'exame', dataDoDocumento: null, atendimento: null, profissional: 'Dra. Profissional', enviadoEm: '2026-03-13T13:00:00.000Z', situação: 'excluído (o arquivo não é mais mantido)', excluídoEm: '2026-03-14T13:00:00.000Z', motivoDaExclusão: 'Paciente errado titular' },
    ]);

    expect(data.oportunidades).toEqual([
      {
        número: 1, nome: 'Lead titular', telefone: '5585977776666', origem: 'Instagram', interesse: 'Interesse titular', procedimento: 'Limpeza de Pele titular',
        valorEstimado: { centavos: 45000, formatado: 'R$ 450,00' }, observações: 'Conversa titular', etapa: 'perdido', motivoDaPerda: 'preço', observaçãoDaPerda: 'Achou caro titular',
        situação: 'registrada', criadaEm: '2026-02-01T12:00:00.000Z', últimaMovimentaçãoEm: '2026-02-03T12:00:00.000Z', excluídaEm: null,
        histórico: [
          { evento: 'criação', de: null, para: 'novo', ocorridoEm: '2026-02-01T12:00:00.000Z' },
          { evento: 'mudança de etapa', de: 'novo', para: 'perdido', ocorridoEm: '2026-02-03T12:00:00.000Z' },
        ],
      },
      expect.objectContaining({ número: 2, nome: 'Lead excluído titular', situação: 'excluída', excluídaEm: '2026-02-04T12:00:00.000Z', telefone: null, histórico: [] }),
    ]);

    const accepted = { versãoDoTexto: LEGAL_VERSION, agendamento: null };
    expect(data.consentimentos).toEqual([
      { ...accepted, onde: 'formulário de interesse do site', aceitoEm: '2026-02-01T12:00:00.000Z' },
      { ...accepted, onde: 'anamnese por link', aceitoEm: '2026-03-05T12:00:00.000Z' },
      { ...accepted, onde: 'confirmação de presença', aceitoEm: '2026-03-09T15:00:00.000Z', agendamento: 1 },
    ]);
    expect(data['açõesDoRadar']).toEqual([
      { tipo: 'risco de falta', ação: 'chamado', valorRecuperado: null, agendamento: 1, acompanhamento: null, procedimento: null, registradaEm: '2026-03-09T10:00:00.000Z', desfeitaEm: '2026-03-09T11:00:00.000Z' },
      { tipo: 'orçamento parado', ação: 'recuperado', valorRecuperado: { centavos: 12345, formatado: 'R$ 123,45' }, agendamento: null, acompanhamento: null, procedimento: null, registradaEm: '2026-03-20T10:00:00.000Z', desfeitaEm: null },
    ]);

    const html = zip.text('resumo.html');
    expect(html).not.toContain('<script');
    expect(html).toContain('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;aspas&#39;');
    for (const name of zip.names.slice(0, 7)) expect(html).toContain(`<a href="${name}">`);

    const [audit] = await auditOf(clinic.tenantId, patientId);
    expect(audit).toMatchObject({ actorUserId: clinic.actor.userId, targetType: 'patient' });
    expect(audit!.detail).toEqual({ pendênciasDoCadastro: 1, agendamentos: 2, confirmações: 2, atendimentos: 2, anamneses: 2, evolução: 2, problemasEAlergias: 2, acompanhamentos: 2, pagamentos: 2, contratos: 2, anexos: 2, oportunidades: 2, orçamentos: 0, açõesDoRadar: 2, consentimentos: 3, arquivos: 7 });
  }, 60_000);

  it('não leva segredo, e-mail da equipe, representante nem dado de outro paciente ou outra clínica', async () => {
    const zip = await download(clinic.actor, patientId);
    const secrets = await storedSecrets();
    expect(secrets.has(seeded.originalKey)).toBe(true);
    expect(secrets.size).toBeGreaterThan(100);
    const forbidden = [
      ...secrets,
      professionalEmail, clinic.email, other.email, 'representante-titular@example.test', 'Representante Sigiloso', 'ACEITE DO REPRESENTANTE', '198.51.100.99', 'Plataforma-representante',
      'CREFITO-REGISTRO', 'OUTRA PESSOA QUALQUER', 'signer_mismatch', 'erro interno',
      'visitor-', 'canvas-', sha('9999-titular'),
      'Vizinho De Cadastro', 'vizinho', 'Terceiro', '5585911112222', 'Segredo do vizinho',
      'Pessoa De Outra Clinica', 'forasteiro', 'outra.clinica@example.test', '5585933334444', other.name,
      clinic.tenantId, other.tenantId, patientId, neighborId, professionalId, clinic.actor.userId,
    ];
    const contents = [Buffer.from(zip.bytes), ...zip.names.map((name) => zip.file(name))];
    for (const value of forbidden) {
      const found = contents.some((content) => content.includes(value));
      expect(found ? value : null).toBeNull();
    }
    // Nenhum id interno nem chave de objeto (todos são UUIDs) no que a pessoa lê.
    for (const name of ['dados.json', 'resumo.html']) expect(zip.text(name)).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
  }, 60_000);

  it('devolve null para paciente de outra clínica ou id inválido, sem auditoria', async () => {
    expect(await exportPatient(clinic.actor, foreignId)).toBeNull();
    expect(await exportPatient(other.actor, patientId)).toBeNull();
    expect(await exportPatient(clinic.actor, randomUUID())).toBeNull();
    expect(await exportPatient(clinic.actor, 'não-é-uuid')).toBeNull();
    expect(await auditOf(clinic.tenantId, foreignId)).toEqual([]);
    expect(await auditOf(other.tenantId, patientId)).toEqual([]);
  });

  it('recusa quem não tem a permissão de exportar', async () => {
    for (const role of ['professional', 'reception'] as const) {
      await expect(exportPatient({ ...clinic.actor, role, permissions: permissionsFor(role) }, patientId)).rejects.toMatchObject({ status: 403, code: 'CLINIC_PERMISSION_REQUIRED' });
    }
  });

  it('na rota, só o administrador baixa, com cabeçalhos e auditoria; HEAD não gera nada', async () => {
    // Sem o recurso de equipe, só o administrador mais antigo entraria.
    await grantIntegrationPlan(clinic.tenantId, 'standard');
    const [admin, professional, reception] = await Promise.all((['admin', 'professional', 'reception'] as const).map((role) => addIntegrationMember(app, clinic.tenantId, role)));
    const patient = await newPatient(clinic.tenantId, 'Paciente Da Rota');
    await seedFull(clinic.tenantId, patient, professionalId, 'rota');
    const call = (id: string, headers?: Record<string, string>, method = 'GET') => app.request(`/api/patients/${id}/export`, { method, headers });

    expect((await call(patient)).status).toBe(401);
    for (const member of [professional!, reception!]) {
      for (const method of ['GET', 'HEAD']) expect((await call(patient, member.headers, method)).status).toBe(403);
      expect(await (await call(patient, member.headers)).json()).toMatchObject({ code: 'CLINIC_PERMISSION_REQUIRED' });
    }
    for (const id of [foreignId, randomUUID(), 'não-é-uuid']) expect((await call(id, admin!.headers)).status).toBe(404);

    const reads = spyOn(storageModule, 'downloadObjectBytes');
    try {
      const probe = await call(patient, admin!.headers, 'HEAD');
      expect(probe.status).toBe(405);
      expect(probe.headers.get('allow')).toBe('GET');
      expect(reads).not.toHaveBeenCalled();
    } finally {
      reads.mockRestore();
    }
    expect(await auditOf(clinic.tenantId, patient)).toEqual([]);
    expect(await auditOf(clinic.tenantId, foreignId)).toEqual([]);

    // Qualquer outro 500, mesmo com código próprio, continua sem dizer nada.
    const failing = spyOn(auditModule, 'recordClinicAudit').mockRejectedValueOnce(Object.assign(new Error('segredo do banco'), { status: 500, code: 'OUTRO_ERRO' }));
    try {
      const failed = await call(patient, admin!.headers);
      expect([failed.status, await failed.json()]).toEqual([500, { error: 'Ocorreu um erro inesperado.' }]);
    } finally {
      failing.mockRestore();
    }

    const response = await call(patient, admin!.headers);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/zip');
    expect(response.headers.get('content-disposition')).toMatch(/^attachment; filename="dados-do-paciente-\d{4}-\d{2}-\d{2}\.zip"$/);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    const archive = new PizZip(new Uint8Array(await response.arrayBuffer()), { checkCRC32: true });
    expect(JSON.parse(archive.files['dados.json']!.asText()).cadastro.nomeCompleto).toBe('Paciente Da Rota');
    expect(Object.keys(archive.files)).toHaveLength(9);
    expect(await auditOf(clinic.tenantId, patient)).toEqual([expect.objectContaining({ actorUserId: admin!.userId })]);
  });

  it('exporta um paciente sem nada, inclusive desativado', async () => {
    await getDatabase().update(patients).set({ deletedAt: new Date() }).where(eq(patients.id, emptyId));
    const zip = await download(clinic.actor, emptyId);
    expect(zip.names).toEqual(['dados.json', 'resumo.html']);
    const data = zip.data();
    expect(data.cadastro).toMatchObject({ nomeCompleto: 'Paciente Sem Nada', email: null, telefone: null, cpf: null, observações: null, situação: 'desativado' });
    for (const key of ['pendênciasDoCadastro', 'agendamentos', 'confirmações', 'atendimentos', 'anamneses', 'evolução', 'problemasEAlergias', 'acompanhamentos', 'pagamentos', 'contratos', 'anexos', 'oportunidades', 'orçamentos', 'açõesDoRadar', 'consentimentos']) expect(data[key]).toEqual([]);
    expect(zip.text('resumo.html')).toContain('Nenhum registro.');
    expect((await auditOf(clinic.tenantId, emptyId))[0]!.detail).toMatchObject({ arquivos: 0 });
  });

  it('avisa o que não pôde ser lido ou não confere, sem derrubar o ZIP', async () => {
    const db = getDatabase();
    const patient = await newPatient(clinic.tenantId, 'Paciente Com Arquivo Perdido');
    const data = await seedFull(clinic.tenantId, patient, professionalId, 'perdido');
    await storageModule.deleteObject(data.photoKeys.before);
    // O objeto guardado deixa de conferir com o resumo registrado do contrato assinado.
    await storageModule.uploadObjectBytes(data.signedKey, pdf('conteúdo trocado'), 'application/pdf');
    const zip = await download(clinic.actor, patient);
    expect(zip.names).toContain('arquivos-nao-incluidos.txt');
    expect(zip.names.filter((name) => name.startsWith('fotos/'))).toHaveLength(3);
    expect(zip.names.filter((name) => name.startsWith('contratos/'))).toEqual([expect.stringMatching(/-1-original\.pdf$/)]);
    const notice = zip.text('arquivos-nao-incluidos.txt');
    expect(notice).toContain('- Foto (antes) do atendimento de 10/03/2026: Limpeza de Pele perdido (não pôde ser lido)');
    expect(notice).toContain('- Contrato "Termo de Consentimento perdido" de 02/03/2026 (versão assinada mais recente) (não pôde ser lido)');
    expect(notice).not.toContain(data.photoKeys.before);
    const json = zip.data();
    expect(json.atendimentos[0].fotos[0]).toMatchObject({ arquivo: null, avisoSobreArquivo: expect.stringContaining('arquivos-nao-incluidos.txt') });
    expect(json.contratos[0]).toMatchObject({ arquivoAssinado: null, avisoSobreArquivo: expect.any(String) });
    await db.update(patients).set({ deletedAt: new Date() }).where(eq(patients.id, patient));
  }, 60_000);

  it('deixa de fora, sem baixar, o arquivo grande demais para a memória, e diz o motivo', async () => {
    const patient = await newPatient(clinic.tenantId, 'Paciente Com Arquivo Enorme');
    const data = await seedFull(clinic.tenantId, patient, professionalId, 'enorme');
    // O envio é direto ao storage, então um objeto assim pode existir.
    await storageModule.uploadObjectBytes(data.photoKeys.before, png(16, 16, EXPORT_MAX_FILE_BYTES), 'image/png');
    await expect(storageModule.downloadObjectBytes(data.photoKeys.before, EXPORT_MAX_FILE_BYTES)).rejects.toMatchObject({ name: 'ObjectTooLarge' });
    const zip = await download(clinic.actor, patient);
    expect(zip.bytes.byteLength).toBeLessThan(10_000_000);
    // Os demais arquivos, lidos depois dele, entram normalmente.
    expect(zip.names.filter((name) => name.startsWith('fotos/'))).toHaveLength(3);
    expect(zip.names.filter((name) => name.startsWith('contratos/'))).toHaveLength(2);
    expect(zip.text('arquivos-nao-incluidos.txt')).toContain('- Foto (antes) do atendimento de 10/03/2026: Limpeza de Pele enorme (passa de 50 MB e é grande demais para esta cópia)');
    expect(zip.data().atendimentos[0].fotos[0]).toMatchObject({ arquivo: null, avisoSobreArquivo: expect.stringContaining('arquivos-nao-incluidos.txt') });
    await storageModule.deleteObject(data.photoKeys.before);
  }, 60_000);

  it.each([
    ['nota do agendamento', async (id: SeededIds) => getDatabase().update(appointments).set({ notesCiphertext: Buffer.alloc(40, 1).toString('base64') }).where(eq(appointments.id, id.appointment))],
    ['nota do atendimento', async (id: SeededIds) => getDatabase().update(attendances).set({ notesCiphertext: Buffer.alloc(40, 1).toString('base64') }).where(eq(attendances.id, id.attendance))],
    ['evidência da assinatura', async (id: SeededIds) => getDatabase().update(signatureRevisions).set({ evidenceCiphertext: Buffer.alloc(40, 1).toString('base64') }).where(eq(signatureRevisions.participantId, id.participant))],
    ['cadastro', async (_id: SeededIds, patient: string) => getDatabase().update(patients).set({ notesCiphertext: 'AAAA', notesNonce: 'AAAA', notesKeyVersion: 1 }).where(eq(patients.id, patient))],
  ])('interrompe antes de enviar quando um campo não abre: %s', async (label, corrupt) => {
    const patient = await newPatient(clinic.tenantId, `Paciente Corrompido ${label}`);
    const { ids } = await seedFull(clinic.tenantId, patient, professionalId, `corrompido ${randomUUID().slice(0, 8)}`);
    await corrupt(ids, patient);
    const reads = spyOn(storageModule, 'downloadObjectBytes');
    try {
      await expect(exportPatient(clinic.actor, patient)).rejects.toMatchObject({ status: 500, code: 'PATIENT_EXPORT_UNREADABLE_DATA' });
      // Pela rota, a tela recebe o motivo; o restante dos erros 500 continua genérico.
      const response = await app.request(`/api/patients/${patient}/export`, { headers: await signedIn(clinic.email) });
      expect([response.status, await response.json()]).toEqual([500, {
        code: 'PATIENT_EXPORT_UNREADABLE_DATA', error: 'Não foi possível ler um dado protegido deste paciente. A exportação não foi gerada.',
      }]);
      expect(reads).not.toHaveBeenCalled();
    } finally {
      reads.mockRestore();
    }
    expect(await auditOf(clinic.tenantId, patient)).toEqual([]);
  }, 60_000);

  it('só lê arquivos depois de encerrar a transação, sob demanda, e para quando o cliente cancela', async () => {
    const openTransactions: number[] = [];
    const real = storageModule.downloadObjectBytes;
    const reads = spyOn(storageModule, 'downloadObjectBytes').mockImplementation(async (key: string) => {
      const result = await getDatabase().execute(sql`select count(*)::int as total from pg_stat_activity where datname = current_database() and state like 'idle in transaction%'`);
      openTransactions.push((result.rows[0] as { total: number }).total);
      return real(key);
    });
    try {
      const result = (await exportPatient(clinic.actor, patientId))!;
      expect(reads).not.toHaveBeenCalled();
      const reader = result.stream.getReader();
      await reader.read();
      expect(reads).toHaveBeenCalledTimes(1);
      await reader.cancel();
      expect((await reader.read()).done).toBe(true);
      expect(reads).toHaveBeenCalledTimes(1);
      expect(openTransactions).toEqual([0]);
    } finally {
      reads.mockRestore();
    }
  });
});
