/** Consentimento nos formulários públicos (spec H, ADR 0023). */
import { afterAll, beforeAll, expect, it } from 'bun:test';
import { eq, inArray } from 'drizzle-orm';
import { LEGAL_VERSION } from '@clinicare/config/legal';
import {
  anamneses, anamnesisProcedures, anamnesisVersions, appliedAnamneses, appointmentConfirmations, appointmentItems, appointments, closeDatabase,
  crmOpportunities, crmOpportunityEvents, getDatabase, migrateDatabase, patients, procedures, publicConsents, tenants,
} from '@clinicare/db';
import { app } from './app';
import { confirmPresence } from './appointment-confirmations';
import { civilDateOf, nextCivilDate } from './civil-date';
import { saveAnamnesisDraft, submitPublicAnamnesis } from './clinical';
import { createSiteOpportunity } from './crm';
import {
  assertSafeIntegrationDatabase, cleanupIntegrationClinics, grantIntegrationPlan, integration, provisionIntegrationClinic, type IntegrationClinic,
} from './integration-support';

const ACCEPTED = { consent: true, consentVersion: LEGAL_VERSION };
/** O que não vale como consentimento, e o código de cada recusa. */
const REFUSED: Array<[Record<string, unknown>, string]> = [
  [{}, 'CONSENT_REQUIRED'],
  [{ consent: false, consentVersion: LEGAL_VERSION }, 'CONSENT_REQUIRED'],
  [{ consent: 'true', consentVersion: LEGAL_VERSION }, 'CONSENT_REQUIRED'],
  [{ consent: true }, 'CONSENT_VERSION_UNKNOWN'],
  [{ consent: true, consentVersion: '2000-01-01' }, 'CONSENT_VERSION_UNKNOWN'],
];

let admin: IntegrationClinic;
let ipCounter = 0;
let appointmentHour = 7;
/** Cada chamada pública vem de um IP, para o limite por IP não interferir. */
const nextIp = () => `198.51.${Math.floor(++ipCounter / 250)}.${(ipCounter % 250) + 1}`;
const siteSlug = `consentimento-${crypto.randomUUID().slice(0, 8)}`;

async function call(headers: Record<string, string> | null, method: string, path: string, body?: unknown) {
  const response = await app.request(path, {
    method,
    headers: { 'content-type': 'application/json', 'x-forwarded-for': nextIp(), ...headers },
    ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
  });
  const text = await response.text();
  return { status: response.status, body: text.startsWith('{') || text.startsWith('[') ? JSON.parse(text) : null, text };
}

const db = () => getDatabase();
const consents = async () => db().select().from(publicConsents).where(eq(publicConsents.tenantId, admin.tenantId));
const consentsOf = async (column: 'appliedAnamnesisId' | 'appointmentId' | 'opportunityId', id: string) => (await consents()).filter((row) => row[column] === id);
const appliedRow = async (id: string) => (await db().select().from(appliedAnamneses).where(eq(appliedAnamneses.id, id)))[0]!;
const confirmationRows = (appointmentId: string) => db().select().from(appointmentConfirmations).where(eq(appointmentConfirmations.appointmentId, appointmentId));
const opportunities = () => db().select().from(crmOpportunities).where(eq(crmOpportunities.tenantId, admin.tenantId));

async function newPatient() {
  const created = await call(admin.headers(), 'POST', '/api/patients', { fullName: 'Paciente do consentimento', phone: `859${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}` });
  expect(created.status).toBe(201);
  return created.body.id as string;
}

async function newProcedure() {
  const id = crypto.randomUUID();
  await db().insert(procedures).values({ id, tenantId: admin.tenantId, name: 'Peeling', durationMinutes: 30, priceCents: 1000, sessionSchema: { type: 'object', properties: {} } });
  return id;
}

async function anamnesisLink(patientId: string) {
  const procedureId = await newProcedure();
  const anamnesisId = crypto.randomUUID();
  await db().insert(anamneses).values({ id: anamnesisId, tenantId: admin.tenantId, title: 'Ficha de saúde' });
  await db().insert(anamnesisVersions).values({ tenantId: admin.tenantId, anamnesisId, version: 1, schema: { type: 'object', properties: {} } });
  await db().insert(anamnesisProcedures).values({ tenantId: admin.tenantId, anamnesisId, procedureId });
  const applied = await call(admin.headers(), 'POST', '/api/patient-anamneses', { patientId, anamnesisId, procedureId });
  expect(applied.status).toBe(201);
  const link = await call(admin.headers(), 'POST', '/api/anamnesis-requests', { patientAnamnesisId: applied.body.id });
  expect(link.status).toBe(201);
  return { appliedId: applied.body.id as string, token: (link.body.url as string).split('/').at(-1)! };
}

async function confirmationLink(patientId: string) {
  const procedureId = await newProcedure();
  // Uma hora por agendamento: horários sobrepostos são recusados.
  const startsAt = new Date(`${nextCivilDate(civilDateOf(new Date()))}T${String(++appointmentHour).padStart(2, '0')}:00:00-03:00`);
  const created = await call(admin.headers(), 'POST', '/api/appointments', {
    patientId, startsAt: startsAt.toISOString(), endsAt: new Date(startsAt.getTime() + 3_600_000).toISOString(), items: [{ procedureId }],
  });
  expect(created.status).toBe(201);
  const link = await call(admin.headers(), 'POST', `/api/appointments/${created.body.id}/confirmation-link`);
  expect(link.status).toBe(201);
  return { appointmentId: created.body.id as string, token: (link.body.url as string).split('/').at(-1)! };
}

integration('consentimento nos formulários públicos', () => {
  beforeAll(async () => {
    assertSafeIntegrationDatabase();
    await migrateDatabase();
    admin = await provisionIntegrationClinic(app, 'consents');
    await grantIntegrationPlan(admin.tenantId, 'pro');
  });

  afterAll(async () => {
    const tenantIds = [admin.tenantId];
    for (const table of [publicConsents, crmOpportunityEvents, crmOpportunities, appointmentConfirmations, appointmentItems, appointments, appliedAnamneses, anamnesisProcedures, anamnesisVersions, anamneses, procedures, patients]) {
      await db().delete(table).where(inArray(table.tenantId, tenantIds));
    }
    await cleanupIntegrationClinics(tenantIds);
    await closeDatabase();
  });

  it('anamnese: sem consentimento nem o rascunho é gravado', async () => {
    const { appliedId, token } = await anamnesisLink(await newPatient());
    for (const [body, code] of REFUSED) {
      const saved = await call(null, 'PUT', `/public/anamnesis/${token}/draft`, { draft: { alergia: 'látex' }, ...body });
      const sent = await call(null, 'POST', `/public/anamnesis/${token}/submit`, { answers: { alergia: 'látex' }, ...body });
      expect([body, saved.status, saved.body.code, sent.status, sent.body.code]).toEqual([body, 400, code, 400, code]);
    }
    expect(await appliedRow(appliedId)).toMatchObject({ draftCiphertext: null, answersCiphertext: null, submittedAt: null });
    expect(await consentsOf('appliedAnamnesisId', appliedId)).toEqual([]);
  });

  it('anamnese: um aceite por versão, registrado junto do rascunho, e sem IP', async () => {
    const { appliedId, token } = await anamnesisLink(await newPatient());
    for (let index = 0; index < 2; index++) {
      expect((await call(null, 'PUT', `/public/anamnesis/${token}/draft`, { draft: { index }, ...ACCEPTED })).status).toBe(200);
    }
    expect((await call(null, 'POST', `/public/anamnesis/${token}/submit`, { answers: { index: 2 }, ...ACCEPTED })).status).toBe(201);
    const rows = await consentsOf('appliedAnamnesisId', appliedId);
    expect(rows).toEqual([{
      id: expect.any(String), tenantId: admin.tenantId, context: 'anamnesis', documentVersion: LEGAL_VERSION, acceptedAt: expect.any(Date),
      opportunityId: null, appliedAnamnesisId: appliedId, appointmentId: null,
    }]);
  });

  it('anamnese respondida dentro da clínica não pede consentimento', async () => {
    const { appliedId } = await anamnesisLink(await newPatient());
    expect((await call(admin.headers(), 'POST', `/api/patient-anamneses/${appliedId}/answers`, { answers: { a: 1 } })).status).toBe(201);
    expect(await consentsOf('appliedAnamnesisId', appliedId)).toEqual([]);
  });

  it('confirmação: recusa sem consentimento e registra uma vez', async () => {
    const { appointmentId, token } = await confirmationLink(await newPatient());
    const path = `/public/appointment-confirmations/${token}/confirm`;
    for (const [body, code] of REFUSED) {
      const refused = await call(null, 'POST', path, body);
      expect([body, refused.status, refused.body.code]).toEqual([body, 400, code]);
    }
    // Aba antiga, que confirmava sem corpo.
    expect((await call(null, 'POST', path)).body.code).toBe('CONSENT_REQUIRED');
    expect((await confirmationRows(appointmentId)).map((row) => row.confirmedAt)).toEqual([null]);
    expect(await consentsOf('appointmentId', appointmentId)).toEqual([]);

    expect((await call(null, 'POST', path, ACCEPTED)).status).toBe(200);
    expect((await call(null, 'POST', path, ACCEPTED)).status).toBe(200);
    expect((await consentsOf('appointmentId', appointmentId)).map((row) => [row.context, row.documentVersion])).toEqual([['appointment_confirmation', LEGAL_VERSION]]);
  });

  it('site: o formulário sem JavaScript envia o consentimento, que fica ligado à oportunidade', async () => {
    const slug = siteSlug;
    const content = { slug, title: 'Estética facial', description: 'Limpeza de pele.', about: 'Atendimento individual.', theme: 'vinho', hours: '8h às 18h', address: 'Rua das Flores, 120', instagram: null, whatsapp: '(88) 99999-0000', logoPlate: null, services: [] };
    const saved = await call(admin.headers(), 'PUT', '/api/clinic/site', content);
    expect([saved.status, saved.body?.code]).toEqual([200, undefined]);
    expect((await call(admin.headers(), 'POST', '/api/clinic/site/publish')).status).toBe(200);

    const page = (await call(null, 'GET', `/c/${slug}`)).text;
    const checkbox = /<input id="c-consent"[^>]*>/.exec(page)![0];
    expect(checkbox).not.toContain('checked');
    expect(checkbox).toContain('required');
    expect(page).toContain(`<input type="hidden" name="consentVersion" value="${LEGAL_VERSION}">`);
    expect(page).toContain(`href="/privacidade?clinica=${slug}"`);
    expect(page).not.toContain('<script');

    const submit = (fields: Record<string, string>) => call({ 'content-type': 'application/x-www-form-urlencoded' }, 'POST', `/c/${slug}`, new URLSearchParams(fields).toString());
    const form = { name: 'Marina Alves', phone: '(88) 98888-7777', consentVersion: LEGAL_VERSION };
    expect((await submit(form)).status).toBe(400);
    expect((await submit({ ...form, consent: '1', consentVersion: '' })).status).toBe(400);
    expect(await opportunities()).toEqual([]);

    expect((await submit({ ...form, consent: '1' })).status).toBe(303);
    const [opportunity] = await opportunities();
    expect((await consentsOf('opportunityId', opportunity!.id)).map((row) => [row.context, row.documentVersion])).toEqual([['site', LEGAL_VERSION]]);
  });

  // A versão vazia é recusada pelo banco: serve para o registro falhar depois de o dado já ter sido escrito.
  it('se o consentimento não puder ser registrado, o dado também não fica', async () => {
    const patientId = await newPatient();
    const link = await anamnesisLink(patientId);
    const confirmation = await confirmationLink(patientId);
    const before = (await opportunities()).length;

    await expect(saveAnamnesisDraft(link.token, { a: 1 }, '')).rejects.toThrow();
    await expect(submitPublicAnamnesis(link.token, { a: 1 }, '')).rejects.toThrow();
    await expect(confirmPresence(confirmation.token, '')).rejects.toThrow();
    await expect(createSiteOpportunity(admin.tenantId, { name: 'Sem registro', phone: '85933330000' }, '')).rejects.toThrow();

    expect(await appliedRow(link.appliedId)).toMatchObject({ draftCiphertext: null, submittedAt: null });
    expect((await confirmationRows(confirmation.appointmentId)).map((row) => row.confirmedAt)).toEqual([null]);
    expect((await opportunities()).length).toBe(before);
  });

  it('o banco exige exatamente uma referência', async () => {
    const link = await anamnesisLink(await newPatient());
    const confirmation = await confirmationLink(await newPatient());
    const base = { tenantId: admin.tenantId, documentVersion: LEGAL_VERSION, context: 'anamnesis' };
    for (const references of [{}, { appliedAnamnesisId: link.appliedId, appointmentId: confirmation.appointmentId }]) {
      await expect(db().insert(publicConsents).values({ ...base, ...references }).execute()).rejects.toMatchObject({ cause: { constraint: expect.stringMatching(/^public_consents_(one_reference|context_matches)$/) } });
    }
  });

  it('a identificação da controladora é pública e traz só o que o cadastro tem', async () => {
    const read = (clinic: string, from?: Record<string, string>) => call(from ?? null, 'GET', `/public/clinics/${clinic}/identification`);
    await db().update(tenants).set({ name: 'Clínica Bela', cnpj: null, address: null, phone: null }).where(eq(tenants.id, admin.tenantId));
    expect((await read(admin.tenantId)).body).toEqual({ name: 'Clínica Bela' });
    await db().update(tenants).set({ cnpj: '11222333000181', address: 'Rua das Flores, 120', phone: '88999990000' }).where(eq(tenants.id, admin.tenantId));
    const complete = { name: 'Clínica Bela', cnpj: '11222333000181', address: 'Rua das Flores, 120', phone: '88999990000' };
    expect((await read(admin.tenantId)).body).toEqual(complete);
    // Pelo endereço do site, publicado no teste do formulário.
    expect((await read(siteSlug)).body).toEqual(complete);

    for (const clinic of [crypto.randomUUID(), 'sem-site']) expect((await read(clinic)).status).toBe(404);
    await db().update(tenants).set({ active: false }).where(eq(tenants.id, admin.tenantId));
    expect([(await read(admin.tenantId)).status, (await read(siteSlug)).status]).toEqual([404, 404]);
    await db().update(tenants).set({ active: true }).where(eq(tenants.id, admin.tenantId));

    const from = { 'x-forwarded-for': '198.18.0.2' };
    let last = 0;
    for (let index = 0; index < 61; index++) last = (await read('sem-site', from)).status;
    expect(last).toBe(429);
  });

  it('os formulários por link apontam a política da própria clínica', async () => {
    const patientId = await newPatient();
    const anamnesis = await anamnesisLink(patientId);
    const confirmation = await confirmationLink(patientId);
    const expected = `/privacidade?clinica=${admin.tenantId}`;
    expect((await call(null, 'GET', `/public/anamnesis/${anamnesis.token}`)).body.privacyPath).toBe(expected);
    expect((await call(null, 'GET', `/public/appointment-confirmations/${confirmation.token}`)).body.privacyPath).toBe(expected);
  });

  it('consentimento não impede apagar o paciente', async () => {
    const patientId = await newPatient();
    const link = await anamnesisLink(patientId);
    expect((await call(null, 'PUT', `/public/anamnesis/${link.token}/draft`, { draft: { a: 1 }, ...ACCEPTED })).status).toBe(200);
    const removal = await call(admin.headers(), 'GET', `/api/patients/${patientId}/removal`);
    expect([removal.status, removal.body.action]).toEqual([200, 'erase']);
    expect(Object.keys(removal.body.records)).not.toContain('consents');
  });

  it('a anamnese por link tem limite por IP, contado antes de olhar o token', async () => {
    const from = { 'x-forwarded-for': '198.18.0.1' };
    const path = `/public/anamnesis/${'x'.repeat(43)}`;
    let last = 0;
    for (let index = 0; index < 60; index++) last = (await call(from, 'GET', path)).status;
    expect(last).toBe(404);
    const limited = await call(from, 'PUT', `${path}/draft`, { draft: {}, ...ACCEPTED });
    expect([limited.status, limited.body.code]).toEqual([429, 'RATE_LIMITED']);
    expect((await call(null, 'GET', path)).status).toBe(404);
  });
});
