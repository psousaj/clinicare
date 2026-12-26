import { LEGAL_VERSION } from '@clinicare/config/legal';
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { eq, inArray } from 'drizzle-orm';
import { ANAMNESIS_TEMPLATES } from '@clinicare/config/anamnesis-templates';
import { anamneses, anamnesisProcedures, anamnesisVersions, appliedAnamneses, closeDatabase, getDatabase, migrateDatabase, patients, procedures, procedureVersions, publicConsents } from '@clinicare/db';
import { app } from './app';
import { addIntegrationMember, assertSafeIntegrationDatabase, cleanupIntegrationClinics, grantIntegrationPlan, integration, provisionIntegrationClinic, type IntegrationClinic } from './integration-support';

const tenantIds = [crypto.randomUUID(), crypto.randomUUID()];
let clinic: IntegrationClinic;
let other: IntegrationClinic;

const call = (headers: Record<string, string>, path: string, method = 'GET', body?: unknown) =>
  app.request(path, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const request = (path: string, method = 'GET', body?: unknown) => call(clinic.headers(), path, method, body);
const json = async (response: Response | Promise<Response>) => (await response).json() as Promise<any>;

const sections = [{ id: 'saude', title: 'Saúde' }];
const boolean = (title: string, label?: string) => ({ title, type: 'boolean', 'x-kind': 'boolean', 'x-section': 'saude', ...(label ? { 'x-alert': { when: [true], label } } : {}) });
const schemaOf = (properties: Record<string, unknown>) => ({ type: 'object', properties, 'x-propertyOrder': Object.keys(properties), 'x-sections': sections });

integration('alertas, seções e modelos de anamnese com PostgreSQL', () => {
  beforeAll(async () => {
    assertSafeIntegrationDatabase();
    await migrateDatabase();
    clinic = await provisionIntegrationClinic(app, 'anamnesis-alerts-a', tenantIds[0]);
    other = await provisionIntegrationClinic(app, 'anamnesis-alerts-b', tenantIds[1]);
    await grantIntegrationPlan(tenantIds[0]!, 'pro');
  });
  afterAll(async () => {
    const db = getDatabase();
    for (const table of [publicConsents, appliedAnamneses, anamnesisProcedures, anamnesisVersions, anamneses, procedureVersions, procedures, patients]) await db.delete(table).where(inArray((table as any).tenantId, tenantIds));
    await cleanupIntegrationClinics(tenantIds);
    await closeDatabase();
  });

  async function patient() {
    const [row] = await getDatabase().insert(patients).values({ tenantId: clinic.tenantId, fullName: `Paciente ${crypto.randomUUID()}` }).returning();
    return row!.id;
  }
  async function model(schema: unknown, title = 'Ficha') {
    const procedure = await json(request('/api/procedures', 'POST', { name: `Proc ${crypto.randomUUID()}`, durationMinutes: 30, priceCents: 100, sessionSchema: { type: 'object', properties: {} } }));
    const created = await request('/api/anamneses', 'POST', { title, schema, procedureIds: [procedure.id] });
    expect(created.status).toBe(201);
    return { id: (await json(created)).id as string, procedureId: procedure.id as string };
  }
  async function apply(patientId: string, form: { id: string; procedureId: string }) {
    const response = await request('/api/patient-anamneses', 'POST', { patientId, anamnesisId: form.id, procedureId: form.procedureId });
    expect(response.status).toBe(201);
    return (await json(response)).id as string;
  }
  async function answer(patientId: string, form: { id: string; procedureId: string }, answers: Record<string, unknown>) {
    const id = await apply(patientId, form);
    expect((await request(`/api/patient-anamneses/${id}/answers`, 'POST', { answers })).status).toBe(201);
    return id;
  }
  const publish = async (anamnesisId: string, body: unknown) => request(`/api/anamneses/${anamnesisId}/versions`, 'POST', body);
  const alertsOf = async (patientId: string) => (await json(request(`/api/patients/${patientId}/anamnesis-alerts`))).alerts as Array<Record<string, unknown>>;

  it('aceita os modelos prontos como estão', async () => {
    for (const template of ANAMNESIS_TEMPLATES) {
      const created = await request('/api/anamneses', 'POST', { title: template.title, validityMonths: template.validityMonths, schema: template.schema });
      expect(created.status).toBe(201);
      const body = await json(created);
      expect(body.versions[0].schema).toEqual(template.schema);
      expect((await publish(body.id, { schema: template.schema })).status).toBe(201);
    }
  });

  it('recusa seções e alertas inválidos com mensagem simples, e continua aceitando formulários antigos', async () => {
    const invalid = schemaOf({ a: { ...boolean('Fuma?'), 'x-section': 'outra' } });
    const refused = await request('/api/anamneses', 'POST', { title: 'Inválida', schema: invalid });
    expect(refused.status).toBe(400);
    expect(await json(refused)).toEqual({ error: 'A pergunta “Fuma?” está em uma seção que não existe.', code: 'ANAMNESIS_SCHEMA_INVALID' });

    const old = await request('/api/anamneses', 'POST', { title: 'Antiga', schema: { type: 'object', properties: { a: { type: 'string' } } } });
    expect(old.status).toBe(201);
    const { id } = await json(old);
    const badVersion = await publish(id, { schema: schemaOf({ a: { ...boolean('Fuma?'), 'x-alert': { when: ['Talvez'] } } }) });
    expect(badVersion.status).toBe(400);
    expect((await json(badVersion)).error).toContain('não está entre as opções');

    const good = schemaOf({ a: boolean('Fuma?', 'Fumante') });
    expect((await publish(id, { schema: good })).status).toBe(201);
    // Restaurar volta a versão antiga, e a completa, como foram gravadas.
    expect((await publish(id, { restoreVersion: 1 })).status).toBe(201);
    expect((await json(publish(id, { restoreVersion: 2 }))).schema).toEqual(good);
  });

  it('o link público nunca entrega os alertas; a leitura na clínica sim', async () => {
    const schema = schemaOf({ preg_0000: boolean('Grávida?', 'Gestante'), smoke_0001: boolean('Fuma?') });
    const form = await model(schema);
    const patientId = await patient();
    const appliedId = await apply(patientId, form);
    const link = await json(request('/api/anamnesis-requests', 'POST', { patientAnamnesisId: appliedId }));
    const path = link.url as string;

    const read = await app.request(path);
    expect(read.status).toBe(200);
    const body = await read.text();
    expect(body).not.toMatch(/x-alert|Gestante/);
    const shown = JSON.parse(body).schema;
    expect(shown['x-sections']).toEqual(sections);
    expect(shown.properties.preg_0000).toMatchObject({ title: 'Grávida?', 'x-section': 'saude' });

    const consent = { consent: true, consentVersion: LEGAL_VERSION };
    const headers = { 'content-type': 'application/json' };
    const draft = await app.request(`${path}/draft`, { method: 'PUT', headers, body: JSON.stringify({ draft: { preg_0000: true }, ...consent }) });
    expect(await draft.json()).toEqual({ saved: true });
    expect(await (await app.request(path)).text()).not.toMatch(/x-alert|Gestante/);

    const inClinic = await json(request(`/api/patient-anamneses/${appliedId}`));
    expect(inClinic.schemaSnapshot.properties.preg_0000['x-alert']).toEqual({ when: [true], label: 'Gestante' });

    const submitted = await app.request(`${path}/submit`, { method: 'POST', headers, body: JSON.stringify({ answers: { preg_0000: true, smoke_0001: true }, ...consent }) });
    expect(submitted.status).toBe(201);
    expect(await submitted.text()).not.toMatch(/x-alert|Gestante/);
    expect(await alertsOf(patientId)).toEqual([{ formId: appliedId, formTitle: 'Ficha', submittedAt: expect.any(String), field: 'preg_0000', title: 'Grávida?', answer: 'Sim', label: 'Gestante' }]);
  });

  it('usa os alertas da versão atual nas perguntas que continuam, e os do envio nas que saíram', async () => {
    const form = await model(schemaOf({ smoke_0000: boolean('Fuma?'), old_0001: boolean('Usa lente?', 'Lente') }));
    const patientId = await patient();
    await answer(patientId, form, { smoke_0000: true, old_0001: true });
    expect((await alertsOf(patientId)).map((alert) => alert.label)).toEqual(['Lente']);

    // Marcar hoje sinaliza quem já respondeu; a pergunta que saiu mantém o alerta do envio.
    expect((await publish(form.id, { schema: schemaOf({ smoke_0000: boolean('Fuma cigarro?', 'Fumante') }) })).status).toBe(201);
    expect(await alertsOf(patientId)).toMatchObject([
      { field: 'smoke_0000', title: 'Fuma?', label: 'Fumante' },
      { field: 'old_0001', title: 'Usa lente?', label: 'Lente' },
    ]);

    // Desmarcar na versão atual tira o sinal.
    expect((await publish(form.id, { schema: schemaOf({ smoke_0000: boolean('Fuma?'), old_0001: boolean('Usa lente?') }) })).status).toBe(201);
    expect(await alertsOf(patientId)).toEqual([]);
  });

  it('corrigir o texto de uma opção não esconde o alerta de quem respondeu o texto antigo', async () => {
    const choice = (options: string[], when?: string[]) => ({ type: 'string', 'x-kind': 'choice', title: 'Condição', enum: options, ...(when ? { 'x-alert': { when, label: 'Atenção' } } : {}) });
    const multi = (options: string[], when?: string[]) => ({ type: 'array', 'x-kind': 'multi', title: 'Usa', items: { type: 'string', enum: options }, ...(when ? { 'x-alert': { when, label: 'Remédio' } } : {}) });
    const form = await model(schemaOf({ a: choice(['Gravida', 'Nenhuma'], ['Gravida']), b: multi(['Acido', 'Anticoagulante'], ['Acido', 'Anticoagulante']) }));
    const patientId = await patient();
    await answer(patientId, form, { a: 'Gravida', b: ['Acido', 'Anticoagulante'] });
    const answers = async () => (await alertsOf(patientId)).map((alert) => [alert.field, alert.answer]);

    expect((await publish(form.id, { schema: schemaOf({ a: choice(['Grávida', 'Nenhuma'], ['Grávida']), b: multi(['Ácido', 'Anticoagulante'], ['Ácido', 'Anticoagulante']) }) })).status).toBe(201);
    expect(await answers()).toEqual([['a', 'Gravida'], ['b', 'Acido, Anticoagulante']]);

    // Tirar o alerta de propósito vale para a opção que continua; a que mudou de texto segue com o do envio.
    expect((await publish(form.id, { schema: schemaOf({ a: choice(['Grávida', 'Nenhuma']), b: multi(['Ácido', 'Anticoagulante']) }) })).status).toBe(201);
    expect(await answers()).toEqual([['a', 'Gravida'], ['b', 'Acido']]);
    expect((await publish(form.id, { schema: schemaOf({ a: choice(['Gravida', 'Nenhuma']), b: multi(['Acido', 'Anticoagulante']) }) })).status).toBe(201);
    expect(await answers()).toEqual([]);
  });

  it('considera o último envio de cada formulário, inclusive desativado', async () => {
    const first = await model(schemaOf({ a: boolean('A', 'A') }), 'Primeira');
    const second = await model(schemaOf({ b: boolean('B', 'B') }), 'Segunda');
    const patientId = await patient();
    await answer(patientId, first, { a: true });
    await answer(patientId, second, { b: true });
    expect((await alertsOf(patientId)).map((alert) => alert.formTitle)).toEqual(['Segunda', 'Primeira']);
    await answer(patientId, first, { a: false });
    // Um envio ainda não respondido não esconde o anterior.
    await apply(patientId, second);
    expect(await alertsOf(patientId)).toMatchObject([{ formTitle: 'Segunda', label: 'B' }]);
    expect((await request(`/api/anamneses/${second.id}`, 'PATCH', { active: false })).status).toBe(200);
    expect(await alertsOf(patientId)).toHaveLength(1);
  });

  it('é só de quem tem dado clínico, da própria clínica, e não fica em cache', async () => {
    const form = await model(schemaOf({ a: boolean('A', 'A') }));
    const patientId = await patient();
    await answer(patientId, form, { a: true });
    const path = `/api/patients/${patientId}/anamnesis-alerts`;
    const professional = await addIntegrationMember(app, clinic.tenantId, 'professional');
    const reception = await addIntegrationMember(app, clinic.tenantId, 'reception');
    const ok = await call(professional.headers, path);
    expect(ok.status).toBe(200);
    expect(ok.headers.get('cache-control')).toBe('no-store');
    expect((await call(reception.headers, path)).status).toBe(403);
    expect((await call({}, path)).status).toBe(401);
    expect((await call(other.headers(), path)).status).toBe(404);
    expect((await request('/api/patients/nao-e-uuid/anamnesis-alerts')).status).toBe(404);
    expect((await request(`/api/patients/${crypto.randomUUID()}/anamnesis-alerts`)).status).toBe(404);
    expect(await alertsOf(await patient())).toEqual([]);
  });
});
