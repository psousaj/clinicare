import { LEGAL_VERSION } from '@clinicare/config/legal';
import { afterAll, beforeAll, expect, it } from 'bun:test';
import { and, asc, eq, inArray } from 'drizzle-orm';
import {
  clinicAuditLog, closeDatabase, crmOpportunities, crmOpportunityEvents, getDatabase, migrateDatabase, patients, procedures, publicConsents,
} from '@clinicare/db';
import { app } from './app';
import { createSiteOpportunity, OPPORTUNITY_STAGES } from './crm';
import {
  addIntegrationMember, assertSafeIntegrationDatabase, cleanupIntegrationClinics, grantIntegrationPlan, integration,
  provisionIntegrationClinic, type IntegrationClinic,
} from './integration-support';
import { membersWithHistory } from './team-history';

type Headers_ = Record<string, string>;
type Member = Awaited<ReturnType<typeof addIntegrationMember>>;

const tenantIds: string[] = [];
const BASE = '/api/crm/opportunities';
const DAY = 86_400_000;

/** Toda resposta passa por aqui: nenhuma pode levar coluna cifrada. */
async function call(headers: Headers_, method: string, path: string, body?: unknown) {
  const response = await app.request(path, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await response.text();
  expect(text).not.toMatch(/Ciphertext|Nonce|KeyVersion|SearchHash/i);
  return { status: response.status, body: text.startsWith('{') || text.startsWith('[') ? JSON.parse(text) : null, cache: response.headers.get('cache-control') };
}

/** Como `call`, mas falha com a resposta à vista se o status não for o esperado. */
async function ok(headers: Headers_, method: string, path: string, body?: unknown, status = method === 'POST' && path === BASE ? 201 : 200) {
  const response = await call(headers, method, path, body);
  expect({ path, status: response.status, body: response.status === status ? undefined : response.body }).toEqual({ path, status, body: undefined });
  return response.body;
}

async function clinic(label: string, plan: 'standard' | 'pro' | null = 'pro') {
  const created = await provisionIntegrationClinic(app, `crm-${label}`);
  tenantIds.push(created.tenantId);
  if (plan) await grantIntegrationPlan(created.tenantId, plan);
  return created;
}

async function newProcedure(tenantId: string, name: string, active = true) {
  const id = crypto.randomUUID();
  await getDatabase().insert(procedures).values({ id, tenantId, name, active, durationMinutes: 30, priceCents: 1000, sessionSchema: { type: 'object', properties: {} } });
  return id;
}

const newPatient = async (admin: IntegrationClinic, fullName: string, data: Record<string, unknown> = {}) =>
  (await ok(admin.headers(), 'POST', '/api/patients', { fullName, ...data }, 201)).id as string;

const create = (headers: Headers_, data: Record<string, unknown>) => ok(headers, 'POST', BASE, data);
const move = (headers: Headers_, id: string, stage: string, beforeId?: string | null, extra: Record<string, unknown> = {}) =>
  ok(headers, 'POST', `${BASE}/${id}/move`, { stage, beforeId, ...extra });
const convert = (headers: Headers_, id: string, body: unknown = {}) => call(headers, 'POST', `${BASE}/${id}/convert`, body);
const board = (headers: Headers_, query = '') => ok(headers, 'GET', `${BASE}${query}`);
const column = async (headers: Headers_, stage: string, query = '') => (await board(headers, query)).columns.find((item: any) => item.stage === stage);
const namesIn = async (headers: Headers_, stage: string) => (await column(headers, stage)).opportunities.map((card: any) => card.name);

const rowOf = async (id: string) => (await getDatabase().select().from(crmOpportunities).where(eq(crmOpportunities.id, id)))[0]!;
const eventsOf = async (id: string) => getDatabase().select().from(crmOpportunityEvents)
  .where(eq(crmOpportunityEvents.opportunityId, id)).orderBy(asc(crmOpportunityEvents.createdAt));
const patientCount = async (tenantId: string) => (await getDatabase().select({ id: patients.id }).from(patients).where(eq(patients.tenantId, tenantId))).length;

/** Toda rota do CRM, com um corpo válido. */
const crmRoutes = (id: string): Array<[string, string, unknown?]> => [
  ['GET', BASE],
  ['POST', BASE, { name: 'Contato Qualquer' }],
  ['GET', `${BASE}/${id}`],
  ['PATCH', `${BASE}/${id}`, { name: 'Outro Nome' }],
  ['POST', `${BASE}/${id}/move`, { stage: 'contacted' }],
  ['POST', `${BASE}/${id}/convert`, {}],
  ['DELETE', `${BASE}/${id}`],
];

integration('CRM em Kanban com PostgreSQL', () => {
  let main: IntegrationClinic;
  let other: IntegrationClinic;
  let standard: IntegrationClinic;
  let reception: Member;
  let professional: Member;

  beforeAll(async () => {
    assertSafeIntegrationDatabase();
    await migrateDatabase();
    main = await clinic('main');
    other = await clinic('other');
    standard = await clinic('standard', 'standard');
    reception = await addIntegrationMember(app, main.tenantId, 'reception', 'Rita Recepção');
    professional = await addIntegrationMember(app, main.tenantId, 'professional', 'Paula Profissional');
  });

  afterAll(async () => {
    for (const table of [publicConsents, crmOpportunityEvents, crmOpportunities, procedures, patients]) {
      await getDatabase().delete(table).where(inArray(table.tenantId, tenantIds));
    }
    await cleanupIntegrationClinics(tenantIds);
    await closeDatabase();
  });

  it('é do administrador e da recepção, no plano Pró', async () => {
    const { id } = await create(main.headers(), { name: 'Contato Do Funil' });
    for (const [method, path, body] of crmRoutes(id)) {
      expect({ path, ...await call(professional.headers, method, path, body) }).toMatchObject({ path, status: 403, body: { code: 'CLINIC_PERMISSION_REQUIRED' } });
      expect({ path, ...await call(standard.headers(), method, path, body) }).toMatchObject({ path, status: 403, body: { code: 'SAAS_CAPABILITY_REQUIRED' } });
      expect((await call({ 'content-type': 'application/json' }, method, path, body)).status).toBe(401);
    }
    const listed = await call(reception.headers, 'GET', BASE);
    expect(listed).toMatchObject({ status: 200, cache: 'no-store' });
    expect((await call(reception.headers, 'GET', `${BASE}/${id}`))).toMatchObject({ status: 200, cache: 'no-store' });
    expect((await call(reception.headers, 'POST', BASE, { name: 'Contato Da Recepção' })).status).toBe(201);
  });

  it('cria com telefone e texto cifrados, edita só o enviado e não mostra campo protegido no quadro', async () => {
    const own = await clinic('crud');
    const headers = own.headers();
    const procedureId = await newProcedure(own.tenantId, 'Toxina botulínica');
    const retired = await newProcedure(own.tenantId, 'Procedimento retirado', false);
    const created = await create(headers, {
      name: '  Mariana Souza ', phone: '(85) 98888-1111', origin: 'instagram', interest: 'Quer tirar as rugas', notes: 'Prefere sábado',
      procedureId, valueCents: 90_000,
    });
    expect(created).toMatchObject({
      name: 'Mariana Souza', phone: '85988881111', origin: 'instagram', interest: 'Quer tirar as rugas', notes: 'Prefere sábado', procedureId,
      procedureName: 'Toxina botulínica', valueCents: 90_000, stage: 'new', patientId: null, patient: null, lostReason: null, lostNote: null,
      createdBy: { name: 'Integration Administrator' },
    });
    expect(created.events).toEqual([expect.objectContaining({ type: 'created', fromStage: null, toStage: 'new' })]);
    const stored = JSON.stringify(await rowOf(created.id));
    for (const secret of ['85988881111', 'rugas', 'sábado']) expect(stored).not.toContain(secret);

    const [card] = (await column(headers, 'new')).opportunities;
    expect(Object.keys(card).sort()).toEqual(['createdAt', 'id', 'interest', 'lastMovedAt', 'lostReason', 'name', 'origin', 'patientId', 'procedureId', 'procedureName', 'stage', 'valueCents']);
    expect(card.interest).toBe('Quer tirar as rugas');
    expect(JSON.stringify(card)).not.toMatch(/85988881111|sábado/);

    const before = await rowOf(created.id);
    const edited = await ok(headers, 'PATCH', `${BASE}/${created.id}`, { valueCents: null, phone: '', interest: 'Harmonização' });
    expect(edited).toMatchObject({ name: 'Mariana Souza', valueCents: null, phone: null, interest: 'Harmonização', notes: 'Prefere sábado', procedureId });
    expect((await rowOf(created.id)).lastMovedAt).toEqual(before.lastMovedAt);
    // O procedimento gravado continua aceito depois de desativado; um desativado novo não.
    await getDatabase().update(procedures).set({ active: false }).where(eq(procedures.id, procedureId));
    expect((await ok(headers, 'PATCH', `${BASE}/${created.id}`, { procedureId })).procedureId).toBe(procedureId);
    for (const [body, code] of [
      [{ procedureId: retired }, 'CRM_PROCEDURE_NOT_FOUND'], [{ name: 'A' }, 'CRM_NAME_INVALID'], [{ origin: 'facebook' }, 'CRM_ORIGIN_INVALID'],
      [{ valueCents: -1 }, 'CRM_VALUE_INVALID'], [{ valueCents: 1.5 }, 'CRM_VALUE_INVALID'], [{ phone: '123' }, 'CRM_PHONE_INVALID'],
      [{ interest: 'x'.repeat(201) }, 'CRM_TEXT_INVALID'], [{ notes: 'x'.repeat(2001) }, 'CRM_TEXT_INVALID'],
      [{ stage: 'won' }, 'CRM_FIELD_NOT_EDITABLE'], [{ patientId: crypto.randomUUID() }, 'CRM_FIELD_NOT_EDITABLE'],
    ] as const) {
      expect({ sent: body, ...await call(headers, 'PATCH', `${BASE}/${created.id}`, body) }).toMatchObject({ sent: body, status: 400, body: { code } });
    }
    for (const [body, code] of [
      [{}, 'CRM_NAME_INVALID'], [{ name: 'Fulana', stage: 'lost' }, 'CRM_STAGE_INVALID'], [{ name: 'Fulana', stage: 'novo' }, 'CRM_STAGE_INVALID'],
      [{ name: 'Fulana', procedureId: retired }, 'CRM_PROCEDURE_NOT_FOUND'],
    ] as const) {
      expect(await call(headers, 'POST', BASE, body)).toMatchObject({ status: 400, body: { code } });
    }

    // Exclusão lógica, repetível.
    const removed = await ok(headers, 'DELETE', `${BASE}/${created.id}`);
    expect(await ok(headers, 'DELETE', `${BASE}/${created.id}`)).toEqual(removed);
    expect((await column(headers, 'new')).opportunities).toEqual([]);
    for (const [method, path, body] of crmRoutes(created.id).filter(([method, path]) => path !== BASE && method !== 'DELETE')) {
      expect({ path, ...await call(headers, method, path, body) }).toMatchObject({ path, status: 404 });
    }
    expect((await rowOf(created.id)).deletedAt).not.toBeNull();

    const audit = await getDatabase().select().from(clinicAuditLog).where(and(eq(clinicAuditLog.tenantId, own.tenantId), eq(clinicAuditLog.targetId, created.id)));
    expect(audit.map((entry) => entry.action).sort()).toEqual(['crm.opportunity.create', 'crm.opportunity.delete']);
    for (const word of ['Mariana', '98888', 'rugas', 'sábado', 'Harmonização']) expect(JSON.stringify(audit)).not.toContain(word);
  });

  it('isola as clínicas em todas as rotas, inclusive paciente, procedimento e vizinho', async () => {
    const theirs = await create(other.headers(), { name: 'Contato Da Outra' });
    const theirPatient = await newPatient(other, 'Paciente Da Outra', { phone: '85900000001' });
    const theirProcedure = await newProcedure(other.tenantId, 'Procedimento da outra');
    const mine = await create(main.headers(), { name: 'Contato Meu', phone: '85900000001' });

    for (const [method, path, body] of crmRoutes(theirs.id).filter(([, path]) => path !== BASE)) {
      expect({ method, path, ...await call(main.headers(), method, path, body) }).toMatchObject({ method, path, status: 404 });
    }
    expect(JSON.stringify(await board(main.headers()))).not.toContain('Contato Da Outra');

    expect(await call(main.headers(), 'POST', BASE, { name: 'Fulana', patientId: theirPatient })).toMatchObject({ status: 404, body: { code: 'CRM_PATIENT_NOT_FOUND' } });
    expect(await call(main.headers(), 'POST', BASE, { name: 'Fulana', procedureId: theirProcedure })).toMatchObject({ status: 400, body: { code: 'CRM_PROCEDURE_NOT_FOUND' } });
    expect(await call(main.headers(), 'PATCH', `${BASE}/${mine.id}`, { procedureId: theirProcedure })).toMatchObject({ status: 400, body: { code: 'CRM_PROCEDURE_NOT_FOUND' } });
    expect(await convert(main.headers(), mine.id, { patientId: theirPatient })).toMatchObject({ status: 404, body: { code: 'CRM_PATIENT_NOT_FOUND' } });

    const before = await rowOf(theirs.id);
    expect(await call(main.headers(), 'POST', `${BASE}/${mine.id}/move`, { stage: 'new', beforeId: theirs.id }))
      .toMatchObject({ status: 404, body: { code: 'CRM_NEIGHBOR_NOT_FOUND' } });
    expect(await rowOf(theirs.id)).toEqual(before);

    // O mesmo telefone na outra clínica não é candidato aqui.
    const converted = await convert(main.headers(), mine.id);
    expect(converted).toMatchObject({ status: 200, body: { outcome: 'created' } });
    expect(converted.body.patient.id).not.toBe(theirPatient);
  });

  it('mantém a ordem depois de vários movimentos e só conta movimentação ao trocar de etapa', async () => {
    const own = await clinic('order');
    const headers = own.headers();
    const [a, b, c, d] = [
      await create(headers, { name: 'Ana', valueCents: 100 }), await create(headers, { name: 'Bia', valueCents: 200 }),
      await create(headers, { name: 'Caio' }), await create(headers, { name: 'Duda', valueCents: 400 }),
    ];
    expect(await namesIn(headers, 'new')).toEqual(['Ana', 'Bia', 'Caio', 'Duda']);

    const before = await rowOf(d.id);
    expect(await move(headers, d.id, 'new', a.id)).toMatchObject({ placement: 'before', opportunity: { id: d.id, stage: 'new' } });
    await move(headers, a.id, 'new', null);
    await move(headers, c.id, 'new', b.id);
    expect(await namesIn(headers, 'new')).toEqual(['Duda', 'Caio', 'Bia', 'Ana']);
    expect((await rowOf(d.id)).lastMovedAt).toEqual(before.lastMovedAt);
    expect((await rowOf(d.id)).updatedAt).toEqual(before.updatedAt);
    expect((await eventsOf(d.id)).map((event) => event.type)).toEqual(['created']);

    await move(headers, b.id, 'contacted');
    await move(headers, a.id, 'contacted', b.id);
    await move(headers, c.id, 'contacted', b.id);
    expect(await namesIn(headers, 'contacted')).toEqual(['Ana', 'Caio', 'Bia']);
    expect(await namesIn(headers, 'new')).toEqual(['Duda']);
    expect((await rowOf(b.id)).lastMovedAt.getTime()).toBeGreaterThan(before.lastMovedAt.getTime());
    expect((await eventsOf(b.id)).map((event) => [event.type, event.fromStage, event.toStage])).toEqual([['created', null, 'new'], ['stage_changed', 'new', 'contacted']]);

    // Vizinho que já saiu da coluna ou foi excluído: vai para o fim, e a resposta avisa.
    expect(await move(headers, d.id, 'contacted', a.id)).toMatchObject({ placement: 'before' });
    await move(headers, a.id, 'quote');
    expect(await move(headers, c.id, 'contacted', a.id)).toMatchObject({ placement: 'end_fallback', opportunity: { stage: 'contacted' } });
    expect(await namesIn(headers, 'contacted')).toEqual(['Duda', 'Bia', 'Caio']);
    await ok(headers, 'DELETE', `${BASE}/${d.id}`);
    expect(await move(headers, b.id, 'contacted', d.id)).toMatchObject({ placement: 'end_fallback' });
    expect(await namesIn(headers, 'contacted')).toEqual(['Caio', 'Bia']);
    expect(await call(headers, 'POST', `${BASE}/${b.id}/move`, { stage: 'contacted', beforeId: b.id })).toMatchObject({ status: 400, body: { code: 'CRM_NEIGHBOR_INVALID' } });
    expect(await call(headers, 'POST', `${BASE}/${b.id}/move`, { stage: 'contacted', beforeId: 'x' })).toMatchObject({ status: 400, body: { code: 'CRM_NEIGHBOR_INVALID' } });
    expect(await call(headers, 'POST', `${BASE}/${b.id}/move`, { stage: 'arquivado' })).toMatchObject({ status: 400, body: { code: 'CRM_STAGE_INVALID' } });

    const whole = await board(headers);
    expect(whole.closedDays).toBe(30);
    expect(whole.columns.map((item: any) => [item.stage, item.count, item.valueCents])).toEqual([
      ['new', 0, 0], ['contacted', 2, 200], ['evaluation_scheduled', 0, 0], ['quote', 1, 100], ['won', 0, 0], ['lost', 0, 0],
    ]);
  });

  it('movimentos concorrentes não perdem nem duplicam cartão', async () => {
    const own = await clinic('concurrency');
    const headers = own.headers();
    const cards = await Promise.all(Array.from({ length: 12 }, (_, index) => create(headers, { name: `Cartão ${String(index).padStart(2, '0')}` })));
    const ids = cards.map((card) => card.id as string).sort();
    const positions = async () => getDatabase().select({ stage: crmOpportunities.stage, position: crmOpportunities.position })
      .from(crmOpportunities).where(eq(crmOpportunities.tenantId, own.tenantId));
    const unique = async () => {
      const rows = await positions();
      expect(new Set(rows.map((row) => `${row.stage}:${row.position}`)).size).toBe(rows.length);
    };
    await unique();

    const [anchor, ...rest] = cards;
    await move(headers, anchor.id, 'contacted');
    // Todos antes do mesmo vizinho, ao mesmo tempo.
    const results = await Promise.all(rest.map((card) => move(headers, card.id, 'contacted', anchor.id)));
    expect(results.every((result) => result.placement === 'before')).toBe(true);
    let contacted = await column(headers, 'contacted');
    expect(contacted.opportunities.map((card: any) => card.id).sort()).toEqual(ids);
    expect(contacted.opportunities.at(-1).id).toBe(anchor.id);
    await unique();

    // Embaralho entre etapas, com vizinhos que podem estar saindo.
    for (let round = 0; round < 3; round += 1) {
      await Promise.all(cards.map((card, index) => move(headers, card.id, index % 2 === round % 2 ? 'quote' : 'contacted', cards[(index + 5) % cards.length].id)));
      const after = await board(headers);
      expect(after.columns.flatMap((item: any) => item.opportunities.map((entry: any) => entry.id)).sort()).toEqual(ids);
      await unique();
    }
    // Duas pessoas movendo o mesmo cartão: termina numa etapa só, com um evento por troca.
    await Promise.all([move(headers, anchor.id, 'won'), move(headers, anchor.id, 'quote'), move(headers, anchor.id, 'new')]);
    const events = (await eventsOf(anchor.id)).filter((event) => event.type === 'stage_changed');
    for (let index = 1; index < events.length; index += 1) expect(events[index]!.fromStage).toBe(events[index - 1]!.toStage);
    expect((await rowOf(anchor.id)).stage).toBe(events.at(-1)!.toStage!);
  });

  it('exige motivo para perder, limpa ao sair e limita as colunas encerradas ao período', async () => {
    const own = await clinic('lost');
    const headers = own.headers();
    const first = await create(headers, { name: 'Perdida', valueCents: 700 });
    const second = await create(headers, { name: 'Antiga', valueCents: 300, stage: 'won' });
    const stale = await create(headers, { name: 'Orçamento parado', stage: 'quote' });

    expect(await call(headers, 'POST', `${BASE}/${first.id}/move`, { stage: 'lost' })).toMatchObject({ status: 400, body: { code: 'CRM_LOST_REASON_REQUIRED' } });
    expect(await call(headers, 'POST', `${BASE}/${first.id}/move`, { stage: 'lost', lostReason: 'caro' })).toMatchObject({ status: 400, body: { code: 'CRM_LOST_REASON_INVALID' } });
    expect(await call(headers, 'POST', `${BASE}/${first.id}/move`, { stage: 'lost', lostReason: 'price', lostNote: 'x'.repeat(501) })).toMatchObject({ status: 400, body: { code: 'CRM_TEXT_INVALID' } });
    expect((await rowOf(first.id)).stage).toBe('new');

    expect((await move(headers, first.id, 'lost', null, { lostReason: 'price', lostNote: 'Achou caro' })).opportunity.lostReason).toBe('price');
    expect(await ok(headers, 'GET', `${BASE}/${first.id}`)).toMatchObject({ lostReason: 'price', lostNote: 'Achou caro' });
    expect(JSON.stringify(await rowOf(first.id))).not.toContain('Achou caro');
    // Reordenar dentro de Perdido não pede o motivo de novo nem o apaga.
    await move(headers, first.id, 'lost');
    expect(await ok(headers, 'GET', `${BASE}/${first.id}`)).toMatchObject({ lostReason: 'price', lostNote: 'Achou caro' });
    await move(headers, first.id, 'contacted');
    expect(await ok(headers, 'GET', `${BASE}/${first.id}`)).toMatchObject({ lostReason: null, lostNote: null });
    await move(headers, first.id, 'lost', null, { lostReason: 'no_response' });
    expect(await ok(headers, 'GET', `${BASE}/${first.id}`)).toMatchObject({ lostReason: 'no_response', lostNote: null });

    // Movimentação antiga: some das colunas encerradas, mas não das abertas.
    const old = new Date(Date.now() - 40 * DAY);
    await getDatabase().update(crmOpportunities).set({ lastMovedAt: old }).where(inArray(crmOpportunities.id, [second.id, stale.id]));
    expect(await column(headers, 'won')).toMatchObject({ count: 0, valueCents: 0, opportunities: [] });
    expect(await column(headers, 'quote')).toMatchObject({ count: 1 });
    expect(await column(headers, 'lost')).toMatchObject({ count: 1, valueCents: 700 });
    expect(await column(headers, 'won', '?closedDays=60')).toMatchObject({ count: 1, valueCents: 300 });
    for (const closedDays of ['0', '-1', 'abc', '99999']) {
      expect(await call(headers, 'GET', `${BASE}?closedDays=${closedDays}`)).toMatchObject({ status: 400, body: { code: 'CRM_PERIOD_INVALID' } });
    }
  });

  it('converte reaproveitando o cadastro por telefone ou e-mail', async () => {
    const own = await clinic('convert');
    const headers = own.headers();
    const byPhone = await newPatient(own, 'Joana Telefone', { phone: '+55 (85) 97777-0001' });
    const byEmail = await newPatient(own, 'Joana Email', { email: 'joana@example.test' });

    const linked = await create(headers, { name: 'Joana', phone: '5585977770001' });
    expect(await convert(headers, linked.id)).toMatchObject({ status: 200, body: { outcome: 'linked', patient: { id: byPhone, fullName: 'Joana Telefone' } } });
    expect(await convert(headers, linked.id)).toMatchObject({ status: 200, body: { outcome: 'already_linked', patient: { id: byPhone } } });
    expect(await convert(headers, linked.id, { patientId: byPhone })).toMatchObject({ status: 200, body: { outcome: 'already_linked' } });
    expect(await convert(headers, linked.id, { patientId: byEmail })).toMatchObject({ status: 409, body: { code: 'CRM_ALREADY_CONVERTED' } });
    const detail = await ok(headers, 'GET', `${BASE}/${linked.id}`);
    expect(detail).toMatchObject({ patientId: byPhone, patient: { id: byPhone, fullName: 'Joana Telefone', active: true }, stage: 'new' });
    expect(detail.events.map((event: any) => event.type)).toEqual(['created', 'converted']);

    const both = await create(headers, { name: 'Joana', phone: '5585977770001' });
    const ambiguous = await convert(headers, both.id, { patient: { email: 'JOANA@example.test' } });
    expect(ambiguous).toMatchObject({ status: 409, body: { code: 'CRM_PATIENT_CHOICE_REQUIRED' } });
    expect(ambiguous.body.candidates).toEqual([{ id: byEmail, fullName: 'Joana Email' }, { id: byPhone, fullName: 'Joana Telefone' }]);
    expect((await rowOf(both.id)).patientId).toBeNull();
    expect(await convert(headers, both.id, { patientId: byEmail })).toMatchObject({ status: 200, body: { outcome: 'linked', patient: { id: byEmail } } });

    const fresh = await create(headers, { name: 'Lia Nova', phone: '85966660000' });
    const count = await patientCount(own.tenantId);
    const made = await convert(headers, fresh.id, { patient: { email: 'lia@example.test', birthDate: '1991-02-03' } });
    expect(made).toMatchObject({ status: 200, body: { outcome: 'created', patient: { fullName: 'Lia Nova' } } });
    expect(await ok(headers, 'GET', `/api/patients/${made.body.patient.id}`)).toMatchObject({ phone: '85966660000', email: 'lia@example.test', birthDate: '1991-02-03', notes: null });
    expect(await patientCount(own.tenantId)).toBe(count + 1);

    const invalid = await create(headers, { name: 'Sem Contato' });
    for (const patient of [{ email: 'ruim' }, { cpf: '123' }, { birthDate: '2020-02-30' }, { fullName: 'A' }]) {
      expect((await convert(headers, invalid.id, { patient })).status).toBe(400);
    }
    expect(await convert(headers, invalid.id, { patientId: crypto.randomUUID() })).toMatchObject({ status: 404, body: { code: 'CRM_PATIENT_NOT_FOUND' } });
    expect((await rowOf(invalid.id)).patientId).toBeNull();
    // A recepção também converte.
    expect(await convert(reception.headers, (await create(main.headers(), { name: 'Pela Recepção' })).id)).toMatchObject({ status: 200, body: { outcome: 'created' } });

    const audit = await getDatabase().select().from(clinicAuditLog).where(and(eq(clinicAuditLog.tenantId, own.tenantId), eq(clinicAuditLog.action, 'crm.opportunity.convert')));
    expect(audit.map((entry) => (entry.detail as any).outcome).sort()).toEqual(['created', 'linked', 'linked']);
    for (const word of ['Joana', 'Lia', '7777', 'example']) expect(JSON.stringify(audit)).not.toContain(word);
  });

  it('casa o telefone com e sem o 55, sem mudar o que está gravado nem a listagem', async () => {
    const own = await clinic('country-code');
    const headers = own.headers();
    const without = await newPatient(own, 'Sem Código', { phone: '(85) 98111-0000' });
    const withCode = await newPatient(own, 'Com Código', { phone: '+55 85 98222-0000' });
    // O DDD 55 não é o código do país.
    const santaMaria = await newPatient(own, 'De Santa Maria', { phone: '55 99911-0000' });
    const stored = await getDatabase().select().from(patients).where(eq(patients.tenantId, own.tenantId)).orderBy(asc(patients.id));

    for (const [name, phone, id] of [['Sem Código', '+55 (85) 98111-0000', without], ['Com Código', '85982220000', withCode], ['De Santa Maria', '+55 55 99911-0000', santaMaria]] as const) {
      const card = await create(headers, { name, phone });
      expect({ name, ...await convert(headers, card.id) }).toMatchObject({ name, status: 200, body: { outcome: 'linked', patient: { id } } });
    }
    expect(await getDatabase().select().from(patients).where(eq(patients.tenantId, own.tenantId)).orderBy(asc(patients.id))).toEqual(stored);
    expect(await ok(headers, 'GET', `/api/patients?query=${encodeURIComponent('5585981110000')}`)).toEqual([]);
  });

  it('não vincula em silêncio um cadastro de outro nome', async () => {
    const own = await clinic('names');
    const headers = own.headers();
    const mother = await newPatient(own, 'Márcia  Souza', { phone: '85983330000' });
    const daughter = await create(headers, { name: 'Bia Souza', phone: '85983330000' });
    const answer = await convert(headers, daughter.id);
    expect(answer).toMatchObject({ status: 409, body: { code: 'CRM_PATIENT_CHOICE_REQUIRED', candidates: [{ id: mother, fullName: 'Márcia  Souza' }] } });
    expect(answer.body.candidates).toHaveLength(1);
    expect(answer.body.error).toContain('outro nome');
    expect((await rowOf(daughter.id)).patientId).toBeNull();
    expect(await patientCount(own.tenantId)).toBe(1);
    expect(await convert(headers, daughter.id, { patientId: mother })).toMatchObject({ status: 200, body: { outcome: 'linked' } });

    // Palavra pela metade não é o mesmo nome.
    const partial = await create(headers, { name: 'Marci', phone: '85983330000' });
    expect((await convert(headers, partial.id)).status).toBe(409);
    for (const name of ['marcia souza', 'MÁRCIA', 'Márcia Souza Lima']) {
      const card = await create(headers, { name, phone: '85983330000' });
      expect({ name, ...await convert(headers, card.id) }).toMatchObject({ name, status: 200, body: { outcome: 'linked', patient: { id: mother } } });
    }
  });

  it('não vincula paciente desativado e só cria outro cadastro com confirmação', async () => {
    const own = await clinic('inactive');
    const headers = own.headers();
    const gone = await newPatient(own, 'Cadastro Desativado', { phone: '85955550000' });
    await ok(headers, 'POST', `/api/patients/${gone}/archive`);
    const { id } = await create(headers, { name: 'Volta Depois', phone: '85955550000' });

    expect(await convert(headers, id)).toMatchObject({ status: 409, body: { code: 'CRM_PATIENT_INACTIVE_MATCH', candidates: [{ id: gone, fullName: 'Cadastro Desativado' }] } });
    expect(await convert(headers, id, { patientId: gone })).toMatchObject({ status: 409, body: { code: 'CRM_PATIENT_INACTIVE' } });
    expect(await call(headers, 'POST', BASE, { name: 'Fulana', patientId: gone })).toMatchObject({ status: 409, body: { code: 'CRM_PATIENT_INACTIVE' } });
    expect(await patientCount(own.tenantId)).toBe(1);
    const made = await convert(headers, id, { createNew: true });
    expect(made).toMatchObject({ status: 200, body: { outcome: 'created' } });
    expect(made.body.patient.id).not.toBe(gone);
    // Havendo um ativo, o desativado não atrapalha.
    const again = await create(headers, { name: 'Volta Depois', phone: '85955550000' });
    expect(await convert(headers, again.id)).toMatchObject({ status: 200, body: { outcome: 'linked', patient: { id: made.body.patient.id } } });
  });

  it('conversões em paralelo não criam dois pacientes', async () => {
    const own = await clinic('parallel');
    const headers = own.headers();
    const one = await create(headers, { name: 'Paralela', phone: '85944440000' });
    const same = await Promise.all(Array.from({ length: 5 }, () => convert(headers, one.id)));
    expect(same.map((result) => result.status)).toEqual([200, 200, 200, 200, 200]);
    expect(same.map((result) => result.body.outcome).sort()).toEqual(['already_linked', 'already_linked', 'already_linked', 'already_linked', 'created']);
    expect(new Set(same.map((result) => result.body.patient.id)).size).toBe(1);
    expect((await eventsOf(one.id)).filter((event) => event.type === 'converted')).toHaveLength(1);

    // Duas oportunidades da mesma pessoa.
    const twins = [await create(headers, { name: 'Gêmea', phone: '85933330000' }), await create(headers, { name: 'Gêmea', phone: '85933330000' })];
    const results = await Promise.all(twins.map((card) => convert(headers, card.id)));
    expect(results.map((result) => result.body.outcome).sort()).toEqual(['created', 'linked']);
    expect(new Set(results.map((result) => result.body.patient.id)).size).toBe(1);

    // Disputando com o cadastro comum, que não passa pela trava do CRM.
    const raced = await create(headers, { name: 'Disputada', phone: '85922220000' });
    const [conversion, registration] = await Promise.all([convert(headers, raced.id), call(headers, 'POST', '/api/patients', { fullName: 'Disputada', phone: '85922220000' })]);
    expect(conversion.status).toBe(200);
    expect([201, 409]).toContain(registration.status);
    expect(await patientCount(own.tenantId)).toBe(3);
  });

  it('o site cria a oportunidade sem ator e sem olhar os pacientes', async () => {
    const own = await clinic('site');
    const headers = own.headers();
    const procedureId = await newProcedure(own.tenantId, 'Limpeza de pele');
    const theirs = await newProcedure(other.tenantId, 'De outra clínica');
    await newPatient(own, 'Já Cadastrada', { phone: '85911110000' });

    expect(await createSiteOpportunity(own.tenantId, { name: 'Do Site', phone: '(85) 91111-0000', procedureId, message: 'Quero saber o preço' }, LEGAL_VERSION)).toBeUndefined();
    expect(await createSiteOpportunity(own.tenantId, { name: 'Outra Pessoa', phone: '85911119999', procedureId: theirs }, LEGAL_VERSION)).toBeUndefined();
    const cards = (await column(headers, 'new')).opportunities;
    expect(cards.map((card: any) => [card.name, card.origin, card.procedureId, card.patientId])).toEqual([
      ['Do Site', 'site', procedureId, null], ['Outra Pessoa', 'site', null, null],
    ]);
    const detail = await ok(headers, 'GET', `${BASE}/${cards[0].id}`);
    expect(detail).toMatchObject({ phone: '85911110000', notes: 'Quero saber o preço', createdBy: null, patient: null });
    expect(detail.events).toEqual([expect.objectContaining({ type: 'created', actor: null })]);
    const [audit] = await getDatabase().select().from(clinicAuditLog).where(and(eq(clinicAuditLog.tenantId, own.tenantId), eq(clinicAuditLog.targetId, cards[0].id)));
    expect(audit).toMatchObject({ actorUserId: null, action: 'crm.opportunity.create' });
    expect(JSON.stringify(audit!.detail)).not.toContain('91111');

    for (const body of [{ name: 'Sem Telefone' }, { phone: '85911110000' }, { name: 'X', phone: '85911110000' }, { name: 'Longa', phone: '85911110000', message: 'x'.repeat(2001) }]) {
      await expect(createSiteOpportunity(own.tenantId, body, LEGAL_VERSION)).rejects.toMatchObject({ status: 400 });
    }
  });

  it('quem criou ou moveu oportunidade tem histórico na clínica', async () => {
    const own = await clinic('history');
    const creator = await addIntegrationMember(app, own.tenantId, 'reception');
    const mover = await addIntegrationMember(app, own.tenantId, 'reception');
    const ids = [creator.userId, mover.userId];
    const { id } = await create(creator.headers, { name: 'Contato' });
    await move(mover.headers, id, OPPORTUNITY_STAGES[1]);
    // A auditoria já contaria; sem ela, a referência das próprias linhas continua valendo.
    await getDatabase().delete(clinicAuditLog).where(eq(clinicAuditLog.tenantId, own.tenantId));
    expect(await membersWithHistory(getDatabase(), own.tenantId, ids)).toEqual(new Set(ids));
  });
});
