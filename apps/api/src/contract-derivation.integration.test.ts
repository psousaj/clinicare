import { afterAll, beforeAll, expect, it } from 'bun:test';
import { createHash } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import PizZip from 'pizzip';
import {
  appliedDocuments, authUsers, closeDatabase, contracts, contractVersions, documentCleanupJobs, followupContracts, followupItems, followupSnapshots, followups, getDatabase, migrateDatabase,
  patients, planVersionContracts, planVersionItems, planVersions, plans, procedures, procedureVersions, professionals, signatureEvents, signatureParticipants, signatureProcesses, signatureTokens,
} from '@clinicare/db';
import { app } from './app';
import { deleteAppliedDocument } from './clinical';
import { GENERIC_GENERATION_ERROR, decryptMaterializationContext, defaultContextConfiguration, encryptMaterializationContext } from './contract-materialization';
import { assertSafeIntegrationDatabase, cleanupIntegrationClinics, grantIntegrationPlan, integration, provisionIntegrationClinic, type IntegrationClinic } from './integration-support';
import { downloadObjectBytes } from './storage';

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const MISSING_CPF = 'Falta o CPF do paciente. Complete o cadastro e gere o contrato de novo.';

function docx(text: string) {
  const zip = new PizZip();
  zip.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  zip.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  zip.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p></w:body></w:document>`);
  return zip.generate({ type: 'uint8array' });
}

integration('configuração de materialização derivada do DOCX', () => {
  let clinic: IntegrationClinic;
  let headers: Record<string, string>;
  let tenantId: string;
  let contractId: string;
  let planId: string;
  const send = (method: string, path: string, body: unknown = {}) => app.request(path, { method, headers, body: JSON.stringify(body) });

  async function saveDraft(text: string, legacy: Record<string, unknown> = {}) {
    const bytes = docx(text);
    const intent = await (await send('POST', `/api/contracts/${contractId}/draft/presign`)).json() as { objectKey: string; uploadUrl: string };
    expect((await fetch(intent.uploadUrl, { method: 'PUT', headers: { 'content-type': DOCX }, body: bytes })).ok).toBe(true);
    return send('PUT', `/api/contracts/${contractId}/draft`, { objectKey: intent.objectKey, contentType: DOCX, contentHash: sha256(bytes), size: bytes.byteLength, ...legacy });
  }
  const model = async () => (await getDatabase().select().from(contracts).where(eq(contracts.id, contractId)))[0]!;
  const versions = () => getDatabase().select().from(contractVersions).where(eq(contractVersions.contractId, contractId));
  const applied = async (id: string) => (await getDatabase().select().from(followupContracts).where(and(eq(followupContracts.tenantId, tenantId), eq(followupContracts.id, id))))[0]!;
  const documentText = async (id: string) => new PizZip(await downloadObjectBytes((await applied(id)).materializedDocxObjectKey!)).file('word/document.xml')!.asText();

  // Novo paciente sem CPF com um acompanhamento do plano; espera a geração em background terminar.
  async function follow(name: string, phone: string) {
    const patient = await (await send('POST', '/api/patients', { fullName: name, phone })).json() as { id: string };
    const response = await send('POST', '/api/followups', { patientId: patient.id, offerType: 'plan', offerId: planId });
    expect(response.status).toBe(201);
    const followup = await response.json() as { id: string; contracts: Array<{ id: string }> };
    const id = followup.contracts[0]!.id;
    let row = await applied(id);
    for (let attempt = 0; attempt < 900 && row.status === 'generating'; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      row = await applied(id);
    }
    return { patientId: patient.id, followupId: followup.id, appliedId: id, row };
  }

  // O motivo da falha como o cartão o recebe: na leitura do acompanhamento e no histórico, que têm de concordar.
  async function failureReason(followupId: string, appliedId: string) {
    const followup = await (await app.request(`/api/followups/${followupId}`, { headers })).json() as { contracts: Array<{ generationError?: string }> };
    const history = await (await app.request(`/api/signature-history?followupContractId=${appliedId}`, { headers })).json() as { generationError?: string; notice?: string };
    expect(history.generationError).toBe(followup.contracts[0]!.generationError);
    return followup.contracts[0]!.generationError;
  }

  beforeAll(async () => {
    assertSafeIntegrationDatabase();
    await migrateDatabase();
    clinic = await provisionIntegrationClinic(app, 'contract-derivation');
    tenantId = clinic.tenantId;
    await grantIntegrationPlan(tenantId, 'standard');
    headers = clinic.headers();
    const [admin] = await getDatabase().select({ id: authUsers.id }).from(authUsers).where(eq(authUsers.email, clinic.email));
    await getDatabase().insert(professionals).values({ tenantId, userId: admin!.id, registrationType: 'CRM', registrationNumber: '123456', active: true });
    contractId = (await (await send('POST', '/api/contracts', { title: 'Contrato derivado', kind: 'standard' })).json() as { id: string }).id;
  });

  afterAll(async () => {
    const db = getDatabase();
    for (const doc of await db.select({ id: appliedDocuments.id }).from(appliedDocuments).where(eq(appliedDocuments.tenantId, tenantId))) await deleteAppliedDocument(tenantId, doc.id).catch(() => null);
    for (const table of [documentCleanupJobs, signatureEvents, signatureTokens, signatureParticipants, signatureProcesses, followupContracts, planVersionContracts, planVersionItems, followupSnapshots, followupItems, followups, planVersions, plans, professionals, contractVersions, contracts, procedureVersions, procedures, patients]) {
      await db.delete(table).where(eq((table as any).tenantId, tenantId));
    }
    await cleanupIntegrationClinics([tenantId]);
    await closeDatabase();
  });

  it('deriva o rascunho, ignora os campos antigos e recusa variável desconhecida', async () => {
    const unknown = await saveDraft('{patient.rg}');
    expect(unknown.status).toBe(400);
    expect(await unknown.text()).toContain('O documento usa a variável {patient.rg}, que não existe.');

    // O que o Docxtemplater apagaria ou não conseguiria gerar também é recusado no salvamento.
    const broken = await saveDraft('{ patient.name } e {patient.cpf');
    expect(broken.status).toBe(400);
    expect(await broken.text()).toContain('{ patient.name }, {patient.cpf.');

    // Corpo de uma aba antiga: configuração que nem valida.
    const saved = await saveDraft('{patient.name} CPF {patient.cpf} em [{application.date}]', { contexts: {}, allowedPlaceholders: ['nope'], requiredPlaceholders: ['application.date'] });
    expect(saved.status).toBe(200);
    expect(await model()).toMatchObject({
      draftContextConfiguration: { ...defaultContextConfiguration(), patient: { enabled: true, required: true }, application: { enabled: true, required: false } },
      draftAllowedPlaceholders: ['patient.name', 'patient.cpf', 'application.date'],
      draftRequiredPlaceholders: ['patient.name', 'patient.cpf'],
    });
  });

  it('publica rascunho com configuração antiga ou nula a partir do DOCX', async () => {
    await getDatabase().update(contracts).set({ draftContextConfiguration: null, draftAllowedPlaceholders: ['clinic.name'], draftRequiredPlaceholders: null }).where(eq(contracts.id, contractId));
    expect((await send('POST', `/api/contracts/${contractId}/publish`)).status).toBe(201);
    const [version] = await versions();
    expect(version).toMatchObject({ version: 1, allowedPlaceholders: ['patient.name', 'patient.cpf', 'application.date'], requiredPlaceholders: ['patient.name', 'patient.cpf'] });
    expect((await send('POST', `/api/contracts/${contractId}/publish`)).status).toBe(201);
    expect(await versions()).toHaveLength(1);

    const procedure = await (await send('POST', '/api/procedures', { name: 'Procedimento derivado', durationMinutes: 30, priceCents: 1000 })).json() as { id: string };
    const plan = await send('POST', '/api/plans', { name: 'Plano derivado', priceCents: 1000, items: [{ offerType: 'procedure', offerId: procedure.id, sessions: 1 }], contractIds: [contractId] });
    expect(plan.status).toBe(201);
    planId = (await plan.json() as { id: string }).id;
  });

  it('explica o CPF que falta e gera depois de completar o cadastro, com a data em branco', async () => {
    const { patientId, followupId, appliedId, row } = await follow('Paciente sem CPF', '11987650001');
    expect(row).toMatchObject({ status: 'failed', generationError: `CONTRACT_CONTEXT_INCOMPLETE: ${MISSING_CPF}`, materializationContextCiphertext: null });
    expect(await failureReason(followupId, appliedId)).toBe(MISSING_CPF);

    // Erro técnico, ou gravado antes da marca: nada do texto guardado sai, mesmo que pareça a mensagem certa.
    for (const stored of ['ENOENT /var/lib/x: tenants/abc/contratos/def.docx\n    at convert (docx-pdf.ts:10)', MISSING_CPF, null]) {
      await getDatabase().update(followupContracts).set({ generationError: stored }).where(eq(followupContracts.id, appliedId));
      expect(await failureReason(followupId, appliedId)).toBe(GENERIC_GENERATION_ERROR);
    }

    const [professional] = await getDatabase().delete(professionals).where(eq(professionals.tenantId, tenantId)).returning();
    expect((await send('POST', `/api/followup-contracts/${appliedId}/generate`)).status).toBe(409);
    expect(await failureReason(followupId, appliedId)).toBe('Falta o seu registro profissional. Preencha em Configurações e gere o contrato de novo.');
    await getDatabase().insert(professionals).values(professional!);

    const refused = await send('POST', `/api/followup-contracts/${appliedId}/retry`);
    expect(refused.status).toBe(400);
    expect(await refused.json()).toEqual({ error: MISSING_CPF, code: 'CONTRACT_CONTEXT_INCOMPLETE' });

    expect((await send('PUT', `/api/patients/${patientId}`, { fullName: 'Paciente sem CPF', phone: '11987650001', cpf: '12345678901' })).status).toBe(200);
    // O botão do cartão chama `generate`.
    expect((await send('POST', `/api/followup-contracts/${appliedId}/generate`)).status).toBe(200);
    expect(await applied(appliedId)).toMatchObject({ status: 'ready', generationError: null });
    expect(await documentText(appliedId)).toContain('12345678901 em []');
    expect(await failureReason(followupId, appliedId)).toBeUndefined();

    // Sem nada a gerar, a resposta é o acompanhamento, nunca a linha do banco.
    const skipped = await (await send('POST', `/api/followup-contracts/${appliedId}/generate`)).text();
    expect(JSON.parse(skipped)).toMatchObject({ id: followupId });
    expect(skipped).not.toMatch(/ObjectKey"?:"[^"]*contratos\/[^"]*\.pdf|generationError|Ciphertext/);
  }, 120_000);

  it('refaz o snapshot incompleto gravado antes desta correção', async () => {
    const { patientId, appliedId } = await follow('Paciente com snapshot antigo', '11987650002');
    const stale = encryptMaterializationContext(tenantId, appliedId, { patient: { name: 'Nome velho', cpf: null }, application: { date: null } });
    await getDatabase().update(followupContracts).set({ materializationContextCiphertext: stale.ciphertext, materializationContextNonce: stale.nonce, materializationContextKeyVersion: stale.keyVersion, materializationContextDigest: stale.digest }).where(eq(followupContracts.id, appliedId));
    expect((await send('PUT', `/api/patients/${patientId}`, { fullName: 'Paciente com snapshot antigo', phone: '11987650002', cpf: '98765432100' })).status).toBe(200);
    expect((await send('POST', `/api/followup-contracts/${appliedId}/retry`)).status).toBe(200);
    const row = await applied(appliedId);
    const snapshot = decryptMaterializationContext(tenantId, appliedId, { ciphertext: row.materializationContextCiphertext!, nonce: row.materializationContextNonce!, keyVersion: row.materializationContextKeyVersion! });
    expect(snapshot.patient).toMatchObject({ name: 'Paciente com snapshot antigo', cpf: '98765432100' });
  }, 120_000);

  it('mantém a versão antiga, com a configuração feita à mão, ao publicar o mesmo documento', async () => {
    await getDatabase().update(contractVersions).set({ requiredPlaceholders: ['patient.name'] }).where(eq(contractVersions.contractId, contractId));
    const before = await getDatabase().select({ id: followupContracts.id, status: followupContracts.status }).from(followupContracts).where(eq(followupContracts.tenantId, tenantId));
    const published = await send('POST', `/api/contracts/${contractId}/publish`);
    expect(await published.json()).toMatchObject({ version: 1, requiredPlaceholders: ['patient.name'] });
    expect(await versions()).toHaveLength(1);
    expect(await getDatabase().select({ id: followupContracts.id, status: followupContracts.status }).from(followupContracts).where(eq(followupContracts.tenantId, tenantId))).toEqual(before);

    // CPF opcional nesta versão: gera sem ele.
    expect((await follow('Paciente da versão antiga', '11987650003')).row).toMatchObject({ status: 'ready', generationError: null });
  }, 120_000);
});
