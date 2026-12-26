import { afterAll, beforeAll, describe, expect, it, spyOn } from 'bun:test';
import { and, eq, sql } from 'drizzle-orm';
import { app } from './app';
import {
  appliedDocuments, appliedDocumentRevisions, authUsers, clinicSubscriptions, closeDatabase, contracts,
  contractVersions, documentCleanupJobs, followupContracts, followupItems,
  followupSnapshots, followups, getDatabase, migrateDatabase, patients,
  planVersionContracts, planVersionItems, planVersions, plans, procedures,
  signatureEvents, signatureEvidence, signatureOperations,
  signatureParticipants, signaturePreviewCandidates, signatureProcesses, signatureRevisions,
  signatureTokens, tenants, encryptValue, buildPatientAad, userTenantMemberships,
} from '@clinicare/db';
import { assertSafeIntegrationDatabase, cleanupIntegrationClinics, integration, integrationHeaders, provisionIntegrationClinic } from './integration-support';
import { deleteObject, uploadObjectBytes } from './storage';
import * as storageModule from './storage';
import { materializeAppliedDocumentResult, deleteAppliedDocument } from './clinical';
import { normalizeEvidence } from './signature-evidence';
import { createHash, randomUUID } from 'node:crypto';
import { PDF } from '@libpdf/core';

let sessionHeaders: Record<string, string>;
const request = (path: string, init: RequestInit = {}) => app.request(path, { ...init, headers: { ...sessionHeaders, ...(init.headers ?? {}) } });
const json = (body: unknown): RequestInit => ({ method: 'POST', headers: { ...sessionHeaders }, body: JSON.stringify(body) });

const pngDataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const placement = { pageIndex: 0, x: 0.1, y: 0.2, width: 0.25, height: 0.12 };

integration('PostgreSQL signatures API', () => {
  const tenantId = crypto.randomUUID();
  const otherTenantId = crypto.randomUUID();
  let patientId: string;
  let followupId: string;
  let patientTokens: string[];
  let patientParticipantIds: string[];
  let professionalParticipantId: string;
  let documentIds: string[];
  let pdfBytesList: Uint8Array[];
  let tokenByProcess: Record<string, { patient: string; professional: string }>;
  let documentByContract: Record<string, string>;
  let pdfKeys: string[];
  let otherSessionHeaders: Record<string, string>;

  beforeAll(async () => {
    assertSafeIntegrationDatabase();
    await migrateDatabase();
    const db = getDatabase();
    await provisionIntegrationClinic(app, 'signatures', tenantId);
    await provisionIntegrationClinic(app, 'signatures-other', otherTenantId);
    await getDatabase().insert(clinicSubscriptions).values([
      { tenantId, planId: 'standard', status: 'active', startedAt: new Date() },
      { tenantId: otherTenantId, planId: 'standard', status: 'active', startedAt: new Date() },
    ]);
    sessionHeaders = integrationHeaders(tenantId);
    otherSessionHeaders = integrationHeaders(otherTenantId);

    patientId = crypto.randomUUID();
    const procedureId = crypto.randomUUID();
    const planId = crypto.randomUUID();
    const versionId = crypto.randomUUID();
    const phoneEnc = encryptValue('11987654321', buildPatientAad(tenantId, patientId, 'phone', 1));
    await db.insert(patients).values({
      id: patientId, tenantId, fullName: 'Paciente assinatura',
      phoneCiphertext: phoneEnc.ciphertext, phoneNonce: phoneEnc.nonce, phoneKeyVersion: 1,
    });
    await db.insert(procedures).values({ id: procedureId, tenantId, name: 'Procedimento assinatura', durationMinutes: 30, priceCents: 100, sessionSchema: { type: 'object', properties: {} } });
    await db.insert(plans).values({ id: planId, tenantId, name: 'Plano assinatura' });
    await db.insert(planVersions).values({ id: versionId, tenantId, planId, version: 1, priceCents: 100 });
    await db.insert(planVersionItems).values({ tenantId, planVersionId: versionId, procedureId, sessions: 1, procedureName: 'Procedimento assinatura', durationMinutes: 30, priceCents: 100, sessionSchema: { type: 'object', properties: {} } });

    pdfBytesList = [];
    pdfKeys = [];
    const contractRows = [1, 2].map(() => ({ id: crypto.randomUUID(), versionId: crypto.randomUUID() }));
    for (const [index, row] of contractRows.entries()) {
      const doc = PDF.create();
      doc.addPage({ width: 612, height: 792 });
      const pdfBytes = await doc.save();
      const pdfHash = createHash('sha256').update(pdfBytes).digest('hex');
      const pdfKey = randomUUID();
      await uploadObjectBytes(pdfKey, pdfBytes);
      pdfBytesList.push(pdfBytes);
      pdfKeys.push(pdfKey);
      await db.insert(contracts).values({ id: row.id, tenantId, title: `Contrato obrigatório ${index + 1}`, kind: 'standard' });
      await db.insert(contractVersions).values({ id: row.versionId, tenantId, contractId: row.id, version: 1, content: `Conteúdo protegido ${index + 1}`, renderedPdfObjectKey: pdfKey, renderedPdfHash: pdfHash, renderedPdfSize: pdfBytes.byteLength, renderedPdfContentType: 'application/pdf' });
      await db.insert(planVersionContracts).values({ tenantId, planVersionId: versionId, contractId: row.id, contractVersion: 1, title: `Contrato obrigatório ${index + 1}` });
    }

    const response = await request('/api/followups', json({ patientId, offerType: 'plan', offerId: planId }));
    expect(response.status).toBe(201);
    const created = await response.json() as any;
    followupId = created.id;
    const tokenEntries = Object.entries(created.signatureTokens) as Array<[string, any]>;
    tokenByProcess = {};
    for (const [processId, group] of tokenEntries) {
      tokenByProcess[processId] = { patient: group.patient.token, professional: group.professional.token };
    }

    documentIds = [];
    documentByContract = {};
    for (const contractRow of created.contracts as any[]) {
      const mat = await materializeAppliedDocumentResult(tenantId, contractRow.id);
      if (!mat.document) throw new Error('Documento aplicado não materializado.');
      documentIds.push(mat.document.id);
      documentByContract[contractRow.id] = mat.document.id;
    }

    const processes = await db.select().from(signatureProcesses).where(eq(signatureProcesses.tenantId, tenantId));
    expect(processes).toHaveLength(2);

    const participants = await db.select().from(signatureParticipants).where(eq(signatureParticipants.tenantId, tenantId));
    // Nem o JSON da resposta nem o banco garantem ordem: as três listas saem do mesmo processo, índice a índice.
    const processIds = processes.map((process) => process.id);
    patientTokens = processIds.map((processId) => tokenByProcess[processId]!.patient);
    documentIds = processIds.map((processId) => documentByContract[processes.find((process) => process.id === processId)!.followupContractId]!);
    patientParticipantIds = processIds.map((processId) => participants.find((participant) => participant.processId === processId && participant.role === 'patient')!.id);
    professionalParticipantId = participants.find((participant) => participant.role === 'professional')!.id;
    expect(patientParticipantIds).toHaveLength(2);
    expect(new Set(patientParticipantIds).size).toBe(2);
    expect(professionalParticipantId).toBeTruthy();
  });

  afterAll(async () => {
    const db = getDatabase();
    await db.delete(clinicSubscriptions).where(eq(clinicSubscriptions.tenantId, tenantId));
    await db.delete(clinicSubscriptions).where(eq(clinicSubscriptions.tenantId, otherTenantId));
    for (const table of [
      signatureEvidence, signatureEvents, signatureRevisions, signatureOperations,
      signaturePreviewCandidates, signatureTokens, signatureParticipants, signatureProcesses,
    ]) {
      await db.delete(table as any).where(eq((table as any).tenantId, tenantId));
      await db.delete(table as any).where(eq((table as any).tenantId, otherTenantId));
    }
    for (const documentId of documentIds ?? []) {
      await deleteAppliedDocument(tenantId, documentId).catch(() => null);
    }
    for (const pdfKey of pdfKeys ?? []) {
      await deleteObject(pdfKey).catch(() => null);
    }
    for (const table of [
      documentCleanupJobs, followupContracts, followupItems, followupSnapshots,
      followups, planVersionContracts, planVersionItems, planVersions, plans,
      contractVersions, contracts, procedures, patients,
    ]) {
      await db.delete(table as any).where(eq((table as any).tenantId, tenantId));
      await db.delete(table as any).where(eq((table as any).tenantId, otherTenantId));
    }
    await cleanupIntegrationClinics([tenantId, otherTenantId]);
    await closeDatabase();
  });

  it('reads encrypted applied content and keeps plaintext/token hashes out of storage', async () => {
    const verify = await request(`/public/signatures/${patientTokens[0]}/verify-phone`, json({ phoneLast4: '4321' }));
    expect(verify.status).toBe(200);
    const read = await request(`/public/signatures/${patientTokens[0]}`);
    expect(read.status).toBe(200);
    const body = await read.json() as any;
    expect(['Conteúdo protegido 1', 'Conteúdo protegido 2']).toContain(body.contract.content);
    expect(JSON.stringify(body)).not.toContain('content_ciphertext');
    const db = getDatabase();
    const applied = await db.select().from(followupContracts).where(eq(followupContracts.tenantId, tenantId));
    expect(applied).toHaveLength(2);
    expect(applied.every((contract) => !!contract.contentCiphertext && !('contentSnapshot' in contract))).toBe(true);
    const storedTokens = await db.select().from(signatureTokens).where(eq(signatureTokens.tenantId, tenantId));
    expect(storedTokens.every((row) => row.tokenHash.length === 64 && !patientTokens.includes(row.tokenHash))).toBe(true);
    expect(storedTokens.filter((row) => row.participantId === patientParticipantIds[0]).map((row) => row.tokenHash)).toContain(createHash('sha256').update(patientTokens[0]!).digest('hex'));
    const revisions = await db.select().from(signatureRevisions).where(eq(signatureRevisions.tenantId, tenantId));
    expect(revisions).toHaveLength(0);
  });

  it('blocks public document links while the tenant is inactive and restores only unexpired links', async () => {
    const db = getDatabase();
    const usableToken = patientTokens[1]!;
    const expiredToken = patientTokens[0]!;
    const expiredTokenHash = createHash('sha256').update(expiredToken).digest('hex');
    const [expiredRow] = await db.select().from(signatureTokens).where(eq(signatureTokens.tokenHash, expiredTokenHash));
    const originalExpiry = expiredRow!.expiresAt;
    const publicRequest = (path: string, init: RequestInit = {}) => app.request(path, init);
    const document = (await db.select().from(appliedDocuments).where(eq(appliedDocuments.id, documentIds[1]!)))[0]!;
    await db.update(signatureTokens).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(signatureTokens.id, expiredRow!.id));
    await db.update(tenants).set({ active: false }).where(eq(tenants.id, tenantId));
    try {
      const blockedRead = await publicRequest(`/public/signatures/${usableToken}`);
      expect(blockedRead.status).toBe(404);
      const blockedBody = await blockedRead.text();
      expect(blockedBody).not.toContain('Paciente assinatura');
      expect(blockedBody).not.toContain('Conteúdo protegido');
      expect((await publicRequest(`/public/signatures/${usableToken}/verify-phone`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ phoneLast4: '4321' }),
      })).status).toBe(404);
      expect((await publicRequest(`/public/signatures/${usableToken}/pdf`)).status).toBe(404);
      expect((await publicRequest(`/public/signatures/${usableToken}/history`)).status).toBe(404);
      expect((await publicRequest(`/public/signatures/${usableToken}/revisions/${document.currentRevisionId}/pdf`)).status).toBe(404);
      expect((await publicRequest(`/public/signatures/${usableToken}/preview`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          documentId: document.id,
          baseRevisionId: document.currentRevisionId,
          signaturePng: pngDataUrl,
          idempotencyKey: randomUUID(),
          placement,
          previewOnly: true,
        }),
      })).status).toBe(404);
      expect((await publicRequest(`/public/signatures/${usableToken}/confirm`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ evidence: {
          documentId: document.id,
          baseRevisionId: document.currentRevisionId,
          signaturePng: pngDataUrl,
          idempotencyKey: randomUUID(),
          placement,
          previewHash: 'a'.repeat(64),
          confirmed: true,
          acceptanceText: 'Li e aceito.',
        } }),
      })).status).toBe(404);

      await db.update(tenants).set({ active: true }).where(eq(tenants.id, tenantId));
      expect((await publicRequest(`/public/signatures/${expiredToken}`)).status).toBe(404);
      expect((await publicRequest(`/public/signatures/${usableToken}`)).status).toBe(200);
      expect((await publicRequest(`/public/signatures/${usableToken}/verify-phone`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ phoneLast4: '4321' }),
      })).status).toBe(200);
      const restoredRead = await publicRequest(`/public/signatures/${usableToken}`);
      expect(restoredRead.status).toBe(200);
      expect(await restoredRead.json()).toMatchObject({ contract: { content: expect.stringContaining('Conteúdo protegido') } });
    } finally {
      await db.update(tenants).set({ active: true }).where(eq(tenants.id, tenantId));
      await db.update(signatureTokens).set({ expiresAt: originalExpiry }).where(eq(signatureTokens.id, expiredRow!.id));
    }
  });

  it('refreshes atomically and invalidates the old token', async () => {
    const refresh = await request(`/api/signature-participants/${patientParticipantIds[0]}/refresh`, json({}));
    expect(refresh.status).toBe(200);
    const refreshed = await refresh.json() as any;
    expect(refreshed.token).not.toBe(patientTokens[0]);
    expect((await request(`/public/signatures/${patientTokens[0]}`)).status).toBe(404);
    patientTokens[0] = refreshed.token;
    // Mantém o mapa por processo sincronizado com o token renovado.
    const db = getDatabase();
    const refreshedParticipant = (await db.select().from(signatureParticipants).where(and(eq(signatureParticipants.tenantId, tenantId), eq(signatureParticipants.id, patientParticipantIds[0]))))[0]!;
    tokenByProcess[refreshedParticipant.processId]!.patient = refreshed.token;
  });

  it('allows pending professional signatures without blocking, activates after every patient contract, and deduplicates concurrent confirmation', async () => {
    const db = getDatabase();
    const sessionUser = (await db.select({ user: authUsers }).from(authUsers)
      .innerJoin(userTenantMemberships, eq(userTenantMemberships.userId, authUsers.id))
      .where(eq(userTenantMemberships.tenantId, tenantId)))[0]!.user;
    const tenantName = (await db.select().from(tenants).where(eq(tenants.id, tenantId)))[0]!.name;
    const processes = await db.select().from(signatureProcesses).where(eq(signatureProcesses.tenantId, tenantId));
    expect(processes).toHaveLength(2);
    const allParticipants = await db.select().from(signatureParticipants).where(eq(signatureParticipants.tenantId, tenantId));
    const participantOf = (processId: string, role: 'patient' | 'professional') =>
      allParticipants.find((p) => p.processId === processId && p.role === role)!;
    const [processA, processB] = processes as [typeof processes[number], typeof processes[number]];
    const proA = participantOf(processA!.id, 'professional');
    const patA = participantOf(processA!.id, 'patient');
    const proB = participantOf(processB!.id, 'professional');
    const patB = participantOf(processB!.id, 'patient');
    expect(new Set([proA.id, patA.id, proB.id, patB.id]).size).toBe(4);

    const pending = await request('/api/signature-pending');
    expect(pending.status).toBe(200);
    const pendingRows = await pending.json() as any[];
    expect(pendingRows.filter((row) => row.role === 'patient' && row.blocking)).toHaveLength(2);
    expect(pendingRows.filter((row) => row.role === 'professional' && !row.blocking)).toHaveLength(2);

    // Isolamento: sessão de outro tenant não enxerga nem opera o participante.
    expect((await app.request(`/api/signature-participants/${proA!.id}/pdf`, { headers: otherSessionHeaders })).status).toBe(404);
    expect((await app.request(`/api/signature-participants/${proA!.id}/confirm`, { method: 'POST', headers: otherSessionHeaders, body: JSON.stringify({ evidence: { documentId: documentByContract[processA!.followupContractId], baseRevisionId: '00000000-0000-4000-8000-000000000000', signaturePng: pngDataUrl, placement, idempotencyKey: randomUUID(), confirmed: true, acceptanceText: 'aceito' } }) })).status).toBe(404);
    // Representante não opera por link público: somente painel autenticado.
    expect((await request(`/public/signatures/${tokenByProcess[processB!.id]!.professional}`)).status).toBe(403);

    const currentDocumentFor = async (participantId: string) => {
      const participant = (await db.select().from(signatureParticipants).where(and(eq(signatureParticipants.tenantId, tenantId), eq(signatureParticipants.id, participantId))))[0]!;
      const process = (await db.select().from(signatureProcesses).where(and(eq(signatureProcesses.tenantId, tenantId), eq(signatureProcesses.id, participant.processId))))[0]!;
      const row = (await db.select({ document: appliedDocuments, revision: appliedDocumentRevisions }).from(appliedDocuments).innerJoin(appliedDocumentRevisions, and(eq(appliedDocumentRevisions.tenantId, appliedDocuments.tenantId), eq(appliedDocumentRevisions.id, appliedDocuments.currentRevisionId))).where(and(eq(appliedDocuments.tenantId, tenantId), eq(appliedDocuments.followupContractId, process.followupContractId))))[0]!;
      return { documentId: row.document.id, baseRevisionId: row.revision.id };
    };
    const representativeConfirmationBody = async (participantId: string, evidenceExtra: Record<string, unknown> = {}) => {
      const pdfRead = await request(`/api/signature-participants/${participantId}/pdf`);
      expect(pdfRead.status).toBe(200);
      const { documentId, baseRevisionId } = await currentDocumentFor(participantId);
      const idempotencyKey = randomUUID();
      const previewPayload = { documentId, baseRevisionId, signaturePng: pngDataUrl, placement, idempotencyKey, fingerprint: { visitorId: 'vis-clinic', version: 'fingerprintjs-oss-5' }, previewOnly: true };
      const previewResponse = await request(`/api/signature-participants/${participantId}/preview`, json(previewPayload));
      expect(previewResponse.status).toBe(200);
      const previewHash = previewResponse.headers.get('etag')!.replaceAll('"', '');
      return { evidence: {
        documentId, baseRevisionId, signaturePng: pngDataUrl, placement,
        idempotencyKey, previewHash, fingerprint: { visitorId: 'vis-clinic', version: 'fingerprintjs-oss-5' },
        confirmed: true, acceptanceText: 'aceito pelo representante',
        ...evidenceExtra,
      } };
    };

    // Ordem livre (Issue #25): o representante do contrato A assina ANTES de
    // qualquer paciente, com um userId falso no corpo que deve ser ignorado.
    // A identidade vem exclusivamente da sessão autenticada.
    const proADocument = await currentDocumentFor(proA!.id);
    const proAIdempotencyKey = randomUUID();
    const proAFingerprint = { visitorId: 'vis-clinic', version: 'fingerprintjs-oss-5' };
    const proAPreview = await request(`/api/signature-participants/${proA!.id}/preview`, json({
      ...proADocument, signaturePng: pngDataUrl, placement, idempotencyKey: proAIdempotencyKey,
      fingerprint: proAFingerprint, previewOnly: true,
    }));
    expect(proAPreview.status).toBe(200);
    const proAPreviewHash = proAPreview.headers.get('etag')!.replaceAll('"', '');
    const proAConfirmationBody = { evidence: {
      ...proADocument, signaturePng: pngDataUrl, placement, idempotencyKey: proAIdempotencyKey,
      previewHash: proAPreviewHash, fingerprint: proAFingerprint,
      confirmed: true, acceptanceText: 'aceito pelo representante', userId: 'attacker',
    } };
    await db.execute(sql.raw(`CREATE OR REPLACE FUNCTION clinicare_test_force_signature_head_cas_miss() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.current_revision_id IS DISTINCT FROM OLD.current_revision_id THEN RETURN NULL; END IF;
        RETURN NEW;
      END;
    $$`));
    await db.execute(sql.raw('DROP TRIGGER IF EXISTS clinicare_test_force_signature_head_cas_miss ON applied_documents'));
    await db.execute(sql.raw(`CREATE TRIGGER clinicare_test_force_signature_head_cas_miss
      BEFORE UPDATE OF current_revision_id ON applied_documents
      FOR EACH ROW WHEN (OLD.id = '${proADocument.documentId}'::uuid)
      EXECUTE FUNCTION clinicare_test_force_signature_head_cas_miss()`));
    let casMissResponse: Response;
    try {
      casMissResponse = await request(`/api/signature-participants/${proA!.id}/confirm`, json(proAConfirmationBody));
    } finally {
      await db.execute(sql.raw('DROP TRIGGER IF EXISTS clinicare_test_force_signature_head_cas_miss ON applied_documents'));
      await db.execute(sql.raw('DROP FUNCTION IF EXISTS clinicare_test_force_signature_head_cas_miss()'));
    }
    expect(casMissResponse!.status).toBe(409);
    const casMissBody = await casMissResponse!.json() as any;
    const currentRevision = (await db.select().from(appliedDocumentRevisions).where(eq(appliedDocumentRevisions.id, proADocument.baseRevisionId)))[0]!;
    expect(casMissBody).toMatchObject({
      code: 'STALE_DOCUMENT_REVISION',
      currentRevisionId: proADocument.baseRevisionId,
      currentVersion: currentRevision.version,
    });
    const proAConfirm = await request(`/api/signature-participants/${proA!.id}/confirm`, json(proAConfirmationBody));
    expect(proAConfirm.status).toBe(200);
    expect((await proAConfirm.json() as any).processCompleted).toBe(false);
    expect((await (await request(`/api/followups/${followupId}`)).json()).status).toBe('idle');
    const proAOperation = (await db.select().from(signatureOperations).where(and(eq(signatureOperations.tenantId, tenantId), eq(signatureOperations.participantId, proA!.id))))[0]!;
    expect(proAOperation.identitySnapshot).toEqual({
      role: 'professional',
      userId: sessionUser.id,
      name: sessionUser.name,
      email: sessionUser.email,
      tenantId,
      clinic: tenantName,
    });

    const tokenA = tokenByProcess[processA!.id]!.patient;
    const firstVerify = await request(`/public/signatures/${tokenA}/verify-phone`, json({ phoneLast4: '4321' }));
    expect(firstVerify.status).toBe(200);
    const firstRead = await request(`/public/signatures/${tokenA}`);
    const firstDocument = ((await firstRead.json()) as any).document;

    // Duas tentativas concorrentes de confirmação da mesma revisão: cada uma gera
    // sua própria prévia com sua própria chave de idempotência; uma vence.
    const firstAttempts: Array<{ idempotencyKey: string; previewHash: string }> = [];
    for (let attempt = 0; attempt < 2; attempt++) {
      const idempotencyKey = randomUUID();
      const previewPayload = { documentId: firstDocument.id, baseRevisionId: firstDocument.revisionId, signaturePng: pngDataUrl, placement, idempotencyKey, fingerprint: { visitorId: 'vis-1', version: 'fingerprintjs-oss-5' }, previewOnly: true };
      const previewResponse = await request(`/public/signatures/${tokenA}/preview`, json(previewPayload));
      expect(previewResponse.status).toBe(200);
      firstAttempts.push({ idempotencyKey, previewHash: previewResponse.headers.get('etag')!.replaceAll('"', '') });
    }
    const firstConfirmations = await Promise.all(firstAttempts.map(({ idempotencyKey, previewHash }) =>
      request(`/public/signatures/${tokenA}/confirm`, json({ evidence: {
        documentId: firstDocument.id, baseRevisionId: firstDocument.revisionId, signaturePng: pngDataUrl, placement,
        idempotencyKey, previewHash, fingerprint: { visitorId: 'vis-1', version: 'fingerprintjs-oss-5' },
        confirmed: true, acceptanceText: 'aceito',
      } }))));
    expect(firstConfirmations.filter((response) => response.status === 200)).toHaveLength(1);
    expect(firstConfirmations.filter((response) => response.status === 409)).toHaveLength(1);
    const staleConfirmation = firstConfirmations.find((response) => response.status === 409)!;
    const staleBody = await staleConfirmation.json() as any;
    const promotedDocument = (await db.select().from(appliedDocuments).where(eq(appliedDocuments.id, firstDocument.id)))[0]!;
    expect(staleBody).toMatchObject({ code: 'STALE_DOCUMENT_REVISION', currentRevisionId: promotedDocument.currentRevisionId });
    expect((await (await request(`/api/followups/${followupId}`)).json()).status).toBe('idle');

    const tokenB = tokenByProcess[processB!.id]!.patient;
    const secondVerify = await request(`/public/signatures/${tokenB}/verify-phone`, json({ phoneLast4: '4321' }));
    expect(secondVerify.status).toBe(200);
    const secondRead = await request(`/public/signatures/${tokenB}`);
    const secondDocument = ((await secondRead.json()) as any).document;
    const secondIdempotencyKey = randomUUID();
    // Sem fingerprint (navegador com coleta bloqueada): a assinatura não pode
    // ser bloqueada por indisponibilidade de atributos (Issue #24).
    const secondPreviewPayload = { documentId: secondDocument.id, baseRevisionId: secondDocument.revisionId, signaturePng: pngDataUrl, placement, idempotencyKey: secondIdempotencyKey, previewOnly: true };
    const secondPreview = await request(`/public/signatures/${tokenB}/preview`, json(secondPreviewPayload));
    expect(secondPreview.status).toBe(200);
    const secondPreviewHash = secondPreview.headers.get('etag')!.replaceAll('"', '');
    const persistedPreview = (await db.select().from(signaturePreviewCandidates).where(and(
      eq(signaturePreviewCandidates.tenantId, tenantId),
      eq(signaturePreviewCandidates.participantId, patB!.id),
      eq(signaturePreviewCandidates.idempotencyKey, secondIdempotencyKey),
    )))[0]!;
    expect(persistedPreview).toMatchObject({
      documentId: secondDocument.id,
      baseRevisionId: secondDocument.revisionId,
      contentHash: secondPreviewHash,
      signatureImageHash: createHash('sha256').update(Buffer.from(pngDataUrl.slice('data:image/png;base64,'.length), 'base64')).digest('hex'),
      fingerprint: { unavailable: true },
      fingerprintDigest: normalizeEvidence({ unavailable: true }).digest,
    });
    const repeatedPreview = await request(`/public/signatures/${tokenB}/preview`, json(secondPreviewPayload));
    expect(repeatedPreview.status).toBe(200);
    expect(repeatedPreview.headers.get('etag')).toBe(secondPreview.headers.get('etag'));
    const reusedPreviewKey = await request(`/public/signatures/${tokenB}/preview`, json({
      ...secondPreviewPayload,
      fingerprint: { visitorId: 'tampered', version: 'fingerprintjs-oss-5' },
    }));
    expect(reusedPreviewKey.status).toBe(409);
    expect(await reusedPreviewKey.json()).toMatchObject({ code: 'IDEMPOTENCY_KEY_REUSED' });
    const mismatchedPreview = await request(`/public/signatures/${tokenB}/confirm`, json({ evidence: {
      documentId: secondDocument.id, baseRevisionId: secondDocument.revisionId, signaturePng: pngDataUrl, placement,
      idempotencyKey: secondIdempotencyKey, previewHash: secondPreviewHash,
      fingerprint: { visitorId: 'tampered', version: 'fingerprintjs-oss-5' },
      confirmed: true, acceptanceText: 'aceito',
    } }));
    expect(mismatchedPreview.status).toBe(409);
    expect(await mismatchedPreview.json()).toMatchObject({ code: 'SIGNATURE_PREVIEW_MISMATCH' });
    const second = await request(`/public/signatures/${tokenB}/confirm`, json({ evidence: {
      documentId: secondDocument.id, baseRevisionId: secondDocument.revisionId, signaturePng: pngDataUrl, placement,
      idempotencyKey: secondIdempotencyKey, previewHash: secondPreviewHash,
      confirmed: true, acceptanceText: 'aceito',
    } }));
    expect(second.status).toBe(200);
    const idempotentConfirmReplay = await request(`/public/signatures/${tokenB}/confirm`, json({ evidence: {
      documentId: secondDocument.id, baseRevisionId: secondDocument.revisionId, signaturePng: pngDataUrl, placement,
      idempotencyKey: secondIdempotencyKey, previewHash: secondPreviewHash,
      confirmed: true, acceptanceText: 'aceito',
    } }));
    expect(idempotentConfirmReplay.status).toBe(200);
    const differentConfirmRequest = await request(`/public/signatures/${tokenB}/confirm`, json({ evidence: {
      documentId: secondDocument.id, baseRevisionId: secondDocument.revisionId, signaturePng: pngDataUrl, placement,
      idempotencyKey: randomUUID(), previewHash: secondPreviewHash,
      confirmed: true, acceptanceText: 'aceito',
    } }));
    expect(differentConfirmRequest.status).toBe(409);
    const secondBody = await second.json() as any;
    expect(secondBody.activated).toBe(true);
    // O processo do contrato B só conclui quando o representante também confirmar.
    expect(secondBody.processCompleted).toBe(false);
    const followup = await (await request(`/api/followups/${followupId}`)).json() as any;
    expect(followup.status).toBe('active');

    // Representante do contrato B confirma por último, pelo painel autenticado.
    const professionalBody = await representativeConfirmationBody(proB!.id);
    // Both calls reuse the same stored preview. Hold the second at its real
    // image upload until the first has completed the process, forcing the race
    // between preparation and the operation-insert lock without timing sleeps.
    const bothUploaded = Promise.withResolvers<void>();
    const releaseReplay = Promise.withResolvers<void>();
    const originalUpload = storageModule.uploadObjectBytes;
    let imageUploads = 0;
    const uploadSpy = spyOn(storageModule, 'uploadObjectBytes').mockImplementation(async (key, bytes, contentType) => {
      await originalUpload(key, bytes, contentType);
      if (contentType !== 'image/png') return;
      imageUploads++;
      if (imageUploads === 1) await bothUploaded.promise;
      else if (imageUploads === 2) {
        bothUploaded.resolve();
        await releaseReplay.promise;
      }
    });
    const confirmRepresentative = () => request(`/api/signature-participants/${proB!.id}/confirm`, json(professionalBody));
    const professionalRequests = [confirmRepresentative(), confirmRepresentative()];
    let professionalConfirmations: Response[];
    try {
      await Promise.race(professionalRequests);
      releaseReplay.resolve();
      professionalConfirmations = await Promise.all(professionalRequests);
    } finally {
      bothUploaded.resolve();
      releaseReplay.resolve();
      await Promise.allSettled(professionalRequests);
      uploadSpy.mockRestore();
    }
    const finalPdf = await request(`/api/signature-participants/${proB!.id}/pdf`);
    expect(finalPdf.status).toBe(200);
    expect(createHash('sha256').update(new Uint8Array(await finalPdf.arrayBuffer())).digest('hex')).toBe(professionalBody.evidence.previewHash);
    expect(professionalConfirmations.map((response) => response.status)).toEqual([200, 200]);
    for (const response of professionalConfirmations) {
      expect((await response.json() as any).processCompleted).toBe(true);
    }
    expect((await confirmRepresentative()).status).toBe(200);
    const changedReplay = await request(`/api/signature-participants/${proB!.id}/confirm`, json({
      evidence: { ...professionalBody.evidence, acceptanceText: 'conteúdo diferente' },
    }));
    expect(changedReplay.status).toBe(409);
    expect((await changedReplay.json() as { error: string }).error).toBe('IDEMPOTENCY_KEY_REUSED');
    const newAttemptAfterCompletion = await request(`/api/signature-participants/${proB!.id}/confirm`, json({
      evidence: { ...professionalBody.evidence, idempotencyKey: randomUUID() },
    }));
    expect(newAttemptAfterCompletion.status).toBe(409);

    const revisions = await db.select().from(signatureRevisions).where(eq(signatureRevisions.tenantId, tenantId));
    const events = await db.select().from(signatureEvents).where(eq(signatureEvents.tenantId, tenantId));
    expect(revisions).toHaveLength(4);
    expect(events.filter((event) => event.type === 'signed')).toHaveLength(4);
    expect(revisions.every((revision) => !!revision.evidenceCiphertext)).toBe(true);

    // Issue #24: confirmação sem fingerprint gera evidência marcada como
    // indisponível, vinculada à operação, sem inventar valores.
    const allEvidence = await db.select().from(signatureEvidence).where(eq(signatureEvidence.tenantId, tenantId));
    const unavailableEvidence = allEvidence.find((row) => row.participantId === patB!.id)!;
    expect(unavailableEvidence).toBeDefined();
    expect(unavailableEvidence.collectorVersion).toBe('fingerprintjs-oss-5');
    expect(unavailableEvidence.digest).toMatch(/^[0-9a-f]{64}$/);
    expect(unavailableEvidence.attributes).toEqual({});
    expect(unavailableEvidence.unavailableAttributes).toEqual([]);
    // Nenhum visitorId foi inventado para a coleta ausente.
    expect((unavailableEvidence.normalizedRepresentation as any).visitorId).toBeUndefined();

    // Issue #25: fingerprint do representante persistido com snapshot da sessão.
    const professionalEvidence = allEvidence.filter((row) => row.eventType === 'professional_confirmation');
    expect(professionalEvidence).toHaveLength(2);
    for (const row of professionalEvidence) {
      expect(row.collectorVersion).toBe('fingerprintjs-oss-5');
      expect(row.digest).toMatch(/^[0-9a-f]{64}$/);
      expect(row.observedAt).toBeInstanceOf(Date);
    }
    const proBOperation = (await db.select().from(signatureOperations).where(and(eq(signatureOperations.tenantId, tenantId), eq(signatureOperations.participantId, proB!.id))))[0]!;
    expect(proBOperation.identitySnapshot).toEqual({
      role: 'professional',
      userId: sessionUser.id,
      name: sessionUser.name,
      email: sessionUser.email,
      tenantId,
      clinic: tenantName,
    });
  });

  it('returns a revision conflict when patient and representative confirmations overlap', async () => {
    const db = getDatabase();
    const racePatientId = randomUUID();
    const phone = encryptValue('11987654321', buildPatientAad(tenantId, racePatientId, 'phone', 1));
    await db.insert(patients).values({
      id: racePatientId, tenantId, fullName: 'Paciente concorrência',
      phoneCiphertext: phone.ciphertext, phoneNonce: phone.nonce, phoneKeyVersion: 1,
    });
    const plan = (await db.select().from(plans).where(eq(plans.tenantId, tenantId)))[0]!;
    const createdResponse = await request('/api/followups', json({ patientId: racePatientId, offerType: 'plan', offerId: plan.id }));
    expect(createdResponse.status).toBe(201);
    const created = await createdResponse.json() as {
      contracts: Array<{ id: string }>;
      signatureTokens: Record<string, { patient: { token: string } }>;
    };
    for (const contract of created.contracts) {
      const materialized = await materializeAppliedDocumentResult(tenantId, contract.id);
      documentIds.push(materialized.document!.id);
    }
    const [processId, tokens] = Object.entries(created.signatureTokens)[0]!;
    const representative = (await db.select().from(signatureParticipants).where(and(
      eq(signatureParticipants.processId, processId), eq(signatureParticipants.role, 'professional'),
    )))[0]!;
    const raceProcess = (await db.select().from(signatureProcesses).where(eq(signatureProcesses.id, processId)))[0]!;
    const doc = (await db.select().from(appliedDocuments).where(eq(appliedDocuments.followupContractId, raceProcess.followupContractId)))[0]!;
    expect((await request(`/public/signatures/${tokens.patient.token}/verify-phone`, json({ phoneLast4: '4321' }))).status).toBe(200);
    const patientPayload = {
      documentId: doc.id, baseRevisionId: doc.currentRevisionId, signaturePng: pngDataUrl,
      placement, idempotencyKey: randomUUID(), fingerprint: { visitorId: 'race-patient', version: 'fingerprintjs-oss-5' },
    };
    const professionalPayload = { ...patientPayload, idempotencyKey: randomUUID() };
    const patientPreview = await request(`/public/signatures/${tokens.patient.token}/preview`, json({ ...patientPayload, previewOnly: true }));
    const professionalPreview = await request(`/api/signature-participants/${representative.id}/preview`, json({ ...professionalPayload, previewOnly: true }));
    expect(patientPreview.status).toBe(200);
    expect(professionalPreview.status).toBe(200);
    const patientPreviewRow = (await db.select().from(signaturePreviewCandidates).where(eq(signaturePreviewCandidates.idempotencyKey, patientPayload.idempotencyKey)))[0]!;
    const atPromotion = Promise.withResolvers<void>();
    const releasePromotion = Promise.withResolvers<void>();
    const download = storageModule.downloadObjectBytes;
    let candidateReads = 0;
    const downloadSpy = spyOn(storageModule, 'downloadObjectBytes').mockImplementation(async (key) => {
      const bytes = await download(key);
      if (key === patientPreviewRow.objectKey && ++candidateReads === 2) {
        atPromotion.resolve();
        await releasePromotion.promise;
      }
      return bytes;
    });
    const patientConfirm = request(`/public/signatures/${tokens.patient.token}/confirm`, json({
      evidence: { ...patientPayload, previewHash: patientPreview.headers.get('etag')!.replaceAll('"', ''), confirmed: true, acceptanceText: 'aceito' },
    }));
    let professionalConfirm: Promise<Response> | undefined;
    try {
      await atPromotion.promise;
      professionalConfirm = Promise.resolve(request(`/api/signature-participants/${representative.id}/confirm`, json({
        evidence: { ...professionalPayload, previewHash: professionalPreview.headers.get('etag')!.replaceAll('"', ''), confirmed: true, acceptanceText: 'aceito' },
      })));
      // Wait for the representative's real PostgreSQL lock wait before releasing
      // patient promotion, not for an arbitrary elapsed time.
      let waiting = false;
      for (let attempt = 0; attempt < 100 && !waiting; attempt++) {
        const result = await db.execute(sql`select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock' and (query like 'select id from followups %' or query like 'select id from signature_processes %')`);
        waiting = result.rows.length > 0;
        if (!waiting) await Bun.sleep(10);
      }
      expect(waiting).toBe(true);
      releasePromotion.resolve();
      expect((await patientConfirm).status).toBe(200);
      const conflicting = await professionalConfirm;
      expect(conflicting.status).toBe(409);
      expect(await conflicting.json()).toMatchObject({ code: 'STALE_DOCUMENT_REVISION' });
      const preserved = await request(`/api/signature-participants/${representative.id}/pdf`);
      expect(preserved.status).toBe(200);
      expect(createHash('sha256').update(new Uint8Array(await preserved.arrayBuffer())).digest('hex')).toBe(patientPreviewRow.contentHash);
    } finally {
      releasePromotion.resolve();
      await Promise.allSettled([patientConfirm, ...(professionalConfirm ? [professionalConfirm] : [])]);
      downloadSpy.mockRestore();
    }
  });

  it('rejects expired tokens and isolates tenant-scoped pending data', async () => {
    const db = getDatabase();
    const token = (await db.select().from(signatureTokens).where(and(eq(signatureTokens.tenantId, tenantId), eq(signatureTokens.participantId, patientParticipantIds[1]!))))[0]!;
    await db.update(signatureTokens).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(signatureTokens.id, token.id));
    expect((await request(`/public/signatures/${patientTokens[1]}`)).status).toBe(404);
    const otherPending = await app.request('/api/signature-pending', { headers: otherSessionHeaders });
    expect(otherPending.status).toBe(200);
    expect(await otherPending.json()).toEqual([]);
    expect((await app.request(`/api/followups/${followupId}`, { headers: otherSessionHeaders })).status).toBe(404);
  });
});
