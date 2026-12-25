import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { ownsObjectKey } from './storage';
import { and, eq } from 'drizzle-orm';
import { app } from './app';
import {
  appliedDocuments, appliedDocumentRevisions, clinicSubscriptions, closeDatabase, contracts,
  contractVersions, documentCleanupJobs, followupContracts, followupItems,
  followupSnapshots, followups, getDatabase, migrateDatabase, patients,
  planVersionContracts, planVersionItems, planVersions, plans, procedures,
  signatureEvents, signatureEvidence, signatureOperations,
  signatureParticipants, signaturePreviewCandidates, signatureProcesses, signatureRevisions,
  signatureTokens, tenants, encryptValue, buildPatientAad
} from '@clinicare/db';
import {
  assertSafeIntegrationDatabase, cleanupIntegrationClinics, integration,
  integrationHeaders, provisionIntegrationClinic
} from './integration-support';
import { deleteObject, downloadObjectBytes, uploadObjectBytes } from './storage';
import { materializeAppliedDocumentResult, deleteAppliedDocument } from './clinical';
import { createHash, randomUUID } from 'node:crypto';
import { PDF } from '@libpdf/core';

let sessionHeaders: Record<string, string>;
const request = (path: string, init: RequestInit = {}) =>
  app.request(path, { ...init, headers: { ...sessionHeaders, ...(init.headers ?? {}) } });
const json = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { ...sessionHeaders },
  body: JSON.stringify(body)
});

const pngDataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

integration('Issue #23: Entregar assinatura manuscrita local do paciente', () => {
  const tenantId = crypto.randomUUID();
  const otherTenantId = crypto.randomUUID();
  let patientId: string;
  let followupId: string;
  let followupContractId: string;
  let patientToken: string;
  let patientParticipantId: string;
  let professionalParticipantId: string;
  let documentId: string;
  let baseRevisionId: string;
  let pdfBytes: Uint8Array;
  let pdfKey: string;
  let otherSessionHeaders: Record<string, string>;

  beforeAll(async () => {
    assertSafeIntegrationDatabase();
    await migrateDatabase();
    const db = getDatabase();
    await provisionIntegrationClinic(app, 'sig-flow', tenantId);
    await provisionIntegrationClinic(app, 'sig-flow-other', otherTenantId);
    await db.insert(clinicSubscriptions).values([
      { tenantId, planId: 'standard', status: 'active', startedAt: new Date() },
      { tenantId: otherTenantId, planId: 'standard', status: 'active', startedAt: new Date() },
    ]);
    sessionHeaders = integrationHeaders(tenantId);
    otherSessionHeaders = integrationHeaders(otherTenantId);

    patientId = crypto.randomUUID();
    const procedureId = crypto.randomUUID();
    const planId = crypto.randomUUID();
    const versionId = crypto.randomUUID();
    const contractId = crypto.randomUUID();
    const contractVersionId = crypto.randomUUID();

    const phoneEnc = encryptValue('11987654321', buildPatientAad(tenantId, patientId, 'phone', 1));
    await db.insert(patients).values({
      id: patientId,
      tenantId,
      fullName: 'Paciente Teste Fluxo',
      phoneCiphertext: phoneEnc.ciphertext,
      phoneNonce: phoneEnc.nonce,
      phoneKeyVersion: 1
    });

    await db.insert(procedures).values({
      id: procedureId,
      tenantId,
      name: 'Procedimento Assinatura',
      durationMinutes: 30,
      priceCents: 500,
      sessionSchema: { type: 'object', properties: {} }
    });

    await db.insert(plans).values({ id: planId, tenantId, name: 'Plano Assinatura Local' });
    await db.insert(planVersions).values({ id: versionId, tenantId, planId, version: 1, priceCents: 500 });
    await db.insert(planVersionItems).values({
      tenantId,
      planVersionId: versionId,
      procedureId,
      sessions: 1,
      procedureName: 'Procedimento Assinatura',
      durationMinutes: 30,
      priceCents: 500,
      sessionSchema: { type: 'object', properties: {} }
    });

    const doc = PDF.create();
    doc.addPage({ width: 612, height: 792 });
    pdfBytes = await doc.save();
    const pdfHash = createHash('sha256').update(pdfBytes).digest('hex');
    pdfKey = randomUUID();
    await uploadObjectBytes(pdfKey, pdfBytes);

    await db.insert(contracts).values({ id: contractId, tenantId, title: 'Contrato Assinatura Local', kind: 'standard' });
    await db.insert(contractVersions).values({
      id: contractVersionId,
      tenantId,
      contractId,
      version: 1,
      content: 'Termos protegidos',
      renderedPdfObjectKey: pdfKey,
      renderedPdfHash: pdfHash,
      renderedPdfSize: pdfBytes.byteLength,
      renderedPdfContentType: 'application/pdf'
    });
    await db.insert(planVersionContracts).values({
      tenantId,
      planVersionId: versionId,
      contractId,
      contractVersion: 1,
      title: 'Contrato Assinatura Local'
    });

    const createRes = await request('/api/followups', json({ patientId, offerType: 'plan', offerId: planId }));
    expect(createRes.status).toBe(201);
    const created = await createRes.json() as any;
    followupId = created.id;
    followupContractId = created.contracts[0].id;

    // Materializa o documento para o contrato aplicado
    const mat = await materializeAppliedDocumentResult(tenantId, followupContractId);
    if (!mat.document) throw new Error('Documento aplicado não materializado.');
    documentId = mat.document.id;

    const tokenGroup = Object.values(created.signatureTokens)[0] as any;
    patientToken = tokenGroup.patient.token;

    const participants = await db.select().from(signatureParticipants).where(eq(signatureParticipants.tenantId, tenantId));
    patientParticipantId = participants.find((p) => p.role === 'patient')!.id;
    professionalParticipantId = participants.find((p) => p.role === 'professional')!.id;
  });

  afterAll(async () => {
    const db = getDatabase();
    await db.delete(clinicSubscriptions).where(eq(clinicSubscriptions.tenantId, tenantId));
    await db.delete(clinicSubscriptions).where(eq(clinicSubscriptions.tenantId, otherTenantId));
    for (const table of [
      signatureEvidence, signatureEvents, signatureRevisions, signatureOperations,
      signaturePreviewCandidates, signatureTokens, signatureParticipants, signatureProcesses
    ]) {
      await db.delete(table as any).where(eq((table as any).tenantId, tenantId));
      await db.delete(table as any).where(eq((table as any).tenantId, otherTenantId));
    }
    if (documentId) {
      await deleteAppliedDocument(tenantId, documentId).catch(() => null);
    }
    if (pdfKey) await deleteObject(pdfKey).catch(() => null);
    for (const table of [
      documentCleanupJobs, followupContracts, followupItems, followupSnapshots,
      followups,
      planVersionContracts, planVersionItems, planVersions, plans,
      contractVersions, contracts, procedures, patients
    ]) {
      await db.delete(table as any).where(eq((table as any).tenantId, tenantId));
      await db.delete(table as any).where(eq((table as any).tenantId, otherTenantId));
    }
    await cleanupIntegrationClinics([tenantId, otherTenantId]);
    await closeDatabase();
  });

  it('exige os 4 últimos dígitos do telefone antes de liberar acesso ao contrato e PDF', async () => {
    const db = getDatabase();
    await db.update(clinicSubscriptions).set({ status: 'paused' }).where(eq(clinicSubscriptions.tenantId, tenantId));
    // Acesso inicial sem telefone retorna verification_required
    const unverified = await request(`/public/signatures/${patientToken}`);
    expect(unverified.status).toBe(200);
    const unverifiedBody = await unverified.json() as any;
    expect(unverifiedBody.status).toBe('verification_required');
    expect(unverifiedBody.phoneVerificationRequired).toBe(true);
    expect(unverifiedBody.canSign).toBe(false);

    // Tentativa com dígitos errados falha (403 ou 400)
    const wrongPhone = await request(`/public/signatures/${patientToken}/verify-phone`, json({ phoneLast4: '0000' }));
    expect([400, 403]).toContain(wrongPhone.status);

    // Tentativa com dígitos corretos (4321 de 11987654321) tem sucesso
    const validPhone = await request(`/public/signatures/${patientToken}/verify-phone`, json({ phoneLast4: '4321' }));
    expect(validPhone.status).toBe(200);

    // A autenticação de leitura permanece disponível enquanto a coleta está congelada.
    const read = await request(`/public/signatures/${patientToken}`);
    expect(read.status).toBe(200);
    const readBody = await read.json() as any;
    expect(readBody.contract.title).toBe('Contrato Assinatura Local');
    expect(readBody.document).toBeDefined();
    expect(readBody.document.id).toBe(documentId);
    baseRevisionId = readBody.document.revisionId;
    expect(baseRevisionId).toBeTruthy();

    // O PDF pode ser baixado pelo link público temporário
    const pdfRes = await request(`/public/signatures/${patientToken}/pdf`);
    expect(pdfRes.status).toBe(200);
    expect(pdfRes.headers.get('content-type')).toBe('application/pdf');
    const downloadedBytes = new Uint8Array(await pdfRes.arrayBuffer());
    expect(downloadedBytes.byteLength).toBe(pdfBytes.byteLength);
    expect(Array.from(downloadedBytes)).toEqual(Array.from(pdfBytes));
    await db.update(clinicSubscriptions).set({ status: 'active' }).where(eq(clinicSubscriptions.tenantId, tenantId));
  });

  it('confirma assinatura manuscrita, gera incremental update e mantém idempotência', async () => {
    const verified = await request(`/public/signatures/${patientToken}/verify-phone`, json({ phoneLast4: '4321' }));
    expect(verified.status).toBe(200);
    const current = await request(`/public/signatures/${patientToken}`);
    expect(current.status).toBe(200);
    baseRevisionId = ((await current.json()) as any).document.revisionId;
    const pausedToken = (await getDatabase().select().from(signatureTokens).where(eq(signatureTokens.participantId, patientParticipantId)))[0]!;
    const pausedRevision = (await getDatabase().select().from(appliedDocumentRevisions).where(eq(appliedDocumentRevisions.id, baseRevisionId)))[0]!;
    const pausedEvidence = await getDatabase().select().from(signatureEvidence).where(eq(signatureEvidence.participantId, patientParticipantId));
    const pausedEvents = await getDatabase().select().from(signatureEvents).where(eq(signatureEvents.participantId, patientParticipantId));
    await getDatabase().update(clinicSubscriptions).set({ status: 'paused' }).where(eq(clinicSubscriptions.tenantId, tenantId));
    const blockedPreview = await request(`/public/signatures/${patientToken}/preview`, json({ baseRevisionId, documentId, signaturePng: pngDataUrl, idempotencyKey: randomUUID(), placement: { pageIndex: 0, x: 0.1, y: 0.2, width: 0.25, height: 0.12 }, previewOnly: true }));
    expect(blockedPreview.status).toBe(403);
    const blockedConfirm = await request(`/public/signatures/${patientToken}/confirm`, json({ evidence: { documentId, baseRevisionId, signaturePng: pngDataUrl, placement: { pageIndex: 0, x: 0.1, y: 0.2, width: 0.25, height: 0.12 }, idempotencyKey: randomUUID(), confirmed: true, acceptanceText: 'Li e aceito' } }));
    expect(blockedConfirm.status).toBe(403);
    await getDatabase().update(clinicSubscriptions).set({ status: 'active' }).where(eq(clinicSubscriptions.tenantId, tenantId));
    const resumedToken = (await getDatabase().select().from(signatureTokens).where(eq(signatureTokens.participantId, patientParticipantId)))[0]!;
    const resumedRevision = (await getDatabase().select().from(appliedDocumentRevisions).where(eq(appliedDocumentRevisions.id, baseRevisionId)))[0]!;
    expect(resumedToken.expiresAt).toEqual(pausedToken.expiresAt);
    expect(resumedRevision).toEqual(pausedRevision);
    expect(resumedRevision.contentHash).toBe(pausedRevision.contentHash);
    expect(await getDatabase().select().from(signatureEvidence).where(eq(signatureEvidence.participantId, patientParticipantId))).toEqual(pausedEvidence);
    expect(await getDatabase().select().from(signatureEvents).where(eq(signatureEvents.participantId, patientParticipantId))).toEqual(pausedEvents);

    const otherPending = await app.request('/api/signature-pending', { headers: otherSessionHeaders });
    expect(otherPending.status).toBe(200);
    expect((await otherPending.json() as any[]).some((item) => item.patient?.id === patientId)).toBe(false);

    const idempotencyKey = randomUUID();
    const placement = { pageIndex: 0, x: 0.1, y: 0.2, width: 0.25, height: 0.12 };
    const browserIdentity = await app.request(`/api/signature-participants/${professionalParticipantId}/confirm`, { method: 'POST', body: JSON.stringify({ userId: 'attacker', evidence: { documentId, baseRevisionId, signaturePng: pngDataUrl, placement, idempotencyKey: randomUUID(), confirmed: true, acceptanceText: 'aceito' } }) });
    expect(browserIdentity.status).toBe(401);

    const payload = {
      baseRevisionId,
      documentId,
      signaturePng: pngDataUrl,
      idempotencyKey,
      confirmed: true,
      acceptanceText: 'Li e aceito os termos do contrato',
      placement,
      fingerprint: {
        version: 'fingerprintjs-oss-5',
        visitorId: 'vis-123',
        attributes: { userAgent: 'test-agent' },
        unavailableAttributes: []
      }
    };

    // Duas confirmações concorrentes da mesma revisão: uma vence e a outra
    // permanece como tentativa stale sem promover o HEAD. Cada tentativa gera
    // sua própria prévia com sua própria chave de idempotência, como faria um
    // cliente real antes de confirmar.
    const concurrentPayloads: Array<typeof payload & { previewHash: string }> = [];
    for (let attempt = 0; attempt < 2; attempt++) {
      const attemptPayload = { ...payload, idempotencyKey: randomUUID() };
      const previewResponse = await request(`/public/signatures/${patientToken}/preview`, json({ ...attemptPayload, previewOnly: true }));
      expect(previewResponse.status).toBe(200);
      const previewHash = previewResponse.headers.get('etag')!.replaceAll('"', '');
      concurrentPayloads.push({ ...attemptPayload, previewHash });
    }
    const concurrentResponses = await Promise.all(concurrentPayloads.map((evidence) => request(`/public/signatures/${patientToken}/confirm`, json({ evidence }))));
    expect(concurrentResponses.filter((response) => response.status === 200)).toHaveLength(1);
    expect(concurrentResponses.filter((response) => response.status === 409)).toHaveLength(1);
    const winnerIndex = concurrentResponses.findIndex((response) => response.status === 200);
    expect(winnerIndex).toBeGreaterThanOrEqual(0);
    const winnerPayload = concurrentPayloads[winnerIndex]!;

    // Repetição da tentativa vencedora com a mesma chave retorna sucesso idempotente.
    const retryRes = await request(`/public/signatures/${patientToken}/confirm`, json({ evidence: winnerPayload }));
    expect(retryRes.status).toBe(200);

    // Verifica que o participante foi marcado como signed
    const db = getDatabase();
    const participant = (await db.select().from(signatureParticipants).where(eq(signatureParticipants.id, patientParticipantId)))[0]!;
    expect(participant.status).toBe('signed');
    expect(participant.signedAt).not.toBeNull();

    // Verifica que uma nova revisão foi criada (versão 2) tendo como pai a versão 1
    const doc = (await db.select().from(appliedDocuments).where(eq(appliedDocuments.id, documentId)))[0]!;
    expect(doc.currentRevisionId).not.toBe(baseRevisionId);

    const rev2 = (await db.select().from(appliedDocumentRevisions).where(eq(appliedDocumentRevisions.id, doc.currentRevisionId!)))[0]!;
    expect(rev2.version).toBe(2);
    expect(rev2.parentRevisionId).toBe(baseRevisionId);
    expect(rev2.origin).toBe('local_handwritten');
    const baseBytes = await downloadObjectBytes((await db.select().from(appliedDocumentRevisions).where(eq(appliedDocumentRevisions.id, baseRevisionId)))[0]!.objectKey);
    const signedBytes = await downloadObjectBytes(rev2.objectKey);
    expect(Array.from(signedBytes.subarray(0, baseBytes.byteLength))).toEqual(Array.from(baseBytes));
    expect(rev2.contentHash).toBe(createHash('sha256').update(signedBytes).digest('hex'));
    const operations = await db.select().from(signatureOperations).where(eq(signatureOperations.tenantId, tenantId));
    expect(operations.filter((operation) => operation.status === 'confirmed')).toHaveLength(1);
    const staleOperation = operations.find((operation) => operation.status === 'stale')!;
    expect(staleOperation).toBeDefined();
    expect(staleOperation.candidateObjectKey).toBeTruthy();
    const signedKind = { tenantId, patientId, kind: 'contratos-assinados' } as const;
    for (const operation of operations) {
      expect(ownsObjectKey(signedKind, operation.candidateObjectKey)).toBe(true);
      if (operation.signatureImageObjectKey) expect(ownsObjectKey({ tenantId, patientId, kind: 'assinaturas' }, operation.signatureImageObjectKey)).toBe(true);
    }
    expect(operations.some((operation) => operation.signatureImageObjectKey)).toBe(true);
    expect(ownsObjectKey(signedKind, rev2.objectKey)).toBe(true);
    expect(staleOperation.candidateHash).toMatch(/^[0-9a-f]{64}$/);
    expect(staleOperation.candidateSize).toBeGreaterThan(0);
    expect(staleOperation.placement).toEqual(placement);
    expect(staleOperation.fingerprint).toBeTruthy();
    expect(operations.find((operation) => operation.status === 'confirmed')!.candidateHash).toBe(rev2.contentHash);

    // Issue #24: evidência técnica vinculada à tentativa e revisão corretas.
    const confirmedOperation = operations.find((operation) => operation.status === 'confirmed')!;
    const evidenceRows = await db.select().from(signatureEvidence).where(eq(signatureEvidence.tenantId, tenantId));
    const localEvidence = evidenceRows.find((row) => row.operationId === confirmedOperation.id)!;
    expect(localEvidence).toBeDefined();
    expect(localEvidence.participantId).toBe(patientParticipantId);
    expect(localEvidence.documentId).toBe(documentId);
    expect(localEvidence.documentRevisionId).toBe(rev2.id);
    expect(localEvidence.eventType).toBe('local_confirmation');
    expect(localEvidence.collectorVersion).toBe('fingerprintjs-oss-5');
    expect(localEvidence.normalizationVersion).toBe('v1');
    expect(localEvidence.digest).toMatch(/^[0-9a-f]{64}$/);
    expect(localEvidence.digest).toBe(confirmedOperation.fingerprintDigest);
    expect(localEvidence.normalizedRepresentation).toMatchObject({ visitorId: 'vis-123', attributes: { userAgent: 'test-agent' } });
    expect(localEvidence.observedAt).toBeInstanceOf(Date);
    // Sem proxy confiável no ambiente de teste, nenhum IP é observado.
    expect(localEvidence.observedIp).toBeNull();
    // O documento pertence ao contrato aplicado do acompanhamento.
    const evidenceDocument = (await db.select().from(appliedDocuments).where(eq(appliedDocuments.id, localEvidence.documentId)))[0]!;
    expect(evidenceDocument.followupContractId).toBeTruthy();

    // Nenhum dado de fingerprint vaza nas respostas públicas ou do painel.
    const winnerBody = JSON.stringify(await concurrentResponses[winnerIndex]!.clone().json());
    expect(winnerBody).not.toContain('vis-123');
    expect(winnerBody).not.toContain('userAgent');
    expect(winnerBody).not.toContain('test-agent');
    expect(winnerBody).not.toContain('fingerprint');
    expect(winnerBody).not.toContain('observedIp');
    const retryBody = JSON.stringify(await retryRes.clone().json());
    expect(retryBody).not.toContain('vis-123');
    expect(retryBody).not.toContain('fingerprint');
    const pendingBody = JSON.stringify(await (await request('/api/signature-pending')).json());
    expect(pendingBody).not.toContain('vis-123');
    expect(pendingBody).not.toContain('fingerprint');

    // Snapshot histórico do paciente não muda com edição posterior do cadastro.
    const renameRes = await request(`/api/patients/${patientId}`, { method: 'PUT', body: JSON.stringify({ fullName: 'Nome Alterado Depois' }) });
    expect(renameRes.status).toBe(200);
    const participantAfterRename = (await db.select().from(signatureParticipants).where(eq(signatureParticipants.id, patientParticipantId)))[0]!;
    expect((participantAfterRename.identitySnapshot as any).fullName).not.toBe('Nome Alterado Depois');

    // Concorrência / conflito: tentativa com baseRevisionId antiga resulta em STALE_DOCUMENT_REVISION (409).
    // A validação de revisão-base ocorre antes da checagem de correspondência de
    // prévia, então basta reutilizar um previewHash de uma prévia já consumida
    // junto com o baseRevisionId original, agora desatualizado.
    const stalePayload = {
      ...payload,
      previewHash: concurrentPayloads[0]!.previewHash,
      idempotencyKey: randomUUID()
    };
    const staleRes = await request(`/public/signatures/${patientToken}/confirm`, json({ evidence: stalePayload }));
    expect(staleRes.status).toBe(409);
    expect((await staleRes.json() as any).code).toBe('STALE_DOCUMENT_REVISION');
    const attempts = await db.select().from(signatureOperations).where(eq(signatureOperations.tenantId, tenantId));
    expect(attempts.filter((operation) => operation.status === 'stale')).toHaveLength(1);
  });
});
