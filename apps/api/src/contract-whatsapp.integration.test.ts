import { afterAll, beforeAll, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { createHash, randomUUID } from 'node:crypto';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import PizZip from 'pizzip';
import {
  appliedDocuments, authUsers, buildPatientAad, clinicAuditLog, clinicEntitlements, clinicWhatsapp, closeDatabase, contracts, contractVersions, documentCleanupJobs, encryptValue, followupContracts,
  followupItems, followups, followupSnapshots, getDatabase, getDatabasePool, migrateDatabase, patients, platformAdmins, planVersionContracts, planVersionItems, planVersions, plans, procedures,
  procedureVersions, professionals, signatureEvents, signatureEvidence, signatureOperations, signatureParticipants, signaturePreviewCandidates, signatureProcesses,
  signatureRevisions, signatureTokens, tenants, whatsappContractDeliveries,
} from '@clinicare/db';
import { app } from './app';
import { deleteAppliedDocument } from './clinical';
import {
  addIntegrationMember, assertSafeIntegrationDatabase, cleanupIntegrationClinics, grantIntegrationPlan, integration, provisionIntegrationClinic, type IntegrationClinic,
} from './integration-support';
import { logger } from './logger';
import { CONNECT_SETTLE, onContractsReady } from './whatsapp';
import { createWhatsappSender } from './whatsapp-round';
import { WUZAPI_TIMEOUTS } from './wuzapi';
import { ADMIN_TOKEN, fake, handleWuzapi } from './wuzapi-fake';

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const LINK = /\/assinatura\/([A-Za-z0-9_-]{43})/g;
const sha256 = (value: Uint8Array | string) => createHash('sha256').update(value).digest('hex');
const at = (date: string, time: string) => new Date(`${date}T${time}:00-03:00`);
// 2031-05-07 é uma quarta; 11, domingo.
const WEDNESDAY = at('2031-05-07', '10:00');

function docx(text: string) {
  const zip = new PizZip();
  zip.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  zip.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  zip.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p></w:body></w:document>`);
  return zip.generate({ type: 'uint8array' });
}

type Clinic = IntegrationClinic & { single: string; double: string };

const tenantIds: string[] = [];
const logged: unknown[][] = [];
const previous = { ...process.env };
const previousSettle = { ...CONNECT_SETTLE };
const previousTimeouts = { ...WUZAPI_TIMEOUTS };
let server: ReturnType<typeof Bun.serve>;
let main: Clinic;
let platformAdminId: string;

const revoke = (tenantId: string, featureId: string) => getDatabase().insert(clinicEntitlements)
  .values({ tenantId, featureId, mode: 'revoke', reason: 'teste', createdByAdminId: platformAdminId });

async function call(headers: Record<string, string> | null, method: string, path: string, body?: unknown) {
  const response = await app.request(path, {
    method, headers: { 'content-type': 'application/json', ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  return { status: response.status, body: text.startsWith('{') || text.startsWith('[') ? JSON.parse(text) : null, cache: response.headers.get('cache-control') };
}
const ok = async (headers: Record<string, string>, method: string, path: string, body?: unknown) => {
  const result = await call(headers, method, path, body);
  expect([200, 201]).toContain(result.status);
  return result.body;
};

async function publishedContract(headers: Record<string, string>, title: string, text = `${title}: {patient.name}`) {
  const { id } = await ok(headers, 'POST', '/api/contracts', { title, kind: 'standard' });
  await publish(headers, id, text);
  return id as string;
}

async function publish(headers: Record<string, string>, contractId: string, text: string) {
  const bytes = docx(text);
  const intent = await ok(headers, 'POST', `/api/contracts/${contractId}/draft/presign`, {});
  expect((await fetch(intent.uploadUrl, { method: 'PUT', headers: { 'content-type': DOCX }, body: bytes })).ok).toBe(true);
  await ok(headers, 'PUT', `/api/contracts/${contractId}/draft`, { objectKey: intent.objectKey, contentType: DOCX, contentHash: sha256(bytes), size: bytes.byteLength });
  await ok(headers, 'POST', `/api/contracts/${contractId}/publish`, {});
}

/** Clínica Pro com o WhatsApp conectado e dois planos: um de um contrato e outro de dois. */
async function clinic(label: string): Promise<Clinic> {
  const admin = await provisionIntegrationClinic(app, `contract-whatsapp-${label}`);
  tenantIds.push(admin.tenantId);
  await grantIntegrationPlan(admin.tenantId, 'pro');
  const headers = admin.headers();
  const [user] = await getDatabase().select({ id: authUsers.id }).from(authUsers).where(eq(authUsers.email, admin.email));
  await getDatabase().insert(professionals).values({ tenantId: admin.tenantId, userId: user!.id, registrationType: 'CRM', registrationNumber: '123456', active: true });
  const service = await publishedContract(headers, 'Contrato de prestação');
  const image = await publishedContract(headers, 'Termo de imagem');
  const { id: procedureId } = await ok(headers, 'POST', '/api/procedures', { name: 'Procedimento sigiloso', durationMinutes: 30, priceCents: 1000 });
  const plan = async (name: string, contractIds: string[]) => (await ok(headers, 'POST', '/api/plans', { name, priceCents: 1000, items: [{ offerType: 'procedure', offerId: procedureId, sessions: 1 }], contractIds })).id as string;
  return { ...admin, single: await plan('Um contrato', [service]), double: await plan('Dois contratos', [service, image]) };
}

async function connect(admin: IntegrationClinic) {
  await ok(admin.headers(), 'POST', '/api/whatsapp/connect');
  fake.of(admin.tenantId).loggedIn = true;
  expect((await ok(admin.headers(), 'GET', '/api/whatsapp')).state).toBe('connected');
}
const auto = (admin: IntegrationClinic, autoContract: boolean) => ok(admin.headers(), 'PATCH', '/api/whatsapp', { autoContract });

const rowsOf = (followupId: string) => getDatabase().select().from(followupContracts).where(eq(followupContracts.followupId, followupId));
const liveRows = async (followupId: string) => (await rowsOf(followupId)).filter((row) => row.status !== 'cancelled').sort((a, b) => a.titleSnapshot.localeCompare(b.titleSnapshot));

/** Espera a geração em segundo plano terminar. */
async function generated(followupId: string) {
  for (let attempt = 0; attempt < 900; attempt++) {
    const rows = await liveRows(followupId);
    const processes = rows.length ? await getDatabase().select().from(signatureProcesses).where(inArray(signatureProcesses.followupContractId, rows.map((row) => row.id))) : [];
    if (rows.every((row) => row.status === 'ready') && processes.length === rows.length) return rows;
    expect(rows.map((row) => row.status)).not.toContain('failed');
    await Bun.sleep(100);
  }
  throw new Error('A geração não terminou.');
}

async function newPatient(admin: IntegrationClinic, phone = `8598${String(Math.floor(Math.random() * 1e7)).padStart(7, '0')}`) {
  const { id } = await ok(admin.headers(), 'POST', '/api/patients', { fullName: '  Marieta Vasconcelos Prado', phone });
  return { id: id as string, phone };
}

/** Acompanhamento novo de um paciente novo, já com os documentos gerados. */
async function follow(admin: Clinic, planId = admin.single) {
  const patient = await newPatient(admin);
  const { id } = await ok(admin.headers(), 'POST', '/api/followups', { patientId: patient.id, offerType: 'plan', offerId: planId });
  return { id: id as string, patientId: patient.id, phone: patient.phone, rows: await generated(id) };
}

async function round(now = WEDNESDAY, extra: Parameters<typeof createWhatsappSender>[0] = {}) {
  const sender = createWhatsappSender({ now: () => now, gapMs: () => 0, sleep: async () => {}, ...extra });
  await (await sender.tick()).done;
}

const deliveriesOf = (tenantId: string) => getDatabase().select().from(whatsappContractDeliveries).where(eq(whatsappContractDeliveries.tenantId, tenantId));
const deliveryOf = async (contractId: string) => (await getDatabase().select().from(whatsappContractDeliveries).where(eq(whatsappContractDeliveries.followupContractId, contractId)))[0];
const readOf = async (admin: IntegrationClinic, followupId: string) => (await ok(admin.headers(), 'GET', `/api/followups/${followupId}`)).contracts as Array<{ id: string; whatsapp: { status: string; sentAt: string | null; linkRevoked: boolean } | null }>;
const tokensIn = (body: string) => [...body.matchAll(LINK)].map((match) => match[1]!);
/** A página do paciente ainda abre com o link? */
const opens = async (token: string) => (await call(null, 'GET', `/public/signatures/${token}`)).status === 200;
const send = (admin: IntegrationClinic, contractId: string, headers = admin.headers()) => call(headers, 'POST', `/api/followup-contracts/${contractId}/whatsapp`);
/** Passa o intervalo que junta cliques repetidos. */
const age = (contractId: string) => getDatabase().update(whatsappContractDeliveries).set({ updatedAt: new Date(Date.now() - 60_000) }).where(eq(whatsappContractDeliveries.followupContractId, contractId));
const participantsOf = async (contractId: string) => {
  const [process] = await getDatabase().select().from(signatureProcesses).where(eq(signatureProcesses.followupContractId, contractId));
  return getDatabase().select().from(signatureParticipants).where(eq(signatureParticipants.processId, process!.id));
};
const patientTokens = async (contractId: string) => {
  const patient = (await participantsOf(contractId)).find((person) => person.role === 'patient')!;
  return getDatabase().select().from(signatureTokens).where(eq(signatureTokens.participantId, patient.id));
};

integration('contrato pelo WhatsApp com PostgreSQL', () => {
  beforeAll(async () => {
    assertSafeIntegrationDatabase();
    process.env.CLINIC_TIME_ZONE = 'America/Sao_Paulo';
    server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: handleWuzapi });
    process.env.WHATSAPP_API_URL = `http://127.0.0.1:${server.port}`;
    process.env.WHATSAPP_ADMIN_TOKEN = ADMIN_TOKEN;
    Object.assign(CONNECT_SETTLE, { attempts: 2, delayMs: 1 });
    for (const level of ['info', 'warn', 'error'] as const) {
      spyOn(logger, level).mockImplementation(((...args: unknown[]) => { logged.push(args); return logger; }) as never);
    }
    await migrateDatabase();
    platformAdminId = (await getDatabase().insert(platformAdmins).values({ name: 'Operação', email: `contract-whatsapp-${randomUUID()}@example.com`, passwordHash: 'sem-login' }).returning({ id: platformAdmins.id }))[0]!.id;
    main = await clinic('main');
  });

  beforeEach(async () => {
    fake.reset();
    onContractsReady(undefined);
    Object.assign(WUZAPI_TIMEOUTS, previousTimeouts);
    process.env.WHATSAPP_API_URL = `http://127.0.0.1:${server.port}`;
    // Cada teste começa com a conexão nova e o envio automático desligado.
    await getDatabase().delete(clinicWhatsapp).where(inArray(clinicWhatsapp.tenantId, tenantIds));
    await getDatabase().delete(whatsappContractDeliveries).where(inArray(whatsappContractDeliveries.tenantId, tenantIds));
    await connect(main);
  });

  afterAll(async () => {
    onContractsReady(undefined);
    for (const key of ['CLINIC_TIME_ZONE', 'WHATSAPP_API_URL', 'WHATSAPP_ADMIN_TOKEN'] as const) {
      if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key];
    }
    Object.assign(CONNECT_SETTLE, previousSettle);
    Object.assign(WUZAPI_TIMEOUTS, previousTimeouts);
    await server.stop(true);
    const db = getDatabase();
    for (const tenantId of tenantIds) {
      for (const table of [signaturePreviewCandidates, signatureEvidence, signatureEvents, signatureRevisions, signatureOperations]) await db.delete(table).where(eq((table as any).tenantId, tenantId));
      for (const doc of await db.select({ id: appliedDocuments.id }).from(appliedDocuments).where(eq(appliedDocuments.tenantId, tenantId))) await deleteAppliedDocument(tenantId, doc.id).catch(() => null);
      for (const table of [documentCleanupJobs, signatureTokens, signatureParticipants, signatureProcesses, followupContracts, planVersionContracts, planVersionItems, followupSnapshots, followupItems, followups, planVersions, plans, professionals, contractVersions, contracts, procedureVersions, procedures, patients]) {
        await db.delete(table).where(eq((table as any).tenantId, tenantId)).catch(() => null);
      }
    }
    await cleanupIntegrationClinics(tenantIds).catch(() => null);
    await db.delete(platformAdmins).where(eq(platformAdmins.id, platformAdminId));
    await closeDatabase();
  });

  it('nasce desligado: nada é enviado, e ligar e desligar ficam na auditoria sem segredo', async () => {
    expect((await ok(main.headers(), 'GET', '/api/whatsapp')).autoContract).toBe(false);
    const followup = await follow(main);
    await round();
    expect(fake.sent).toHaveLength(0);
    expect(fake.checks).toHaveLength(0);
    expect((await readOf(main, followup.id))[0]!.whatsapp).toBeNull();

    for (const body of [{}, { autoContract: 'sim' }]) expect((await call(main.headers(), 'PATCH', '/api/whatsapp', body)).status).toBe(400);
    expect(await auto(main, true)).toMatchObject({ autoContract: true, autoConfirm: true });
    expect(await ok(main.headers(), 'PATCH', '/api/whatsapp', { autoConfirm: false, autoContract: false })).toMatchObject({ autoContract: false, autoConfirm: false });
    const audit = await getDatabase().select().from(clinicAuditLog).where(and(eq(clinicAuditLog.tenantId, main.tenantId), eq(clinicAuditLog.action, 'clinic.whatsapp.update')));
    expect(audit.map((entry) => entry.detail)).toContainEqual({ autoContract: true });
    expect(audit.map((entry) => entry.detail)).toContainEqual({ autoConfirm: false, autoContract: false });
    expect(JSON.stringify(audit)).not.toContain(fake.of(main.tenantId).token);
  }, 120_000);

  it('não envia o que já esperava assinatura antes de ligar, nem o que ficou pronto com o envio desligado', async () => {
    const before = await follow(main);
    await auto(main, true);
    await round();
    expect(fake.sent).toHaveLength(0);
    await auto(main, false);
    const whileOff = await follow(main);
    await auto(main, true);
    // Ligar de novo o que já está ligado não muda a hora.
    const [{ autoContractSince }] = (await getDatabase().select().from(clinicWhatsapp).where(eq(clinicWhatsapp.tenantId, main.tenantId))) as unknown as [{ autoContractSince: Date }];
    await auto(main, true);
    const [row] = await getDatabase().select().from(clinicWhatsapp).where(eq(clinicWhatsapp.tenantId, main.tenantId));
    expect(row!.autoContractSince).toEqual(autoContractSince);
    await round();
    expect(fake.sent).toHaveLength(0);
    expect(await deliveriesOf(main.tenantId)).toEqual([]);
    for (const followup of [before, whileOff]) expect(await patientTokens(followup.rows[0]!.id)).toHaveLength(1);
  }, 120_000);

  it('manda uma mensagem só, com os links de todos os contratos e os títulos, uma vez', async () => {
    await auto(main, true);
    logged.length = 0;
    const followup = await follow(main, main.double);
    const before = await Promise.all(followup.rows.map((row) => patientTokens(row.id)));

    // Dois processos ao mesmo tempo e uma rodada depois: um envio só.
    await Promise.all([round(), round()]);
    await round();
    expect(fake.sent).toHaveLength(1);
    const [message] = fake.sent;
    expect(message!.phone).toBe(`55${followup.phone}@s.whatsapp.net`);
    const [tenant] = await getDatabase().select().from(tenants).where(eq(tenants.id, main.tenantId));
    expect(message!.body).toStartWith(`Olá, Marieta! Aqui é da ${tenant!.name}.\n`);
    expect(message!.body).toContain('ler e assinar');
    expect(message!.body).toMatch(/Contrato de prestação:\nhttp\S+\/assinatura\/\S+\n\nTermo de imagem:\nhttp\S+\/assinatura\/\S+\n/);
    const tokens = tokensIn(message!.body);
    expect(tokens).toHaveLength(2);
    for (const token of tokens) expect(await opens(token)).toBe(true);
    // Os links que já existiam continuam valendo.
    for (const [index, row] of followup.rows.entries()) {
      const now = await patientTokens(row.id);
      expect(now).toHaveLength(2);
      expect(now.find((token) => token.id === before[index]![0]!.id)!.revokedAt).toBeNull();
    }
    expect((await deliveriesOf(main.tenantId)).map((row) => [row.status, row.errorCode, row.sentAt !== null])).toEqual([['sent', null, true], ['sent', null, true]]);
    for (const contract of await readOf(main, followup.id)) expect(contract.whatsapp).toEqual({ status: 'sent', sentAt: WEDNESDAY.toISOString(), linkRevoked: false });
    const logs = JSON.stringify(logged);
    for (const secret of [fake.of(main.tenantId).token, ...tokens, followup.phone, 'Marieta', 'Termo de imagem']) expect(logs).not.toContain(secret);
    expect(JSON.stringify(await deliveriesOf(main.tenantId))).not.toContain(followup.phone);
  }, 120_000);

  it('usa o texto que a clínica escreveu, com o link obrigatório', async () => {
    const templates = (await ok(main.headers(), 'GET', '/api/message-templates')).templates;
    expect(templates.find((entry: any) => entry.kind === 'contract')).toMatchObject({ custom: false, variables: ['paciente', 'clinica', 'link'], requiredVariables: ['link'] });
    expect((await call(main.headers(), 'PUT', '/api/message-templates/contract', { body: 'Sem o endereço' })).body.code).toBe('MESSAGE_TEMPLATE_VARIABLE_REQUIRED');
    await ok(main.headers(), 'PUT', '/api/message-templates/contract', { body: 'Oi {paciente}, assine: {link}' });
    await auto(main, true);
    await follow(main);
    await round();
    expect(fake.sent[0]!.body).toMatch(/^Oi Marieta, assine: http\S+\/assinatura\/[A-Za-z0-9_-]{43}$/);
    await ok(main.headers(), 'DELETE', '/api/message-templates/contract');
  }, 120_000);

  it('envia das 8h às 20h, todos os dias', async () => {
    await auto(main, true);
    await follow(main);
    for (const now of [at('2031-05-07', '07:59'), at('2031-05-07', '20:00'), at('2031-05-11', '23:00')]) await round(now);
    expect(fake.sent).toHaveLength(0);
    // Domingo, na abertura.
    await round(at('2031-05-11', '08:00'));
    expect(fake.sent).toHaveLength(1);
    await follow(main);
    await round(at('2031-05-07', '19:59'));
    expect(fake.sent).toHaveLength(2);
  }, 120_000);

  it('envia logo que o documento fica pronto, e a geração não depende do WhatsApp', async () => {
    await auto(main, true);
    const sender = createWhatsappSender({ now: () => WEDNESDAY, gapMs: () => 0, sleep: async () => {} });
    const ticks: Array<Promise<unknown>> = [];
    onContractsReady((tenantId) => { ticks.push(sender.tick(tenantId).then((result) => result.done)); });
    await follow(main);
    await Promise.all(ticks);
    expect(ticks.length).toBeGreaterThan(0);
    expect(fake.sent).toHaveLength(1);

    // WuzAPI fora do ar: os documentos saem do mesmo jeito e o envio fica para depois.
    fake.down = true;
    const offline = await follow(main);
    await Promise.all(ticks);
    expect(offline.rows.map((row) => row.status)).toEqual(['ready']);
    expect((await readOf(main, offline.id))[0]!.whatsapp).toBeNull();
    fake.down = false;
    await round();
    expect(fake.sent).toHaveLength(2);
  }, 120_000);

  it('o contrato regerado vai de novo uma vez, e o link antigo morre', async () => {
    await auto(main, true);
    const followup = await follow(main);
    await round();
    const [old] = tokensIn(fake.sent[0]!.body);
    await ok(main.headers(), 'POST', `/api/followup-contracts/${followup.rows[0]!.id}/reprocess`, {});
    const rows = await generated(followup.id);
    expect(rows[0]!.id).not.toBe(followup.rows[0]!.id);
    expect((await readOf(main, followup.id))[0]!.whatsapp).toBeNull();
    await round();
    await round();
    expect(fake.sent).toHaveLength(2);
    const [fresh] = tokensIn(fake.sent[1]!.body);
    expect((await call(null, 'POST', `/public/signatures/${old}/verify-phone`, { phoneLast4: followup.phone.slice(-4) })).status).toBe(409);
    expect((await call(null, 'POST', `/public/signatures/${fresh}/verify-phone`, { phoneLast4: followup.phone.slice(-4) })).status).toBe(200);
  }, 120_000);

  it('não envia o que foi assinado, cancelado, arquivado ou encerrado enquanto esperava', async () => {
    await auto(main, true);
    const signed = await follow(main);
    const cancelled = await follow(main);
    const closed = await follow(main);
    const archived = await follow(main);
    const patient = (await participantsOf(signed.rows[0]!.id)).find((person) => person.role === 'patient')!;
    await getDatabase().update(signatureParticipants).set({ status: 'signed', signedAt: new Date() }).where(eq(signatureParticipants.id, patient.id));
    await getDatabase().update(followupContracts).set({ patientSignedAt: new Date() }).where(eq(followupContracts.id, signed.rows[0]!.id));
    await ok(main.headers(), 'POST', `/api/followups/${cancelled.id}/cancel`, { reason: 'Desistiu' });
    await getDatabase().update(followups).set({ status: 'completed', completedAt: new Date() }).where(eq(followups.id, closed.id));
    await getDatabase().update(patients).set({ deletedAt: new Date() }).where(eq(patients.id, archived.patientId));
    await round();
    expect(fake.sent).toHaveLength(0);
    expect(await deliveriesOf(main.tenantId)).toEqual([]);
    for (const followup of [signed, closed, archived]) {
      expect((await send(main, followup.rows[0]!.id)).body.code).toBe('CONTRACT_NOT_PENDING');
    }
    expect((await send(main, cancelled.rows[0]!.id)).body.code).toBe('CONTRACT_NOT_PENDING');

    // Cancelado entre a consulta do número e o envio: nada sai e nenhum link é criado.
    const late = await follow(main);
    fake.beforeCheck = () => ok(main.headers(), 'POST', `/api/followups/${late.id}/cancel`, { reason: 'Desistiu' });
    await round();
    expect(fake.checks).toHaveLength(1);
    expect(fake.sent).toHaveLength(0);
    expect(await patientTokens(late.rows[0]!.id)).toHaveLength(1);
  }, 120_000);

  it('publicar versão nova manda de novo só o que já tinha ido ou o que ficou pronto depois de ligar', async () => {
    const own = await clinic('republish');
    await connect(own);
    const [service] = (await getDatabase().select({ id: contracts.id }).from(contracts).where(and(eq(contracts.tenantId, own.tenantId), eq(contracts.title, 'Contrato de prestação'))));
    let version = 1;
    const republish = async (followupIds: string[]) => {
      const before = await Promise.all(followupIds.map(async (id) => (await liveRows(id))[0]!.id));
      await publish(own.headers(), service!.id, `Versão ${++version}: {patient.name}`);
      return Promise.all(followupIds.map(async (id, index) => {
        const rows = await generated(id);
        expect(rows[0]!.id).not.toBe(before[index]);
        return rows[0]!.id;
      }));
    };
    const sentTo = () => fake.sent.map((message) => message.phone.slice(2, 13)).sort();

    // Esperando desde antes de ligar: um nunca enviado, outro enviado pelo botão.
    const waiting = await follow(own), byButton = await follow(own);
    expect((await send(own, byButton.rows[0]!.id)).status).toBe(200);
    await auto(own, true);
    const later = await follow(own);
    await round();
    expect(sentTo()).toEqual([byButton.phone, later.phone].sort());

    fake.sent = [];
    const all = [waiting.id, byButton.id, later.id];
    await republish(all);
    await round();
    await round();
    expect(sentTo()).toEqual([byButton.phone, later.phone].sort());

    // Desligar e ligar conta da última vez: o que nunca foi e já estava pronto continua sem ir, mesmo regerado.
    await auto(own, false);
    const whileOff = await follow(own);
    await auto(own, true);
    fake.sent = [];
    await republish([...all, whileOff.id]);
    await round();
    expect(sentTo()).toEqual([byButton.phone, later.phone].sort());
    // Regerar de novo antes de o link novo sair não perde a conta de que o primeiro já tinha ido.
    fake.sent = [];
    await republish([...all, whileOff.id]);
    await republish([...all, whileOff.id]);
    await round();
    expect(sentTo()).toEqual([byButton.phone, later.phone].sort());
  }, 180_000);

  it('um envio sem confirmação conta como enviado para o documento regerado, e uma recusa não', async () => {
    const doubtful = await follow(main), refused = await follow(main);
    fake.send = 'maybe';
    expect((await send(main, doubtful.rows[0]!.id)).status).toBe(503);
    fake.send = 'refused';
    expect((await send(main, refused.rows[0]!.id)).status).toBe(503);
    fake.send = 'ok';
    await auto(main, true);
    for (const followup of [doubtful, refused]) {
      await ok(main.headers(), 'POST', `/api/followup-contracts/${followup.rows[0]!.id}/reprocess`, {});
      await generated(followup.id);
    }
    fake.sent = [];
    await round();
    expect(fake.sent.map((message) => message.phone)).toEqual([`55${doubtful.phone}@s.whatsapp.net`]);
  }, 120_000);

  const otherPhone = () => `8599${String(Math.floor(Math.random() * 1e7)).padStart(7, '0')}`;
  /** Corrige o telefone para outro número pelo cadastro, como a tela faz. */
  const changePhone = async (patientId: string) => {
    const phone = otherPhone();
    await correct(patientId, phone);
    return phone;
  };
  /** Troca o telefone como o cadastro trocava antes da 2.6: sem mexer nos links nem nos dígitos gravados. */
  const changePhoneBefore26 = async (patientId: string) => {
    const phone = otherPhone();
    const sealed = encryptValue(phone, buildPatientAad(main.tenantId, patientId, 'phone'));
    await getDatabase().update(patients).set({ phoneCiphertext: sealed.ciphertext, phoneNonce: sealed.nonce, phoneKeyVersion: sealed.keyVersion }).where(eq(patients.id, patientId));
    return phone;
  };
  /** A correção pelo cadastro, como a tela faz. */
  const correct = async (patientId: string, phone: string | null, headers = main.headers()) =>
    (await ok(headers, 'PUT', `/api/patients/${patientId}`, { phone })).revokedContractLinks as number;
  const liveTokens = async (contractId: string) => (await patientTokens(contractId)).filter((token) => !token.revokedAt);
  const identityOf = async (contractId: string) => (await patientOf(contractId)).identitySnapshot as { phoneLast4Hash: string };
  const asksFor = async (contractId: string, phone: string) => (await identityOf(contractId)).phoneLast4Hash === sha256(phone.slice(-4));
  /** Nada da página responde com este link: nem abrir, nem o PDF, nem o histórico, nem os dígitos. */
  const dead = async (token: string, phone: string) => {
    for (const path of ['', '/pdf', '/history']) expect((await call(null, 'GET', `/public/signatures/${token}${path}`)).status).toBe(404);
    expect(await verify(token, phone)).toBe(404);
  };
  const copy = async (contractId: string) => call(main.headers(), 'POST', `/api/signature-participants/${(await patientOf(contractId)).id}/refresh`, {});
  const copied = async (contractId: string) => {
    const result = await copy(contractId);
    expect(result.status).toBe(200);
    return result.body.token as string;
  };
  const whatsappOf = async (followupId: string) => (await readOf(main, followupId))[0]!.whatsapp;
  /** Prepara a assinatura por um link já conferido e devolve o corpo da confirmação. */
  const prepare = async (token: string) => {
    const read = await ok({}, 'GET', `/public/signatures/${token}`);
    const evidence = { documentId: read.document.id, baseRevisionId: read.document.revisionId, signaturePng: PNG, placement: { pageIndex: 0, x: 0.1, y: 0.2, width: 0.25, height: 0.12 }, idempotencyKey: randomUUID(), confirmed: true, acceptanceText: 'Li e aceito' };
    const preview = await app.request(`/public/signatures/${token}/preview`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...evidence, previewOnly: true }) });
    expect(preview.status).toBe(200);
    return { evidence: { ...evidence, previewHash: preview.headers.get('etag')!.replaceAll('"', '') } };
  };

  /**
   * Segura uma linha em outra conexão, para parar uma operação no meio. `blocked` espera até haver tantas transações
   * paradas em trava.
   */
  async function holding<T>(lock: string, id: string, run: (blocked: (count: number) => Promise<void>, release: () => Promise<void>) => Promise<T>) {
    const client = await getDatabasePool().connect();
    let held = false;
    const release = async () => { if (held) { held = false; await client.query('commit'); } };
    const blocked = async (count: number) => {
      for (let attempt = 0; attempt < 500; attempt++) {
        const { rows } = await getDatabasePool().query(`select count(*)::int as waiting from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`);
        if (rows[0].waiting >= count) return;
        await Bun.sleep(10);
      }
      throw new Error(`Esperava ${count} transações paradas em trava.`);
    };
    try {
      await client.query('begin');
      held = true;
      await client.query(lock, [id]);
      return await run(blocked, release);
    } finally {
      await release();
      client.release();
    }
  }
  const LOCK_CONTRACT = 'select 1 from followup_contracts where id = $1 for update';
  const LOCK_DOCUMENT = 'select 1 from applied_documents where followup_contract_id = $1 for no key update';
  const LOCK_TOKEN = 'select 1 from signature_tokens where id = $1 for update';
  const verify = async (token: string, phone: string) => (await call(null, 'POST', `/public/signatures/${token}/verify-phone`, { phoneLast4: phone.slice(-4) })).status;
  const patientOf = async (contractId: string) => (await participantsOf(contractId)).find((person) => person.role === 'patient')!;
  const phoneEvents = async (contractId: string) => getDatabase().select().from(signatureEvents)
    .where(and(eq(signatureEvents.participantId, (await patientOf(contractId)).id), eq(signatureEvents.type, 'phone_updated'))).orderBy(asc(signatureEvents.occurredAt));

  it('telefone trocado antes da 2.6 e ainda não aberto: o envio passa a pedir os dígitos novos e registra', async () => {
    const followup = await follow(main);
    const contractId = followup.rows[0]!.id;
    await send(main, contractId);
    const [old] = tokensIn(fake.sent[0]!.body);
    const phone = await changePhoneBefore26(followup.patientId);
    // Antes do envio nada muda.
    expect(await verify(old!, phone)).toBe(403);
    // Logo depois do primeiro: com outro telefone, não conta como clique repetido.
    expect((await send(main, contractId)).status).toBe(200);
    expect(fake.sent[1]!.phone).toBe(`55${phone}@s.whatsapp.net`);
    const [fresh] = tokensIn(fake.sent[1]!.body);
    expect(await verify(fresh!, followup.phone)).toBe(403);
    expect(await verify(fresh!, phone)).toBe(200);
    // O link antigo pode ter ido para o número errado: deixa de abrir.
    expect(await verify(old!, phone)).toBe(404);
    expect((await patientTokens(contractId)).filter((token) => !token.revokedAt)).toHaveLength(1);
    const events = await phoneEvents(contractId);
    expect(events).toHaveLength(1);
    // Exatamente estes campos: nada de telefone, nem de pedaço ou resumo dele.
    expect(events[0]!.metadata).toEqual({ followupContractId: contractId, channel: 'whatsapp', actor: { role: 'clinic' }, userId: expect.any(String) });
    const history = await ok(main.headers(), 'GET', `/api/signature-history?followupContractId=${contractId}`);
    expect(history.events.map((event: any) => event.label)).toContain('Telefone de confirmação atualizado');

    // Pelo envio automático vale o mesmo.
    await auto(main, true);
    const automatic = await follow(main);
    const corrected = await changePhoneBefore26(automatic.patientId);
    fake.sent = [];
    await round();
    expect(fake.sent[0]!.phone).toBe(`55${corrected}@s.whatsapp.net`);
    expect(await verify(tokensIn(fake.sent[0]!.body)[0]!, corrected)).toBe(200);
    expect(await phoneEvents(automatic.rows[0]!.id)).toHaveLength(1);
  }, 120_000);

  it('telefone trocado antes da 2.6, depois de abrirem ou assinarem: a rodada não mexe, o botão recomeça, e o assinado não muda', async () => {
    const opened = await follow(main);
    const contractId = opened.rows[0]!.id;
    await send(main, contractId);
    const [old] = tokensIn(fake.sent[0]!.body);
    expect(await verify(old!, opened.phone)).toBe(200);
    const phone = await changePhoneBefore26(opened.patientId);
    await age(contractId);
    fake.sent = [];
    fake.checks = [];
    await auto(main, true);
    const automatic = await follow(main);
    const token = await copied(automatic.rows[0]!.id);
    expect(await verify(token, automatic.phone)).toBe(200);
    const identity = await identityOf(automatic.rows[0]!.id);
    await changePhoneBefore26(automatic.patientId);
    // A rodada não desfaz sozinha o que o paciente começou.
    await round();
    expect(fake.sent).toHaveLength(0);
    expect(fake.checks).toHaveLength(0);
    expect(await deliveryOf(automatic.rows[0]!.id)).toBeUndefined();
    expect(await identityOf(automatic.rows[0]!.id)).toEqual(identity);
    expect(await opens(token)).toBe(true);

    expect((await send(main, contractId)).status).toBe(200);
    expect(fake.sent[0]!.phone).toBe(`55${phone}@s.whatsapp.net`);
    await dead(old!, phone);
    expect(await verify(tokensIn(fake.sent[0]!.body)[0]!, phone)).toBe(200);
    expect((await phoneEvents(contractId)).map((event) => event.metadata)).toEqual([{ followupContractId: contractId, channel: 'whatsapp', actor: { role: 'clinic' }, previousCodeUsed: true, userId: expect.any(String) }]);

    // Assinado: o telefone novo não toca no que foi registrado.
    const signed = await follow(main);
    const signedId = signed.rows[0]!.id;
    await getDatabase().update(signatureParticipants).set({ status: 'signed', signedAt: new Date() }).where(eq(signatureParticipants.id, (await patientOf(signedId)).id));
    await getDatabase().update(followupContracts).set({ patientSignedAt: new Date() }).where(eq(followupContracts.id, signedId));
    const before = (await patientOf(signedId)).identitySnapshot;
    await changePhoneBefore26(signed.patientId);
    fake.sent = [];
    expect((await send(main, signedId)).body.code).toBe('CONTRACT_NOT_PENDING');
    await round();
    expect(fake.sent).toHaveLength(0);
    expect((await patientOf(signedId)).identitySnapshot).toEqual(before);
    expect(await phoneEvents(signedId)).toEqual([]);
  }, 180_000);

  it('copiar o link de um telefone trocado antes da 2.6 segue a mesma regra do envio', async () => {
    const followup = await follow(main);
    const contractId = followup.rows[0]!.id;
    const patient = await patientOf(contractId);
    const copy = () => call(main.headers(), 'POST', `/api/signature-participants/${patient.id}/refresh`, {});
    const phone = await changePhoneBefore26(followup.patientId);
    const copied = await copy();
    expect(copied.status).toBe(200);
    expect(await verify(copied.body.token, followup.phone)).toBe(403);
    expect(await verify(copied.body.token, phone)).toBe(200);
    const events = await phoneEvents(contractId);
    expect(events).toHaveLength(1);
    expect(events[0]!.metadata).toEqual({ followupContractId: contractId, channel: 'link', actor: { role: 'clinic' }, userId: expect.any(String) });

    // Já abriram com o código: recomeça pelo número novo, e o registro diz que o anterior tinha sido usado.
    const next = await changePhoneBefore26(followup.patientId);
    const again = await copy();
    expect(again.status).toBe(200);
    await dead(copied.body.token, phone);
    expect(await verify(again.body.token, next)).toBe(200);
    expect((await liveTokens(contractId)).map((token) => token.tokenHash)).toEqual([sha256(again.body.token)]);
    expect((await phoneEvents(contractId)).map((event) => (event.metadata as { previousCodeUsed?: boolean }).previousCodeUsed)).toEqual([undefined, true]);
  }, 120_000);

  it('o botão envia a qualquer hora, de novo quando pedido, sem revogar o link copiado à mão', async () => {
    const followup = await follow(main);
    const contractId = followup.rows[0]!.id;
    const patient = (await participantsOf(contractId)).find((person) => person.role === 'patient')!;
    const manual = (await ok(main.headers(), 'POST', `/api/signature-participants/${patient.id}/refresh`, {})).token as string;

    // Dois cliques ao mesmo tempo e um logo depois: uma mensagem.
    const [first, second] = await Promise.all([send(main, contractId), send(main, contractId)]);
    const third = await send(main, contractId);
    for (const result of [first, second, third]) expect(result).toMatchObject({ status: 200, cache: 'no-store', body: { status: 'sent', sentAt: first.body.sentAt } });
    expect(fake.sent).toHaveLength(1);
    expect((await readOf(main, followup.id))[0]!.whatsapp).toEqual({ status: 'sent', sentAt: first.body.sentAt, linkRevoked: false });
    expect(await opens(manual)).toBe(true);

    await age(contractId);
    expect((await send(main, contractId)).status).toBe(200);
    expect(fake.sent).toHaveLength(2);
    const [one] = tokensIn(fake.sent[0]!.body), [two] = tokensIn(fake.sent[1]!.body);
    for (const token of [manual, one!, two!]) expect(await opens(token)).toBe(true);

    // Enviado pelo botão, a rodada não repete.
    await auto(main, true);
    await round();
    expect(fake.sent).toHaveLength(2);
  }, 120_000);

  it('o envio pelo botão, depois do automático, manda só o contrato pedido', async () => {
    await auto(main, true);
    const followup = await follow(main, main.double);
    await round();
    expect((await send(main, followup.rows[1]!.id)).status).toBe(200);
    expect(fake.sent).toHaveLength(2);
    expect(tokensIn(fake.sent[1]!.body)).toHaveLength(1);
    expect(fake.sent[1]!.body).not.toContain('Termo de imagem:');
  }, 120_000);

  it('assinar por um link encerra a assinatura em todos os outros', async () => {
    const followup = await follow(main);
    const contractId = followup.rows[0]!.id;
    await send(main, contractId);
    await age(contractId);
    await send(main, contractId);
    const [used] = tokensIn(fake.sent[0]!.body), [other] = tokensIn(fake.sent[1]!.body);
    await ok({}, 'POST', `/public/signatures/${used}/verify-phone`, { phoneLast4: followup.phone.slice(-4) });
    const read = await ok({}, 'GET', `/public/signatures/${used}`);
    const evidence = { documentId: read.document.id, baseRevisionId: read.document.revisionId, signaturePng: PNG, placement: { pageIndex: 0, x: 0.1, y: 0.2, width: 0.25, height: 0.12 }, idempotencyKey: randomUUID(), confirmed: true, acceptanceText: 'Li e aceito' };
    const preview = await app.request(`/public/signatures/${used}/preview`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...evidence, previewOnly: true }) });
    expect(preview.status).toBe(200);
    await ok({}, 'POST', `/public/signatures/${used}/confirm`, { evidence: { ...evidence, previewHash: preview.headers.get('etag')!.replaceAll('"', '') } });
    expect((await patientTokens(contractId)).filter((token) => !token.revokedAt)).toEqual([]);
    // Quem assinou continua lendo pelo link em que passou pelos dígitos. O outro é recusado sem pedi-los.
    expect((await ok({}, 'GET', `/public/signatures/${used}`)).status).toBe('signed');
    for (const path of ['', '/pdf', '/history']) expect((await call(null, 'GET', `/public/signatures/${other}${path}`)).status).toBe(404);
    expect((await send(main, contractId)).body.code).toBe('CONTRACT_NOT_PENDING');
  }, 120_000);

  it('distingue a falha certa da dúvida, e para depois de três falhas certas', async () => {
    await auto(main, true);
    const refused = await follow(main, main.double);
    fake.send = 'refused';
    await round();
    // Uma mensagem com dois contratos conta como uma falha.
    expect((await deliveriesOf(main.tenantId)).map((row) => row.errorCode)).toEqual(['rejected', 'rejected']);
    for (const row of refused.rows) expect((await patientTokens(row.id)).filter((token) => !token.revokedAt)).toHaveLength(1);
    // A geração deixa um link próprio, que continua valendo depois da recusa.
    for (const contract of await readOf(main, refused.id)) expect(contract.whatsapp).toEqual({ status: 'failed', sentAt: null, linkRevoked: false });
    const second = await follow(main), third = await follow(main);
    await round();
    expect((await deliveriesOf(main.tenantId)).filter((row) => row.status === 'failed')).toHaveLength(4);
    const fourth = await follow(main);
    await round();
    expect(await deliveryOf(fourth.rows[0]!.id)).toBeUndefined();
    expect(fake.checks).toHaveLength(3);

    // Pelo botão a equipe tenta mesmo assim, e o erro diz o que houve.
    expect(await send(main, fourth.rows[0]!.id)).toMatchObject({ status: 503, body: { code: 'WHATSAPP_UNAVAILABLE', error: 'O WhatsApp não enviou a mensagem. Tente de novo.' } });
    expect((await patientTokens(fourth.rows[0]!.id)).filter((token) => !token.revokedAt)).toHaveLength(1);

    fake.send = 'maybe';
    await age(second.rows[0]!.id);
    const doubt = await send(main, second.rows[0]!.id);
    expect(doubt).toMatchObject({ status: 503, body: { code: 'WHATSAPP_UNAVAILABLE' } });
    expect(doubt.body.error).toContain('não confirmou o envio');
    expect((await readOf(main, second.id))[0]!.whatsapp).toEqual({ status: 'unconfirmed', sentAt: null, linkRevoked: false });
    // Na dúvida o link fica, e o clique repetido não manda outro.
    expect((await patientTokens(second.rows[0]!.id)).filter((token) => !token.revokedAt)).toHaveLength(2);
    fake.send = 'ok';
    expect((await send(main, second.rows[0]!.id)).body.error).toContain('não confirmou o envio');
    expect(fake.sent).toHaveLength(0);
    await age(third.rows[0]!.id);
    expect((await send(main, third.rows[0]!.id)).status).toBe(200);
  }, 120_000);

  it('não repete o envio que uma queda deixou pela metade', async () => {
    await auto(main, true);
    const followup = await follow(main);
    await getDatabase().insert(whatsappContractDeliveries).values({ tenantId: main.tenantId, followupContractId: followup.rows[0]!.id, status: 'sending', updatedAt: new Date(Date.now() - 10 * 60_000) });
    await round();
    expect(fake.sent).toHaveLength(0);
    expect(await deliveriesOf(main.tenantId)).toMatchObject([{ status: 'failed', errorCode: 'interrupted' }]);
    expect((await readOf(main, followup.id))[0]!.whatsapp).toEqual({ status: 'unconfirmed', sentAt: null, linkRevoked: false });
  }, 120_000);

  it('responde cada impedimento do botão com o código dele', async () => {
    const followup = await follow(main);
    const contractId = followup.rows[0]!.id;

    fake.answer = () => null;
    expect(await send(main, contractId)).toMatchObject({ status: 409, body: { code: 'NO_WHATSAPP' } });
    expect((await readOf(main, followup.id))[0]!.whatsapp).toEqual({ status: 'failed', sentAt: null, linkRevoked: false });
    expect(await patientTokens(contractId)).toHaveLength(1);
    fake.answer = (forms) => `${forms[0]!.slice(1)}@s.whatsapp.net`;

    fake.checkFails = true;
    expect(await send(main, contractId)).toMatchObject({ status: 503, body: { code: 'WHATSAPP_UNAVAILABLE' } });
    fake.checkFails = false;
    fake.down = true;
    expect(await send(main, contractId)).toMatchObject({ status: 503, body: { code: 'WHATSAPP_UNAVAILABLE' } });
    fake.down = false;

    Object.assign(fake.of(main.tenantId), { connected: false, loggedIn: false });
    expect(await send(main, contractId)).toMatchObject({ status: 409, body: { code: 'WHATSAPP_NOT_CONNECTED' } });
    await getDatabase().delete(clinicWhatsapp).where(eq(clinicWhatsapp.tenantId, main.tenantId));
    expect(await send(main, contractId)).toMatchObject({ status: 409, body: { code: 'WHATSAPP_NOT_CONNECTED' } });
    fake.instances.clear();
    await connect(main);

    // Outro processo está com a vez de enviar.
    await getDatabase().update(clinicWhatsapp).set({ sendingUntil: new Date(Date.now() + 60_000) }).where(eq(clinicWhatsapp.tenantId, main.tenantId));
    expect(await send(main, contractId)).toMatchObject({ status: 503, body: { code: 'WHATSAPP_UNAVAILABLE' } });
    await auto(main, true);
    await follow(main);
    await round();
    expect(fake.sent).toHaveLength(0);
    // O prazo de um processo que caiu expira sozinho.
    await getDatabase().update(clinicWhatsapp).set({ sendingUntil: new Date(Date.now() - 1000) }).where(eq(clinicWhatsapp.tenantId, main.tenantId));
    expect((await send(main, contractId)).status).toBe(200);

    await getDatabase().update(patients).set({ phoneCiphertext: null, phoneNonce: null, phoneKeyVersion: null }).where(eq(patients.id, followup.patientId));
    await age(contractId);
    expect(await send(main, contractId)).toMatchObject({ status: 409, body: { code: 'PATIENT_PHONE_MISSING' } });
    for (const id of [randomUUID(), 'nao-e-um-id']) expect((await send(main, id)).status).toBe(404);
  }, 120_000);

  it('limita os envios seguidos da clínica', async () => {
    const own = await clinic('limit');
    await connect(own);
    const { rows } = await follow(own);
    const statuses: number[] = [];
    // Cliques repetidos não gastam o limite.
    for (let attempt = 0; attempt < 25; attempt++) statuses.push((await send(own, rows[0]!.id)).status);
    expect(fake.sent).toHaveLength(1);
    for (let attempt = 0; attempt < 20; attempt++) {
      await age(rows[0]!.id);
      statuses.push((await send(own, rows[0]!.id)).status);
    }
    expect(statuses.slice(0, -1).every((status) => status === 200)).toBe(true);
    expect(statuses.at(-1)).toBe(429);
    expect(fake.sent).toHaveLength(20);
  }, 120_000);

  it('respeita o perfil, o plano e a clínica de cada um', async () => {
    const followup = await follow(main);
    const contractId = followup.rows[0]!.id;
    const reception = await addIntegrationMember(app, main.tenantId, 'reception');
    expect((await send(main, contractId, reception.headers)).status).toBe(403);
    expect((await call(null, 'POST', `/api/followup-contracts/${contractId}/whatsapp`)).status).toBe(401);

    const other = await clinic('neighbor');
    expect((await send(other, contractId)).status).toBe(404);
    expect(await deliveriesOf(other.tenantId)).toEqual([]);
    await connect(other);
    await auto(other, true);
    await round();
    expect(fake.sent).toHaveLength(0);

    const professional = await addIntegrationMember(app, main.tenantId, 'professional');
    expect((await send(main, contractId, professional.headers)).status).toBe(200);
    await age(contractId);

    await auto(main, true);
    await follow(main);
    for (const featureId of ['contracts.patient_signatures', 'whatsapp.automation', 'catalog.clinical_plans']) {
      await revoke(main.tenantId, featureId);
      expect(await send(main, contractId)).toMatchObject({ status: 403, body: { code: 'SAAS_CAPABILITY_REQUIRED' } });
      await round();
      expect(fake.sent).toHaveLength(1);
      await getDatabase().delete(clinicEntitlements).where(eq(clinicEntitlements.tenantId, main.tenantId));
    }
    await revoke(main.tenantId, 'contracts.patient_signatures');
    await auto(main, false);
    expect((await call(main.headers(), 'PATCH', '/api/whatsapp', { autoContract: true })).status).toBe(403);
    await getDatabase().delete(clinicEntitlements).where(eq(clinicEntitlements.tenantId, main.tenantId));
  }, 180_000);

  it('confirmação e contrato dividem o mesmo ritmo, e o plano é relido a cada mensagem, mesmo avisado por uma requisição', async () => {
    await auto(main, true);
    const { id: procedureId } = await ok(main.headers(), 'POST', '/api/procedures', { name: 'Peeling', durationMinutes: 30, priceCents: 1000 });
    const appointmentPatient = await newPatient(main);
    await ok(main.headers(), 'POST', '/api/appointments', { patientId: appointmentPatient.id, startsAt: at('2031-05-08', '09:00'), endsAt: at('2031-05-08', '10:00'), items: [{ procedureId }], fitIn: true });
    await follow(main);
    const events: string[] = [];
    let inFlight = 0, overlap = 0;
    fake.beforeCheck = async () => { overlap = Math.max(overlap, ++inFlight); await Bun.sleep(20); inFlight--; events.push('mensagem'); };
    await round(WEDNESDAY, { gapMs: () => 30_000, sleep: async (ms) => { events.push(`espera ${ms}`); } });
    expect(events).toEqual(['mensagem', 'espera 30000', 'mensagem']);
    // O contrato passa na frente.
    expect(fake.sent.map((message) => message.body.includes('/assinatura/'))).toEqual([true, false]);
    expect(overlap).toBe(1);

    // O botão espera a vez: nunca duas consultas ao mesmo tempo pelo número.
    overlap = 0;
    const manual = await follow(main);
    await follow(main);
    await Promise.all([round(), send(main, manual.rows[0]!.id)]);
    expect(overlap).toBe(1);

    // Avisado de dentro de uma requisição, o envio não herda o plano que ela memorizou.
    fake.beforeCheck = null;
    fake.sent = [];
    const sender = createWhatsappSender({
      now: () => WEDNESDAY, gapMs: () => 0,
      sleep: async () => { await revoke(main.tenantId, 'whatsapp.automation'); },
    });
    await follow(main);
    await follow(main);
    const ticks: Array<Promise<unknown>> = [];
    onContractsReady((tenantId) => { ticks.push(sender.tick(tenantId).then((result) => result.done)); });
    await ok(main.headers(), 'POST', `/api/followup-contracts/${(await follow(main)).rows[0]!.id}/reprocess`, {});
    await Promise.all(ticks);
    expect(fake.sent).toHaveLength(1);
    await getDatabase().delete(clinicEntitlements).where(eq(clinicEntitlements.tenantId, main.tenantId));
  }, 180_000);

  describe('telefone corrigido no cadastro', () => {
    // Clínica própria: o limite de envios pelo botão é por clínica.
    beforeAll(async () => { main = await clinic('phones'); });

    it('corrigir o telefone antes de usarem o código: grava os dígitos novos, revoga os links na hora e não envia nada', async () => {
      const followup = await follow(main, main.double);
      const [first, second] = followup.rows;
      // Pelo botão, com o relógio de verdade: o envio de logo depois cai no intervalo do clique repetido.
      for (const row of followup.rows) expect((await send(main, row.id)).status).toBe(200);
      const sent = fake.sent.map((message) => tokensIn(message.body)[0]!);
      expect(sent).toHaveLength(2);
      await auto(main, true);
      const manual = await copied(second!.id);
      expect((await whatsappOf(followup.id))!.status).toBe('sent');
      expect((await readOf(main, followup.id)).map((contract) => contract.whatsapp!.linkRevoked)).toEqual([false, false]);

      // Só o DDD muda: os quatro últimos dígitos são os mesmos, e ainda assim o número é outro.
      const phone = `88${followup.phone.slice(2)}`;
      fake.sent = [];
      fake.checks = [];
      expect(await correct(followup.patientId, phone)).toBe(2);
      for (const token of [sent[0]!, manual]) await dead(token, phone);
      for (const contract of [first!, second!]) {
        expect(await liveTokens(contract.id)).toEqual([]);
        const events = await phoneEvents(contract.id);
        // Exatamente estes campos: nada de telefone, nem de pedaço ou resumo dele.
        expect(events.map((event) => event.metadata)).toEqual([{ followupContractId: contract.id, channel: 'cadastro', actor: { role: 'clinic' }, userId: expect.any(String) }]);
      }
      expect((await readOf(main, followup.id)).map((contract) => contract.whatsapp!.linkRevoked)).toEqual([true, true]);
      // A rodada não trata como documento novo.
      await round();
      expect(fake.sent).toEqual([]);
      expect(fake.checks).toEqual([]);

      // Pelo botão, logo depois do primeiro envio: vai para o número novo.
      expect((await send(main, first!.id)).status).toBe(200);
      expect(fake.sent[0]!.phone).toBe(`55${phone}@s.whatsapp.net`);
      expect((await readOf(main, followup.id)).find((contract) => contract.id === first!.id)!.whatsapp!.linkRevoked).toBe(false);
      expect(await verify(tokensIn(fake.sent[0]!.body)[0]!, phone)).toBe(200);
      expect(await phoneEvents(first!.id)).toHaveLength(1);

      // Com outros dígitos, o código pedido passa a ser o novo.
      const another = otherPhone();
      const next = await follow(main);
      expect(await correct(next.patientId, another)).toBe(1);
      expect(await asksFor(next.rows[0]!.id, another)).toBe(true);
      const fresh = await copied(next.rows[0]!.id);
      expect(await verify(fresh, next.phone)).toBe(403);
      expect(await verify(fresh, another)).toBe(200);
    }, 120_000);

    it('o mesmo número escrito de outro jeito não é troca', async () => {
      const followup = await follow(main);
      const contractId = followup.rows[0]!.id;
      const token = await copied(contractId);
      const identity = await identityOf(contractId);
      const [, ddd, rest] = /^(\d{2})(\d+)$/.exec(followup.phone)!;
      // Com 55, com pontuação, sem o nono dígito e de volta.
      for (const phone of [`55${followup.phone}`, `+55 (${ddd}) ${rest!.slice(0, 5)}-${rest!.slice(5)}`, `${ddd}${rest!.slice(1)}`, `55${ddd}${rest!.slice(1)}`, followup.phone]) {
        expect(await correct(followup.patientId, phone)).toBe(0);
      }
      expect((await ok(main.headers(), 'PUT', `/api/patients/${followup.patientId}`, { fullName: 'Marieta Prado' })).revokedContractLinks).toBe(0);
      expect(await identityOf(contractId)).toEqual(identity);
      expect(await phoneEvents(contractId)).toEqual([]);
      expect(await verify(token, followup.phone)).toBe(200);
    }, 120_000);

    it('com o código já usado, a página aberta para na hora e um link novo pede o número novo', async () => {
      const followup = await follow(main);
      const contractId = followup.rows[0]!.id;
      await send(main, contractId);
      const [token] = tokensIn(fake.sent[0]!.body);
      expect(await verify(token!, followup.phone)).toBe(200);
      const confirmation = await prepare(token!);
      const phone = otherPhone();
      expect(await correct(followup.patientId, phone)).toBe(1);

      await dead(token!, followup.phone);
      expect((await call(null, 'POST', `/public/signatures/${token}/confirm`, confirmation)).status).toBe(404);
      expect((await call(null, 'POST', `/public/signatures/${token}/preview`, { ...confirmation.evidence, previewOnly: true })).status).toBe(404);
      expect(await asksFor(contractId, phone)).toBe(true);
      expect((await phoneEvents(contractId)).map((event) => event.metadata)).toEqual([{ followupContractId: contractId, channel: 'cadastro', actor: { role: 'clinic' }, previousCodeUsed: true, userId: expect.any(String) }]);
      expect((await patientOf(contractId)).status).toBe('pending');
      expect((await whatsappOf(followup.id))!.linkRevoked).toBe(true);
      expect((await send(main, contractId)).status).toBe(200);
      expect(await verify(tokensIn(fake.sent[1]!.body)[0]!, phone)).toBe(200);
    }, 120_000);

    it('com a clínica já tendo assinado, corrigir o telefone não vira beco sem saída: o paciente assina pelo número novo', async () => {
      const followup = await follow(main);
      const contractId = followup.rows[0]!.id;
      const representative = (await participantsOf(contractId)).find((person) => person.role === 'professional')!;
      // A clínica assina primeiro, pela sessão.
      const history = () => ok(main.headers(), 'GET', `/api/signature-history?followupContractId=${contractId}`);
      const { document } = await history();
      const evidence = { documentId: document.id, baseRevisionId: document.currentRevisionId, signaturePng: PNG, placement: { pageIndex: 0, x: 0.5, y: 0.2, width: 0.25, height: 0.12 }, idempotencyKey: randomUUID(), confirmed: true, acceptanceText: 'Li e aceito' };
      const preview = await app.request(`/api/signature-participants/${representative.id}/preview`, { method: 'POST', headers: { 'content-type': 'application/json', ...main.headers() }, body: JSON.stringify({ ...evidence, previewOnly: true }) });
      expect(preview.status).toBe(200);
      await ok(main.headers(), 'POST', `/api/signature-participants/${representative.id}/confirm`, { evidence: { ...evidence, previewHash: preview.headers.get('etag')!.replaceAll('"', '') } });
      const clinicRecords = async () => ({
        evidence: await getDatabase().select().from(signatureEvidence).where(eq(signatureEvidence.participantId, representative.id)),
        revisions: await getDatabase().select().from(signatureRevisions).where(eq(signatureRevisions.participantId, representative.id)),
        operations: await getDatabase().select().from(signatureOperations).where(eq(signatureOperations.participantId, representative.id)),
        // `completed` é o fim do processo, gravado para os dois quando o paciente assina.
        events: (await getDatabase().select().from(signatureEvents).where(eq(signatureEvents.participantId, representative.id))).filter((event) => event.type !== 'completed'),
        participant: (await participantsOf(contractId)).find((person) => person.id === representative.id),
      });
      const signedByClinic = await clinicRecords();

      // Quem recebeu no número errado passou pelos dígitos (os do número dele) e parou na prévia.
      const wrong = await copied(contractId);
      expect(await verify(wrong, followup.phone)).toBe(200);
      const started = await prepare(wrong);
      const phone = otherPhone();
      expect(await correct(followup.patientId, phone)).toBe(1);
      await dead(wrong, followup.phone);

      expect((await send(main, contractId)).status).toBe(200);
      const [fresh] = tokensIn(fake.sent[0]!.body);
      expect(await verify(fresh!, followup.phone)).toBe(403);
      expect(await verify(fresh!, phone)).toBe(200);
      // A prévia feita com o número antigo não conclui nem pelo link novo.
      expect((await call(null, 'POST', `/public/signatures/${fresh}/confirm`, started)).status).toBe(409);
      expect(await ok({}, 'POST', `/public/signatures/${fresh}/confirm`, await prepare(fresh!))).toMatchObject({ signed: true, processCompleted: true });

      expect((await participantsOf(contractId)).map((person) => person.status)).toEqual(['signed', 'signed']);
      expect(await clinicRecords()).toEqual(signedByClinic);
      const after = await history();
      expect(after.document.revisions.map((revision: any) => revision.version)).toEqual([1, 2, 3]);
      expect(after.document.revisions.map((revision: any) => revision.parentRevisionId)).toEqual([null, after.document.revisions[0].id, after.document.revisions[1].id]);
      const labels = after.events.map((event: any) => event.label);
      expect(labels).toContain('Telefone de confirmação atualizado');
      expect((await phoneEvents(contractId)).map((event) => (event.metadata as { previousCodeUsed?: boolean }).previousCodeUsed)).toEqual([true]);
      // Assinado, o link em que o número errado passou pelos dígitos continua sem mostrar nada.
      await dead(wrong, followup.phone);
      for (const path of ['', '/pdf', '/history']) expect((await app.request(`/public/signatures/${fresh}${path}`)).status).toBe(200);
    }, 180_000);

    it('telefone apagado revoga os links e não toca nos dígitos', async () => {
      const followup = await follow(main);
      const contractId = followup.rows[0]!.id;
      const token = await copied(contractId);
      const identity = await identityOf(contractId);
      expect(await correct(followup.patientId, null)).toBe(1);
      await dead(token, followup.phone);
      expect(await identityOf(contractId)).toEqual(identity);
      expect(await phoneEvents(contractId)).toEqual([]);
      expect((await send(main, contractId)).body.code).toBe('PATIENT_PHONE_MISSING');
      expect(await correct(followup.patientId, null)).toBe(0);
    }, 120_000);

    it('o que já foi assinado não muda', async () => {
      const followup = await follow(main, main.double);
      const [signed, waiting] = followup.rows;
      const token = await copied(signed!.id);
      expect(await verify(token, followup.phone)).toBe(200);
      await ok({}, 'POST', `/public/signatures/${token}/confirm`, await prepare(token));
      const identity = await identityOf(signed!.id);
      const tokens = await patientTokens(signed!.id);

      expect(await correct(followup.patientId, otherPhone())).toBe(1);
      expect(await identityOf(signed!.id)).toEqual(identity);
      expect(await patientTokens(signed!.id)).toEqual(tokens);
      expect(await phoneEvents(signed!.id)).toEqual([]);
      for (const path of ['', '/pdf']) expect((await app.request(`/public/signatures/${token}${path}`)).status).toBe(200);
      expect(await phoneEvents(waiting!.id)).toHaveLength(1);
    }, 120_000);

    it('a recepção e o profissional revogam ao corrigir, e uma clínica não toca na outra', async () => {
      const followup = await follow(main);
      const contractId = followup.rows[0]!.id;
      const token = await copied(contractId);
      const identity = await identityOf(contractId);

      const neighbor = await clinic('phone-neighbor');
      expect((await call(neighbor.headers(), 'PUT', `/api/patients/${followup.patientId}`, { phone: otherPhone() })).status).toBe(404);
      expect((await call(null, 'PUT', `/api/patients/${followup.patientId}`, { phone: otherPhone() })).status).toBe(401);
      expect(await identityOf(contractId)).toEqual(identity);
      expect((await liveTokens(contractId)).length).toBeGreaterThan(0);
      expect(await opens(token)).toBe(true);

      const reception = await addIntegrationMember(app, main.tenantId, 'reception');
      expect(await correct(followup.patientId, otherPhone(), reception.headers)).toBe(1);
      await dead(token, followup.phone);
      const professional = await addIntegrationMember(app, main.tenantId, 'professional');
      await copied(contractId);
      expect(await correct(followup.patientId, otherPhone(), professional.headers)).toBe(1);
    }, 180_000);

    it('correção e assinatura ao mesmo tempo: uma espera a outra, sem deadlock', async () => {
      const ready = async () => {
        const followup = await follow(main);
        const token = await copied(followup.rows[0]!.id);
        expect(await verify(token, followup.phone)).toBe(200);
        return { ...followup, contractId: followup.rows[0]!.id, token, confirmation: await prepare(token) };
      };
      const put = (patientId: string) => call(main.headers(), 'PUT', `/api/patients/${patientId}`, { phone: otherPhone() });

      // A assinatura chega primeiro e já está promovendo: termina, e a correção encontra o contrato assinado.
      const winner = await ready();
      await holding(LOCK_DOCUMENT, winner.contractId, async (blocked, release) => {
        const confirm = call(null, 'POST', `/public/signatures/${winner.token}/confirm`, winner.confirmation);
        await blocked(1);
        const correction = put(winner.patientId);
        await blocked(2);
        await release();
        expect((await confirm).status).toBe(200);
        expect(await correction).toMatchObject({ status: 200, body: { revokedContractLinks: 0 } });
      });
      expect((await patientOf(winner.contractId)).status).toBe('signed');

      // A correção entra na fila antes de a assinatura ser gravada: a assinatura é recusada.
      const loser = await ready();
      await holding(LOCK_CONTRACT, loser.contractId, async (blocked, release) => {
        const confirm = call(null, 'POST', `/public/signatures/${loser.token}/confirm`, loser.confirmation);
        await blocked(1);
        const correction = put(loser.patientId);
        await blocked(2);
        await release();
        expect((await confirm).status).toBe(404);
        expect(await correction).toMatchObject({ status: 200, body: { revokedContractLinks: 1 } });
      });
      expect((await patientOf(loser.contractId)).status).toBe('pending');
      expect(await asksFor(loser.contractId, loser.phone)).toBe(false);
    }, 180_000);

    it('quem digita o código ou pede um link durante a correção vê um estado ou o outro', async () => {
      const open = async () => {
        const followup = await follow(main);
        const contractId = followup.rows[0]!.id;
        const token = await copied(contractId);
        const [live] = (await liveTokens(contractId)).filter((row) => row.tokenHash === sha256(token));
        return { ...followup, contractId, token, tokenId: live!.id };
      };
      const put = (patientId: string, phone: string) => call(main.headers(), 'PUT', `/api/patients/${patientId}`, { phone });

      // Os dígitos chegam antes: conferem, e a correção encerra o link logo depois.
      const used = await open();
      await holding(LOCK_CONTRACT, used.contractId, async (blocked, release) => {
        const typed = verify(used.token, used.phone);
        await blocked(1);
        const correction = put(used.patientId, otherPhone());
        await blocked(2);
        await release();
        expect(await typed).toBe(200);
        expect((await correction).status).toBe(200);
      });
      expect(await asksFor(used.contractId, used.phone)).toBe(false);
      await dead(used.token, used.phone);

      // A correção chega antes: o link já não confere nada, e o copiado em seguida pede os dígitos novos.
      const late = await open();
      const phone = otherPhone();
      await holding(LOCK_TOKEN, late.tokenId, async (blocked, release) => {
        const correction = put(late.patientId, phone);
        await blocked(1);
        const typed = verify(late.token, late.phone);
        const fresh = copied(late.contractId);
        await blocked(3);
        await release();
        expect((await correction).status).toBe(200);
        expect(await typed).toBe(404);
        expect(await verify(await fresh, phone)).toBe(200);
      });
    }, 180_000);

    it('enviar, corrigir e enviar de novo: a segunda mensagem vai para o número novo, e o clique repetido continua valendo', async () => {
      const followup = await follow(main);
      const contractId = followup.rows[0]!.id;
      const first = await send(main, contractId);
      expect(first.status).toBe(200);
      // O "Copiar link" feito depois da correção não faz o envio antigo contar como o de agora.
      const phone = await changePhone(followup.patientId);
      await copied(contractId);
      expect((await send(main, contractId)).status).toBe(200);
      expect(fake.sent.map((message) => message.phone)).toEqual([`55${followup.phone}@s.whatsapp.net`, `55${phone}@s.whatsapp.net`]);
      expect(await verify(tokensIn(fake.sent[1]!.body)[0]!, phone)).toBe(200);
      expect((await send(main, contractId)).status).toBe(200);
      expect(fake.sent).toHaveLength(2);

      // Sem confirmação do envio: a recusa de repetir também só vale enquanto o link dele abre.
      const doubtful = await follow(main);
      fake.send = 'maybe';
      expect((await send(main, doubtful.rows[0]!.id)).body.error).toContain('não confirmou o envio');
      expect((await send(main, doubtful.rows[0]!.id)).body.error).toContain('não confirmou o envio');
      fake.send = 'ok';
      const corrected = await changePhone(doubtful.patientId);
      expect((await send(main, doubtful.rows[0]!.id)).status).toBe(200);
      expect(fake.sent.at(-1)!.phone).toBe(`55${corrected}@s.whatsapp.net`);
    }, 120_000);

    it('o que com certeza não saiu para o número errado vai sozinho para o corrigido, uma vez', async () => {
      await auto(main, true);
      fake.answer = () => null;
      const followup = await follow(main, main.double);
      await round();
      expect((await deliveriesOf(main.tenantId)).map((row) => row.errorCode)).toEqual(['no_whatsapp', 'no_whatsapp']);
      fake.answer = (forms) => `${forms[0]!.slice(1)}@s.whatsapp.net`;
      const phone = await changePhone(followup.patientId);
      expect(await deliveriesOf(main.tenantId)).toEqual([]);
      expect(fake.sent).toEqual([]);
      await round();
      await round();
      expect(fake.sent.map((message) => message.phone)).toEqual([`55${phone}@s.whatsapp.net`]);
      expect(tokensIn(fake.sent[0]!.body)).toHaveLength(2);

      // Recusa do serviço: também não saiu nada.
      fake.send = 'refused';
      const refused = await follow(main);
      await round();
      expect((await deliveryOf(refused.rows[0]!.id))!.errorCode).toBe('rejected');
      fake.send = 'ok';
      await changePhone(refused.patientId);
      expect(await deliveryOf(refused.rows[0]!.id)).toBeUndefined();

      // Corrigido com o envio em andamento, que depois falha.
      fake.send = 'refused';
      let during = '';
      fake.beforeSend = async () => { fake.beforeSend = null; during = await changePhone(refused.patientId); };
      await round();
      expect(await deliveryOf(refused.rows[0]!.id)).toBeUndefined();
      fake.send = 'ok';
      fake.sent = [];
      await round();
      expect(fake.sent.map((message) => message.phone)).toEqual([`55${during}@s.whatsapp.net`]);

      // Na dúvida o link pode ter saído: o registro fica e nada vai sozinho.
      fake.send = 'maybe';
      const doubtful = await follow(main);
      await round();
      fake.send = 'ok';
      fake.sent = [];
      await changePhone(doubtful.patientId);
      await round();
      expect((await deliveryOf(doubtful.rows[0]!.id))!.errorCode).toBe('timeout');
      expect(fake.sent).toEqual([]);
    }, 180_000);

    it('publicar uma versão e corrigir o telefone ao mesmo tempo, com dois acompanhamentos, não dá deadlock', async () => {
      const own = await clinic('phone-publish');
      const [model] = await getDatabase().select({ id: contracts.id }).from(contracts).where(and(eq(contracts.tenantId, own.tenantId), eq(contracts.title, 'Contrato de prestação')));
      // Dois acompanhamentos abertos do mesmo paciente, de planos diferentes com o mesmo modelo.
      const patient = await newPatient(own);
      const open: Array<{ id: string; contractId: string }> = [];
      for (const planId of [own.single, own.double]) {
        const { id } = await ok(own.headers(), 'POST', '/api/followups', { patientId: patient.id, offerType: 'plan', offerId: planId });
        open.push({ id, contractId: (await generated(id))[0]!.id });
      }
      const patientId = patient.id;
      // O de menor id é o primeiro que a publicação costuma mexer. Parada nele, ela já tem de estar com os dois.
      const held = open.sort((a, b) => a.id.localeCompare(b.id))[0]!.contractId;
      const bytes = docx('Versão nova: {patient.name}');
      const intent = await ok(own.headers(), 'POST', `/api/contracts/${model!.id}/draft/presign`, {});
      expect((await fetch(intent.uploadUrl, { method: 'PUT', headers: { 'content-type': DOCX }, body: bytes })).ok).toBe(true);
      await ok(own.headers(), 'PUT', `/api/contracts/${model!.id}/draft`, { objectKey: intent.objectKey, contentType: DOCX, contentHash: sha256(bytes), size: bytes.byteLength });

      await holding(LOCK_CONTRACT, held, async (blocked, release) => {
        const publishing = call(own.headers(), 'POST', `/api/contracts/${model!.id}/publish`, {});
        await blocked(1);
        const correction = call(own.headers(), 'PUT', `/api/patients/${patientId}`, { phone: otherPhone() });
        await blocked(2);
        await release();
        expect((await publishing).status).toBeLessThan(300);
        expect((await correction).status).toBe(200);
      });
      // A geração em segundo plano termina antes da limpeza.
      for (const row of await getDatabase().select({ id: followups.id }).from(followups).where(and(eq(followups.patientId, patientId), sql`${followups.status} <> 'cancelled'`))) await generated(row.id);
    }, 180_000);
  });
});
