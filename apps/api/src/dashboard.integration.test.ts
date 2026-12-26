import { LEGAL_VERSION } from '@clinicare/config/legal';
import { afterAll, beforeAll, expect, it, spyOn } from 'bun:test';
import { and, eq, inArray } from 'drizzle-orm';
import {
  appointmentConfirmations, appointmentItems, appointments, attendances, clinicEntitlements, closeDatabase, contracts,
  contractVersions, crmOpportunities, crmOpportunityEvents, followupContracts, followups, getDatabase, migrateDatabase,
  patients, payments, platformAdmins, procedures, recoveryActions, signatureParticipants, signatureProcesses, publicConsents,
} from '@clinicare/db';
import { app } from './app';
import type { ClinicSession } from './auth-routes';
import { civilDateOf } from './civil-date';
import { createSiteOpportunity } from './crm';
import { getDashboardToday } from './dashboard';
import {
  addIntegrationMember, assertSafeIntegrationDatabase, cleanupIntegrationClinics, grantIntegrationPlan, integration,
  provisionIntegrationClinic, type IntegrationClinic,
} from './integration-support';
import { permissionsFor, type ClinicRole } from './permissions';
import * as recoveryModule from './recovery';
import * as schedulingModule from './scheduling';

type Headers_ = Record<string, string>;
type Dashboard = Awaited<ReturnType<typeof getDashboardToday>>;

const tenantIds: string[] = [];
const PATH = '/api/dashboard/today';
const DAY = 86_400_000;
const TODAY = civilDateOf(new Date());

const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);
/** Um horário da clínica (America/Sao_Paulo), tantos dias antes ou depois de hoje. */
const clinicTime = (days: number, time: string) => new Date(`${addDays(TODAY, days)}T${time}:00-03:00`);
/** As contagens são conferidas às 9h de hoje, para não dependerem da hora em que o teste roda. */
const MORNING = clinicTime(0, '09:00');

async function call(headers: Headers_, method: string, path: string, body?: unknown) {
  const response = await app.request(path, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await response.text();
  return { status: response.status, text, body: text.startsWith('{') || text.startsWith('[') ? JSON.parse(text) : null, cache: response.headers.get('cache-control') };
}

async function clinic(label: string, plan: 'standard' | 'pro' | null = 'pro') {
  const created = await provisionIntegrationClinic(app, `painel-${label}`);
  tenantIds.push(created.tenantId);
  if (plan) await grantIntegrationPlan(created.tenantId, plan);
  return created;
}

async function actorOf(own: IntegrationClinic, role: ClinicRole = 'admin') {
  const me = await call(own.headers(), 'GET', '/api/auth/get-session');
  return { tenantId: own.tenantId, userId: me.body.user.id, role, permissions: permissionsFor(role) } as ClinicSession;
}

const today = async (own: IntegrationClinic, now = MORNING, role: ClinicRole = 'admin') => getDashboardToday(await actorOf(own, role), now);
const todoOf = (body: Dashboard) => body.todo.map((item) => [item.type, item.count]);

async function newPatient(own: IntegrationClinic, fullName: string) {
  const response = await call(own.headers(), 'POST', '/api/patients', { fullName });
  expect(response.status).toBe(201);
  return response.body.id as string;
}

async function newProcedure(tenantId: string, name: string, data: Partial<typeof procedures.$inferInsert> = {}) {
  const id = crypto.randomUUID();
  await getDatabase().insert(procedures).values({ id, tenantId, name, durationMinutes: 30, priceCents: 15_000, sessionSchema: { type: 'object', properties: {} }, ...data });
  return id;
}

async function newFollowup(tenantId: string, patientId: string, priceCents: number) {
  const id = crypto.randomUUID();
  await getDatabase().insert(followups).values({ id, tenantId, patientId, offerType: 'procedure', offerId: crypto.randomUUID(), offerNameSnapshot: 'Pacote', priceCents });
  return id;
}

async function attend(tenantId: string, patientId: string, procedureId: string, performedAt: Date, followupId?: string) {
  await getDatabase().insert(attendances).values({ tenantId, patientId, procedureId, procedureName: 'Limpeza', performedAt, followupId, schemaSnapshot: {} });
}

async function pay(tenantId: string, followupId: string, amountCents: number, receivedAt: Date, data: Partial<typeof payments.$inferInsert> = {}) {
  await getDatabase().insert(payments).values({ tenantId, followupId, amountCents, receivedAt, method: 'pix', ...data });
}

async function schedule(tenantId: string, patientId: string, startsAt: Date, data: Partial<typeof appointments.$inferInsert> = {}, procedureId?: string) {
  const id = crypto.randomUUID();
  await getDatabase().insert(appointments).values({ id, tenantId, patientId, startsAt, endsAt: new Date(startsAt.getTime() + 1_800_000), ...data });
  if (procedureId) await getDatabase().insert(appointmentItems).values({ tenantId, appointmentId: id, procedureId, procedureName: 'Limpeza de pele', minutesEach: 30 });
  return id;
}

const confirmedByPatient = (tenantId: string, appointmentId: string, startsAt: Date) => getDatabase().insert(appointmentConfirmations)
  .values({ tenantId, appointmentId, tokenHash: crypto.randomUUID(), expiresAt: startsAt, confirmedAt: new Date() });

async function expense(own: IntegrationClinic, dueOn: string, extra: Record<string, unknown> = {}) {
  const response = await call(own.headers(), 'POST', '/api/finance/expenses', { description: 'Aluguel', category: 'rent', amountCents: 1_000, dueOn, ...extra });
  expect(response.status).toBe(201);
  return response.body.id as string;
}

/** Contrato aplicado ao acompanhamento, com um participante. */
async function signature(tenantId: string, followupId: string, contractId: string, data: { role?: string; status?: string; contract?: string } = {}) {
  const followupContractId = crypto.randomUUID(), processId = crypto.randomUUID();
  const { role = 'professional', status = 'pending', contract = 'pending' } = data;
  await getDatabase().insert(followupContracts).values({ id: followupContractId, tenantId, followupId, contractId, contractVersion: 1, titleSnapshot: 'Termo', status: contract });
  await getDatabase().insert(signatureProcesses).values({ id: processId, tenantId, followupContractId });
  await getDatabase().insert(signatureParticipants).values({ tenantId, processId, role, status, signedAt: status === 'signed' ? new Date() : null });
}

async function newContract(tenantId: string) {
  const id = crypto.randomUUID();
  await getDatabase().insert(contracts).values({ id, tenantId, title: 'Termo', kind: 'standard' });
  await getDatabase().insert(contractVersions).values({ tenantId, contractId: id, version: 1, content: 'Modelo' });
  return id;
}

/** Uma clínica com tudo o que o painel mostra, e com o que ele deve deixar de fora. */
async function seeded(label: string) {
  const own = await clinic(label);
  const { tenantId } = own;
  const reception = await addIntegrationMember(app, tenantId, 'reception', 'Rita Recepção');
  const professional = await addIntegrationMember(app, tenantId, 'professional', 'Paula Profissional');
  const procedureId = await newProcedure(tenantId, 'Limpeza de pele');
  const recurring = await newProcedure(tenantId, 'Toxina', { returnIntervalDays: 30 });
  const [ana, bruno, carla, davi, rosa] = [
    await newPatient(own, 'Ana Agenda'), await newPatient(own, 'Bruno Balcão'), await newPatient(own, 'Carla Caixa'),
    await newPatient(own, 'Davi Devedor'), await newPatient(own, 'Rosa Retorno'),
  ];

  // Agenda de hoje, gravada fora de ordem.
  const notes = { notesCiphertext: 'SEGREDO', notesNonce: 'SEGREDO', notesKeyVersion: 1 };
  const later = await schedule(tenantId, ana, clinicTime(0, '14:00'), { status: 'rescheduled', professionalUserId: professional.userId }, procedureId);
  await confirmedByPatient(tenantId, later, clinicTime(0, '14:00'));
  const performed = await schedule(tenantId, bruno, clinicTime(0, '08:00'), { status: 'confirmed' });
  await schedule(tenantId, carla, clinicTime(0, '10:00'), { status: 'cancelled' });
  await schedule(tenantId, carla, clinicTime(0, '07:00'), { status: 'no_show', noShowReason: 'SEGREDO' });
  await schedule(tenantId, carla, clinicTime(0, '11:00'), { deletedAt: new Date() });
  // Amanhã: um sem confirmação e um confirmado pela paciente.
  await schedule(tenantId, davi, clinicTime(1, '10:00'));
  const answered = await schedule(tenantId, rosa, clinicTime(1, '11:00'));
  await confirmedByPatient(tenantId, answered, clinicTime(1, '11:00'));
  // Vencidos sem baixa.
  await schedule(tenantId, carla, clinicTime(-2, '10:00'));
  await schedule(tenantId, carla, clinicTime(-20, '10:00'), { status: 'rescheduled' });
  await schedule(tenantId, carla, clinicTime(-3, '10:00'), { status: 'confirmed' });

  // Dinheiro: Ana deve em dois acompanhamentos, Bruno quitou hoje, Carla não pagou, Davi foi atendido ontem.
  const [anaNew, anaOld, brunos, carlas, davis] = [
    await newFollowup(tenantId, ana, 30_000), await newFollowup(tenantId, ana, 8_000), await newFollowup(tenantId, bruno, 12_000),
    await newFollowup(tenantId, carla, 7_000), await newFollowup(tenantId, davi, 9_000),
  ];
  await attend(tenantId, ana, procedureId, clinicTime(0, '08:30'), anaNew);
  await attend(tenantId, ana, procedureId, clinicTime(-7, '10:00'), anaOld);
  await attend(tenantId, bruno, procedureId, clinicTime(0, '08:00'), brunos);
  await attend(tenantId, carla, procedureId, clinicTime(0, '08:15'), carlas);
  await attend(tenantId, davi, procedureId, clinicTime(-1, '10:00'), davis);
  await pay(tenantId, anaNew, 10_000, clinicTime(0, '08:45'));
  await pay(tenantId, anaNew, 5_000, clinicTime(-1, '18:00'));
  await pay(tenantId, brunos, 12_000, clinicTime(0, '08:40'));
  await pay(tenantId, carlas, 999, clinicTime(0, '08:50'), { deletedAt: new Date(), deletionReason: 'Lançado em dobro' });

  // Retorno vencido e orçamento parado.
  await attend(tenantId, await newPatient(own, 'Vera Vencida'), recurring, clinicTime(-45, '10:00'));
  const quote = await call(own.headers(), 'POST', '/api/crm/opportunities', { name: 'Olga Orçamento', valueCents: 80_000 });
  await getDatabase().update(crmOpportunities).set({ stage: 'quote', lastMovedAt: clinicTime(-10, '10:00') }).where(eq(crmOpportunities.id, quote.body.id));

  // Site: um ainda em Novo, outro já em contato; e um que não veio do site.
  await createSiteOpportunity(tenantId, { name: 'Sueli Site', phone: '85911110000' }, LEGAL_VERSION);
  await createSiteOpportunity(tenantId, { name: 'Saulo Site', phone: '85922220000' }, LEGAL_VERSION);
  await getDatabase().update(crmOpportunities).set({ stage: 'contacted' }).where(and(eq(crmOpportunities.tenantId, tenantId), eq(crmOpportunities.name, 'Saulo Site')));
  await call(own.headers(), 'POST', '/api/crm/opportunities', { name: 'Ivo Instagram', origin: 'instagram' });

  // Duas aplicações do mesmo contrato contam uma; a assinada, a do paciente e a de contrato cancelado não contam.
  const contractId = await newContract(tenantId);
  await signature(tenantId, anaNew, contractId);
  await signature(tenantId, anaNew, contractId);
  await signature(tenantId, anaOld, contractId, { status: 'signed' });
  await signature(tenantId, carlas, contractId, { role: 'patient' });
  await signature(tenantId, davis, contractId, { contract: 'cancelled' });

  await expense(own, addDays(TODAY, -5));
  await expense(own, TODAY);
  await expense(own, addDays(TODAY, 1));
  await expense(own, addDays(TODAY, -5), { paidOn: TODAY });
  const removed = await expense(own, addDays(TODAY, -5));
  expect((await call(own.headers(), 'DELETE', `/api/finance/expenses/${removed}`, { reason: 'Engano' })).status).toBe(200);

  return { own, reception, professional, ids: { later, performed, ana, bruno, carla, davi } };
}

const ADMIN_TODO = [
  ['appointment_confirmations', 1], ['site_opportunities', 1], ['overdue_appointments', 2], ['representative_signatures', 1],
  ['expenses_due', 2], ['radar_open_balance', 4], ['radar_stale_quote', 1], ['radar_overdue_return', 1],
] as const;

integration('Painel do dia com PostgreSQL', () => {
  let world: Awaited<ReturnType<typeof seeded>>;
  let adminId: string;

  beforeAll(async () => {
    assertSafeIntegrationDatabase();
    await migrateDatabase();
    const email = `painel-operator-${crypto.randomUUID()}@example.test`;
    adminId = (await getDatabase().insert(platformAdmins).values({ name: 'Dashboard operator', email, passwordHash: 'not-a-login' }).returning({ id: platformAdmins.id }))[0]!.id;
    world = await seeded('main');
  }, 120_000);

  afterAll(async () => {
    for (const table of [
      publicConsents, recoveryActions, signatureParticipants, signatureProcesses, followupContracts, contractVersions, contracts,
      crmOpportunityEvents, crmOpportunities, appointmentConfirmations, appointmentItems, attendances, appointments, payments,
      followups, procedures, patients,
    ]) {
      await getDatabase().delete(table).where(inArray(table.tenantId, tenantIds));
    }
    await cleanupIntegrationClinics(tenantIds);
    await getDatabase().delete(platformAdmins).where(eq(platformAdmins.id, adminId));
    await closeDatabase();
  });

  it('mostra a agenda de hoje no fuso da clínica, com quem atende e a confirmação do paciente', async () => {
    const body = await today(world.own);
    expect([body.date, body.timeZone, body.unavailable]).toEqual([TODAY, 'America/Sao_Paulo', []]);
    expect(body.agenda).toEqual([
      {
        appointmentId: world.ids.performed, startsAt: clinicTime(0, '08:00'), endsAt: clinicTime(0, '08:30'), time: '08:00',
        patient: { id: world.ids.bruno, name: 'Bruno Balcão' }, professional: null, procedures: [], status: 'confirmed', patientConfirmedAt: null, fitIn: false,
      },
      {
        appointmentId: world.ids.later, startsAt: clinicTime(0, '14:00'), endsAt: clinicTime(0, '14:30'), time: '14:00',
        patient: { id: world.ids.ana, name: 'Ana Agenda' }, professional: { userId: world.professional.userId, name: 'Paula Profissional' },
        procedures: [{ name: 'Limpeza de pele', quantity: 1 }], status: 'rescheduled', patientConfirmedAt: expect.any(Date), fitIn: false,
      },
    ]);
  });

  it('conta o que fazer agora, do mais urgente ao que pode esperar, e o dinheiro do dia', async () => {
    const body = await today(world.own);
    expect(todoOf(body)).toEqual(ADMIN_TODO.map((item) => [...item]));
    expect(body.todo[0]).toEqual({
      type: 'appointment_confirmations', count: 1, date: addDays(TODAY, 1), isTomorrow: true,
      target: { area: 'appointments', view: 'confirmations', date: addDays(TODAY, 1) },
    });
    expect(Object.fromEntries(body.todo.map((item) => [item.type, item.target]))).toMatchObject({
      site_opportunities: { area: 'opportunities', stage: 'new', origin: 'site' },
      overdue_appointments: { area: 'appointments', view: 'overdue', from: addDays(TODAY, -20) },
      representative_signatures: { area: 'signatures' },
      expenses_due: { area: 'expenses', status: 'open' },
      radar_open_balance: { area: 'recovery', list: 'open_balance' },
    });
    // Recebido hoje: sem o de ontem nem o excluído. A receber: por paciente atendido hoje.
    expect(body.payments).toEqual({
      receivedTodayCents: 22_000,
      receivableTotalCents: 30_000,
      receivables: [
        { patientId: world.ids.ana, name: 'Ana Agenda', balanceCents: 23_000 },
        { patientId: world.ids.carla, name: 'Carla Caixa', balanceCents: 7_000 },
      ],
    });
  });

  it('é uma rota só, para todos os papéis, e omite o que cada um não pode ver', async () => {
    expect((await call({ 'content-type': 'application/json' }, 'GET', PATH)).status).toBe(401);
    const ask = async (headers: Headers_) => {
      const response = await call(headers, 'GET', PATH);
      expect(response).toMatchObject({ status: 200, cache: 'no-store' });
      expect(response.text).not.toMatch(/SEGREDO|Ciphertext|Nonce|KeyVersion|notes|noShowReason|schemaSnapshot/);
      return { keys: Object.keys(response.body).sort(), types: response.body.todo.map((item: any) => item.type), body: response.body };
    };
    const everyone = ['agenda', 'date', 'timeZone', 'todo', 'unavailable'];

    const admin = await ask(world.own.headers());
    expect(admin.keys).toEqual([...everyone, 'payments'].sort());
    expect(Object.keys(admin.body.payments).sort()).toEqual(['receivableTotalCents', 'receivables', 'receivedTodayCents']);
    expect(admin.types).toEqual(expect.arrayContaining(ADMIN_TODO.map(([type]) => type)));

    const reception = await ask(world.reception.headers);
    expect(reception.keys).toEqual([...everyone, 'payments'].sort());
    // Total da clínica não é de quem cobra: nem o recebido nem a soma.
    expect(Object.keys(reception.body.payments)).toEqual(['receivables']);
    expect(reception.types).toEqual(expect.arrayContaining(['appointment_confirmations', 'site_opportunities', 'overdue_appointments', 'radar_open_balance']));
    expect(reception.types).not.toContain('representative_signatures');
    expect(reception.types).not.toContain('expenses_due');

    const professional = await ask(world.professional.headers);
    expect(professional.keys).toEqual(everyone);
    expect(new Set(professional.types)).toEqual(new Set(['appointment_confirmations', 'overdue_appointments']));
    // A agenda é a mesma para os três, como na tela de agenda.
    for (const other of [reception, professional]) expect(other.body.agenda).toEqual(admin.body.agenda);
  });

  it('não mistura clínicas', async () => {
    const theirs = await seeded('other');
    const mine = await today(world.own);
    expect(todoOf(mine)).toEqual(ADMIN_TODO.map((item) => [...item]));
    expect(mine.payments!.receivedTodayCents).toBe(22_000);
    expect(mine.agenda).toHaveLength(2);
    const text = JSON.stringify(mine);
    for (const id of Object.values(theirs.ids)) expect(text).not.toContain(id);
  }, 120_000);

  it('tira os itens dos recursos que a clínica não tem, sem depender de plano para o resto', async () => {
    const own = world.own;
    const revoke = (featureId: string) => getDatabase().insert(clinicEntitlements)
      .values({ tenantId: own.tenantId, featureId, mode: 'revoke', reason: 'Teste', createdByAdminId: adminId });
    const restore = () => getDatabase().delete(clinicEntitlements).where(eq(clinicEntitlements.tenantId, own.tenantId));
    const without = async (featureId: string) => {
      await revoke(featureId);
      try {
        return await today(own);
      } finally {
        await restore();
      }
    };
    const types = (body: Dashboard) => body.todo.map((item) => item.type);
    const all = ADMIN_TODO.map(([type]) => type as string);
    const allBut = (...gone: string[]) => all.filter((type) => !gone.includes(type));

    expect(types(await without('crm.recovery'))).toEqual(allBut('radar_open_balance', 'radar_stale_quote', 'radar_overdue_return'));
    expect(types(await without('crm.pipeline'))).toEqual(allBut('site_opportunities', 'radar_stale_quote'));
    expect(types(await without('dashboard.document_tasks'))).toEqual(allBut('representative_signatures'));
    const noReports = await without('finance.reports');
    expect(types(noReports)).toEqual(allBut('expenses_due'));
    expect(noReports.payments!.receivedTodayCents).toBe(22_000);
    // Sem a confirmação pelo paciente, as mesmas pessoas aparecem pelo risco de falta, uma vez só.
    const noConfirmation = await without('appointments.patient_confirmation');
    expect(todoOf(noConfirmation)[0]).toEqual(['radar_no_show_risk', 1]);
    expect(types(noConfirmation)).toEqual(['radar_no_show_risk', ...allBut('appointment_confirmations')]);

    const free = await clinic('free', null);
    await schedule(free.tenantId, await newPatient(free, 'Paciente Do Free'), clinicTime(-1, '10:00'));
    const body = await today(free);
    expect(todoOf(body)).toEqual([['overdue_appointments', 1]]);
    expect([body.agenda, body.payments, body.unavailable]).toEqual([[], { receivables: [], receivedTodayCents: 0, receivableTotalCents: 0 }, []]);
  });

  it('num dia vazio devolve listas vazias e nada a fazer', async () => {
    const own = await clinic('empty');
    const response = await call(own.headers(), 'GET', PATH);
    expect(response.body).toEqual({
      date: TODAY, timeZone: 'America/Sao_Paulo', agenda: [], payments: { receivables: [], receivedTodayCents: 0, receivableTotalCents: 0 }, todo: [], unavailable: [],
    });
  });

  it('perto da meia-noite vale o dia da clínica, não o de UTC', async () => {
    const own = await clinic('midnight');
    const { tenantId } = own;
    const at = (value: string) => new Date(value);
    const procedureId = await newProcedure(tenantId, 'Limpeza de pele');
    const patientId = await newPatient(own, 'Paciente Da Virada');
    await schedule(tenantId, patientId, at('2031-02-27T23:00:00-03:00'));
    await schedule(tenantId, patientId, at('2031-02-28T23:45:00-03:00'));
    await schedule(tenantId, patientId, at('2031-03-01T00:15:00-03:00'));
    const followupId = await newFollowup(tenantId, patientId, 1_000);
    await attend(tenantId, patientId, procedureId, at('2031-02-28T23:00:00-03:00'), followupId);
    await pay(tenantId, followupId, 1, at('2031-02-27T23:59:59-03:00'));
    await pay(tenantId, followupId, 10, at('2031-02-28T00:00:00-03:00'));
    await pay(tenantId, followupId, 100, at('2031-02-28T23:59:59-03:00'));
    await pay(tenantId, followupId, 200, at('2031-03-01T00:00:00-03:00'));
    await expense(own, '2031-02-28');
    await expense(own, '2031-03-01');

    const before = await today(own, at('2031-03-01T02:30:00Z'));
    expect(before.date).toBe('2031-02-28');
    expect(before.agenda!.map((item) => item.time)).toEqual(['23:45']);
    expect(before.payments).toMatchObject({ receivedTodayCents: 110, receivables: [{ patientId, balanceCents: 689 }] });
    // O das 23h de ontem venceu; o das 23h45 de hoje ainda não.
    expect(todoOf(before)).toEqual(expect.arrayContaining([['overdue_appointments', 1], ['appointment_confirmations', 1], ['expenses_due', 1]]));
    expect(before.todo.find((item) => item.type === 'appointment_confirmations')).toMatchObject({ date: '2031-03-01', isTomorrow: true });

    const after = await today(own, at('2031-03-01T03:30:00Z'));
    expect(after.date).toBe('2031-03-01');
    expect(after.agenda!.map((item) => item.time)).toEqual(['00:15']);
    expect(after.payments).toMatchObject({ receivedTodayCents: 200, receivables: [] });
    expect(todoOf(after)).toEqual(expect.arrayContaining([['overdue_appointments', 2], ['expenses_due', 2]]));
    expect(after.todo.map((item) => item.type)).not.toContain('appointment_confirmations');
  });

  it('uma fonte que falha não derruba o painel nem passa por vazia', async () => {
    const agenda = spyOn(schedulingModule, 'listAppointments').mockRejectedValueOnce(new Error('segredo do banco'));
    const radar = spyOn(recoveryModule, 'getRecoveryCounts').mockRejectedValueOnce(new Error('segredo do banco'));
    try {
      const response = await call(world.own.headers(), 'GET', PATH);
      expect(response.status).toBe(200);
      expect(response.text).not.toContain('segredo');
      expect(response.body.unavailable).toEqual(['agenda', 'radar']);
      expect(response.body).not.toHaveProperty('agenda');
      expect(response.body.payments.receivedTodayCents).toBe(22_000);
      const types = response.body.todo.map((item: any) => item.type);
      expect(types).toContain('overdue_appointments');
      expect(types.filter((type: string) => type.startsWith('radar_'))).toEqual([]);
    } finally {
      agenda.mockRestore();
      radar.mockRestore();
    }
  });
});
