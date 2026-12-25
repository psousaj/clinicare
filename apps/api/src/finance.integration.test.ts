import { afterAll, beforeAll, expect, it } from 'bun:test';
import { and, eq, inArray } from 'drizzle-orm';
import {
  appointmentItems, appointments, attendances, clinicAuditLog, clinicExpenses, closeDatabase, comboItems, combos, events, followupItems,
  followups, followupSnapshots, getDatabase, migrateDatabase, patients, payments, procedures, tenants,
} from '@clinicare/db';
import { app } from './app';
import { civilDateOf } from './civil-date';
import {
  addIntegrationMember, assertSafeIntegrationDatabase, cleanupIntegrationClinics, grantIntegrationPlan, integration,
  provisionIntegrationClinic, type IntegrationClinic,
} from './integration-support';
import { membersWithHistory } from './team-history';

type Headers_ = Record<string, string>;
type Member = Awaited<ReturnType<typeof addIntegrationMember>>;

const tenantIds: string[] = [];
const CNPJ = '11222333000181';

async function call(headers: Headers_, method: string, path: string, body?: unknown) {
  const response = await app.request(path, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await response.text();
  return { status: response.status, body: text.startsWith('{') || text.startsWith('[') ? JSON.parse(text) : null, cache: response.headers.get('cache-control') };
}

/** Como `call`, mas falha com a resposta à vista se o status não for o esperado. */
async function ok(headers: Headers_, method: string, path: string, body?: unknown, status = method === 'POST' ? 201 : 200) {
  const response = await call(headers, method, path, body);
  expect({ path, status: response.status, body: response.status === status ? undefined : response.body }).toEqual({ path, status, body: undefined });
  return response.body;
}

async function clinic(label: string, plan: 'standard' | 'pro' | null = 'pro') {
  const created = await provisionIntegrationClinic(app, `finance-${label}`);
  tenantIds.push(created.tenantId);
  if (plan) await grantIntegrationPlan(created.tenantId, plan);
  return created;
}

async function userIdOf(headers: Headers_) {
  return (await ok(headers, 'GET', '/api/auth/me')).user.id as string;
}

async function newProcedure(tenantId: string, priceCents: number) {
  const id = crypto.randomUUID();
  await getDatabase().insert(procedures).values({ id, tenantId, name: `Procedimento ${id.slice(0, 8)}`, durationMinutes: 30, priceCents, sessionSchema: { type: 'object', properties: {} } });
  return id;
}

const newPatient = async (admin: IntegrationClinic, fullName: string, cpf?: string) =>
  (await ok(admin.headers(), 'POST', '/api/patients', { fullName, ...(cpf ? { cpf } : {}) })).id as string;

/** Acompanhamento de um combo, pelo preço e com os itens informados. */
async function comboFollowup(admin: IntegrationClinic, patientId: string, priceCents: number, sessions: Array<{ priceCents: number; sessions: number }>) {
  const comboId = crypto.randomUUID();
  await getDatabase().insert(combos).values({ id: comboId, tenantId: admin.tenantId, name: `Combo ${comboId.slice(0, 8)}`, priceCents });
  const procedureIds: string[] = [];
  for (const item of sessions) {
    const procedureId = await newProcedure(admin.tenantId, item.priceCents);
    procedureIds.push(procedureId);
    await getDatabase().insert(comboItems).values({ tenantId: admin.tenantId, comboId, procedureId, sessions: item.sessions });
  }
  const followup = await ok(admin.headers(), 'POST', '/api/followups', { patientId, offerType: 'combo', offerId: comboId });
  const items = procedureIds.map((id) => followup.items.find((item: any) => item.procedureId === id).id as string);
  return { id: followup.id as string, patientId, items };
}

/** Atendimento da sessão do item `index` do acompanhamento, pela API. */
const perform = (headers: Headers_, followup: { patientId: string; items: string[] }, index: number, performedAt: string, professionalUserId?: string) =>
  ok(headers, 'POST', '/api/attendances', { patientId: followup.patientId, followupItemId: followup.items[index], performedAt, ...(professionalUserId ? { professionalUserId } : {}) });

const pay = (headers: Headers_, followupId: string, amountCents: number, receivedAt?: string) =>
  ok(headers, 'POST', '/api/payments', { followupId, amountCents, method: 'pix', receivedAt, idempotencyKey: crypto.randomUUID() });

const expense = (change: Record<string, unknown> = {}) => ({ description: 'Aluguel da sala da Dona Quitéria', category: 'rent', amountCents: 10_000, dueOn: '2025-03-10', ...change });

const setRate = (headers: Headers_, userId: string, startsOn: string, basisPoints: number) =>
  call(headers, 'PUT', `/api/finance/commission-rates/${userId}/${startsOn}`, { basisPoints });

/** Resumo e linhas do repasse de uma pessoa no mês. */
const commissionOf = (headers: Headers_, userId: string, month: string) => ok(headers, 'GET', `/api/finance/commissions/${userId}?month=${month}`);
/** [liberado, falta pagar, repasse] de cada linha. */
const money = (detail: any) => detail.lines.map((line: any) => [line.releasedCents, line.pendingCents, line.commissionCents]);
const emptyGroup = { attendances: 0, withoutValue: 0, valueCents: 0, releasedCents: 0, pendingCents: 0 };

/** Toda rota nova, com um corpo válido. */
const financeRoutes = (userId: string): Array<[string, string, unknown?]> => [
  ['GET', '/api/finance/expenses?month=2025-03'],
  ['POST', '/api/finance/expenses', expense()],
  ['PUT', `/api/finance/expenses/${crypto.randomUUID()}`, expense()],
  ['PATCH', `/api/finance/expenses/${crypto.randomUUID()}/payment`, { paid: true }],
  ['DELETE', `/api/finance/expenses/${crypto.randomUUID()}`, { reason: 'duplicada' }],
  ['GET', '/api/finance/report?month=2025-03'],
  ['GET', '/api/finance/commissions?month=2025-03'],
  ['GET', `/api/finance/commissions/${userId}?month=2025-03`],
  ['GET', '/api/finance/commission-rates'],
  ['PUT', `/api/finance/commission-rates/${userId}/2025-01-01`, { basisPoints: 1000 }],
  ['DELETE', `/api/finance/commission-rates/${userId}/2025-01-01`],
];

integration('financeiro e repasse com PostgreSQL', () => {
  let main: IntegrationClinic;
  let other: IntegrationClinic;
  let standard: IntegrationClinic;
  let reception: Member;
  let professional: Member;
  let adminId: string;

  beforeAll(async () => {
    assertSafeIntegrationDatabase();
    await migrateDatabase();
    main = await clinic('main');
    other = await clinic('other');
    standard = await clinic('standard', 'standard');
    reception = await addIntegrationMember(app, main.tenantId, 'reception', 'Rita Recepção');
    professional = await addIntegrationMember(app, main.tenantId, 'professional', 'Paula Profissional');
    adminId = await userIdOf(main.headers());
  });

  afterAll(async () => {
    for (const table of [payments, attendances, appointmentItems, appointments, followupSnapshots, followupItems, followups, comboItems, combos, events, procedures, patients]) {
      await getDatabase().delete(table).where(inArray(table.tenantId, tenantIds));
    }
    await cleanupIntegrationClinics(tenantIds);
    await closeDatabase();
  });

  it('financeiro é só do administrador e do plano Pró', async () => {
    for (const [method, path, body] of financeRoutes(professional.userId)) {
      for (const headers of [reception.headers, professional.headers]) {
        expect({ path, ...await call(headers, method, path, body) }).toMatchObject({ path, status: 403, body: { code: 'CLINIC_PERMISSION_REQUIRED' } });
      }
      expect({ path, ...await call(standard.headers(), method, path, body) }).toMatchObject({ path, status: 403, body: { code: 'SAAS_CAPABILITY_REQUIRED' } });
    }
    for (const headers of [reception.headers, professional.headers]) {
      for (const method of ['GET', 'PUT']) {
        expect(await call(headers, method, '/api/clinic/profile', method === 'PUT' ? {} : undefined)).toMatchObject({ status: 403, body: { code: 'CLINIC_PERMISSION_REQUIRED' } });
      }
    }
    // Dados da clínica e recibo não dependem de plano.
    expect((await call(standard.headers(), 'GET', '/api/clinic/profile')).status).toBe(200);
  });

  it('recusa mês e data inválidos', async () => {
    for (const month of ['', '2025-13', '2025-3', '25-03', '1999-12', '2025-03-01', 'abc']) {
      for (const path of ['/api/finance/report', '/api/finance/commissions', `/api/finance/commissions/${adminId}`, '/api/finance/expenses']) {
        expect({ path, month, ...await call(main.headers(), 'GET', `${path}?month=${month}`) }).toMatchObject({ path, month, status: 400, body: { code: 'MONTH_INVALID' } });
      }
    }
    expect((await call(main.headers(), 'GET', '/api/finance/report')).status).toBe(400);
    expect((await call(main.headers(), 'GET', '/api/finance/expenses')).status).toBe(400);
    expect((await call(main.headers(), 'GET', '/api/finance/expenses?month=2025-03&status=late')).status).toBe(400);
    for (const change of [
      { description: ' ' }, { description: 'x'.repeat(201) }, { category: 'aluguel' }, { amountCents: 0 }, { amountCents: 1.5 },
      { amountCents: '100' }, { amountCents: 3_000_000_000 }, { dueOn: '2025-02-30' }, { dueOn: '10/03/2025' }, { paidOn: '2099-01-01' },
    ]) {
      expect({ change, status: (await call(main.headers(), 'POST', '/api/finance/expenses', expense(change))).status }).toEqual({ change, status: 400 });
    }
    expect((await setRate(main.headers(), adminId, '2025-02-30', 100)).status).toBe(400);
  });

  it('cria, edita, paga e exclui despesas, com auditoria sem a descrição', async () => {
    const own = await clinic('expenses');
    const headers = own.headers();
    const late = await ok(headers, 'POST', '/api/finance/expenses', expense());
    expect(late).toMatchObject({ description: 'Aluguel da sala da Dona Quitéria', category: 'rent', amountCents: 10_000, dueOn: '2025-03-10', paidOn: null, overdue: true });
    const paid = await ok(headers, 'POST', '/api/finance/expenses', expense({ dueOn: '2025-03-31', paidOn: '2025-04-01', category: 'staff', amountCents: 2_500 }));
    expect(paid).toMatchObject({ paidOn: '2025-04-01', overdue: false });
    const future = await ok(headers, 'POST', '/api/finance/expenses', expense({ dueOn: '2099-03-10', amountCents: 700 }));
    expect(future.overdue).toBe(false);

    const [row] = await getDatabase().select().from(clinicExpenses).where(eq(clinicExpenses.id, late.id));
    expect(JSON.stringify(row)).not.toContain('Quitéria');

    const ids = async (query: string) => (await ok(headers, 'GET', `/api/finance/expenses?${query}`)).map((item: any) => item.id);
    expect(await ids('month=2025-03')).toEqual([late.id, paid.id]);
    expect(await ids('month=2025-03&status=paid')).toEqual([paid.id]);
    expect(await ids('month=2025-03&status=open')).toEqual([late.id]);
    expect(await ids('month=2025-04')).toEqual([]);
    expect(await ids('status=open')).toEqual([late.id, future.id]);
    expect((await ok(headers, 'GET', '/api/finance/report?month=2025-03')).openExpenses)
      .toEqual({ count: 2, amountCents: 10_700, overdueCount: 1, overdueCents: 10_000 });

    const edited = await ok(headers, 'PUT', `/api/finance/expenses/${late.id}`, expense({ amountCents: 12_000, description: 'Aluguel de março' }));
    expect(edited).toMatchObject({ amountCents: 12_000, description: 'Aluguel de março', paidOn: null });
    expect((await ok(headers, 'PATCH', `/api/finance/expenses/${late.id}/payment`, { paid: true })).paidOn).toBe(civilDateOf(new Date()));
    expect((await ok(headers, 'PATCH', `/api/finance/expenses/${late.id}/payment`, { paid: true, paidOn: '2025-03-12' })).paidOn).toBe('2025-03-12');
    expect((await ok(headers, 'GET', '/api/finance/report?month=2025-03')).expensesCents).toBe(12_000);
    expect(await ok(headers, 'PATCH', `/api/finance/expenses/${late.id}/payment`, { paid: false })).toMatchObject({ paidOn: null, overdue: true });
    expect((await call(headers, 'PATCH', `/api/finance/expenses/${late.id}/payment`, {})).status).toBe(400);
    await ok(headers, 'PATCH', `/api/finance/expenses/${late.id}/payment`, { paid: true, paidOn: '2025-03-12' });

    expect((await call(headers, 'DELETE', `/api/finance/expenses/${late.id}`, {})).status).toBe(400);
    const removed = await ok(headers, 'DELETE', `/api/finance/expenses/${late.id}`, { reason: 'Lançada em duplicidade por Ana' });
    expect(await ok(headers, 'DELETE', `/api/finance/expenses/${late.id}`, { reason: 'outro motivo' })).toEqual(removed);
    expect(await ids('month=2025-03')).toEqual([paid.id]);
    expect((await ok(headers, 'GET', '/api/finance/report?month=2025-03')).expensesCents).toBe(0);
    expect((await call(headers, 'PUT', `/api/finance/expenses/${late.id}`, expense())).status).toBe(404);
    expect((await call(headers, 'PATCH', `/api/finance/expenses/${late.id}/payment`, { paid: true })).status).toBe(404);
    expect((await call(headers, 'DELETE', '/api/finance/expenses/abc', { reason: 'x' })).status).toBe(404);

    // Outra clínica não vê nem mexe.
    expect((await call(main.headers(), 'PUT', `/api/finance/expenses/${paid.id}`, expense())).status).toBe(404);
    expect((await call(main.headers(), 'PATCH', `/api/finance/expenses/${paid.id}/payment`, { paid: false })).status).toBe(404);
    expect((await call(main.headers(), 'DELETE', `/api/finance/expenses/${paid.id}`, { reason: 'x' })).status).toBe(404);
    expect(await ok(main.headers(), 'GET', '/api/finance/expenses?month=2025-03')).toEqual([]);

    const audit = await getDatabase().select().from(clinicAuditLog).where(and(eq(clinicAuditLog.tenantId, own.tenantId), eq(clinicAuditLog.targetId, late.id)));
    expect(audit.map((entry) => entry.action).sort()).toEqual([
      'finance.expense.create', 'finance.expense.delete', 'finance.expense.pay', 'finance.expense.pay', 'finance.expense.pay',
      'finance.expense.unpay', 'finance.expense.update',
    ]);
    expect(audit.find((entry) => entry.action === 'finance.expense.update')!.detail).toMatchObject({ fields: ['description', 'amountCents'] });
    for (const word of ['Aluguel', 'Quitéria', 'duplicidade', 'Ana']) expect(JSON.stringify(audit)).not.toContain(word);
  });

  it('repetir o envio com o mesmo id não cria outra despesa nem audita de novo', async () => {
    const own = await clinic('expense-replay'), other = await clinic('expense-replay-other');
    const headers = own.headers(), id = crypto.randomUUID();
    const body = { ...expense({ paidOn: '2025-03-10' }), id: id.toUpperCase() };
    const [first, second] = await Promise.all([ok(headers, 'POST', '/api/finance/expenses', body), ok(headers, 'POST', '/api/finance/expenses', body)]);
    expect(first).toEqual(second);
    expect(first).toMatchObject({ id, description: body.description });
    expect(await ok(headers, 'POST', '/api/finance/expenses', body)).toEqual(first);
    expect(await ok(headers, 'GET', '/api/finance/expenses?month=2025-03')).toHaveLength(1);
    expect((await ok(headers, 'GET', '/api/finance/report?month=2025-03')).expensesCents).toBe(10_000);
    const audit = () => getDatabase().select().from(clinicAuditLog).where(eq(clinicAuditLog.targetId, id));
    expect(await audit()).toHaveLength(1);

    const refused = await call(headers, 'POST', '/api/finance/expenses', { ...body, amountCents: 1 });
    expect(refused).toMatchObject({ status: 409, body: { code: 'EXPENSE_ID_CONFLICT' } });
    for (const change of [{ description: 'Outra' }, { category: 'staff' }, { dueOn: '2025-03-11' }, { paidOn: null }]) {
      expect((await call(headers, 'POST', '/api/finance/expenses', { ...body, ...change })).status).toBe(409);
    }
    // Outra clínica recebe a mesma recusa, com o mesmo conteúdo ou não, sem ver nada.
    const foreign = await call(other.headers(), 'POST', '/api/finance/expenses', body);
    expect(foreign.status).toBe(409);
    expect(foreign.body).toEqual(refused.body);
    expect(await ok(other.headers(), 'GET', '/api/finance/expenses?month=2025-03')).toEqual([]);
    await ok(headers, 'DELETE', `/api/finance/expenses/${id}`, { reason: 'duplicada' });
    expect((await call(headers, 'POST', '/api/finance/expenses', body)).status).toBe(409);
    expect((await audit()).map((entry) => entry.action).sort()).toEqual(['finance.expense.create', 'finance.expense.delete']);
    expect((await call(headers, 'POST', '/api/finance/expenses', { ...expense(), id: 'abc' })).status).toBe(400);
  });

  it('relatório separa os meses no fuso da clínica e soma o que há a receber hoje', async () => {
    const own = await clinic('report');
    const headers = own.headers();
    const patientId = await newPatient(own, 'Zulmira Quintanilha');
    const followup = await comboFollowup(own, patientId, 100_000, [{ priceCents: 1000, sessions: 1 }]);
    // São Paulo está três horas atrás: 02h de 1º de abril em UTC ainda é março na clínica.
    await pay(headers, followup.id, 1_000, '2025-04-01T02:00:00Z');
    await pay(headers, followup.id, 2_000, '2025-04-01T03:00:00Z');
    await pay(headers, followup.id, 300, '2024-04-01T03:00:00Z');
    await pay(headers, followup.id, 40, '2024-04-01T02:59:59Z'); // Março de 2024: fora dos 12 meses de março de 2025.
    const removed = await pay(headers, followup.id, 5_000, '2025-03-15T12:00:00Z');
    await ok(headers, 'DELETE', `/api/payments/${removed.id}`, { reason: 'lançado errado' });
    await ok(headers, 'POST', '/api/finance/expenses', expense({ amountCents: 400, paidOn: '2025-03-31' }));

    const cancelled = await comboFollowup(own, await newPatient(own, 'Cancelado da Silva'), 9_000, [{ priceCents: 1000, sessions: 1 }]);
    await pay(headers, cancelled.id, 100, '2025-03-20T12:00:00Z');
    await ok(headers, 'POST', `/api/followups/${cancelled.id}/cancel`, { reason: 'desistiu' }, 200);

    const march = await ok(headers, 'GET', '/api/finance/report?month=2025-03');
    expect(march).toMatchObject({
      month: '2025-03', receivedCents: 1_100, expensesCents: 400, balanceCents: 700,
      periods: { inProgress: false, current: { from: '2025-03-01', to: '2025-03-31' }, previous: { from: '2025-02-01', to: '2025-02-28' } },
      receivableCents: 100_000 - 3_340,
    });
    expect(march.series).toHaveLength(12);
    expect(march.series[0]).toEqual({ month: '2024-04', receivedCents: 300, expensesCents: 0, balanceCents: 300 });
    const april = await ok(headers, 'GET', '/api/finance/report?month=2025-04');
    expect(april).toMatchObject({ receivedCents: 2_000, expensesCents: 0, receivableCents: 100_000 - 3_340 });
    expect(april.comparison.received).toEqual({ currentCents: 2_000, previousCents: 1_100, changeCents: 900, percent: 81.8 });
    expect((await call(headers, 'GET', '/api/finance/report?month=2025-04')).cache).toBe('no-store');

    // Só quem gerencia a clínica recebe total: as rotas de pagamento devolvem um pagamento ou os de um acompanhamento.
    const desk = await addIntegrationMember(app, own.tenantId, 'reception');
    const list = await ok(desk.headers, 'GET', `/api/followups/${followup.id}/payments`);
    for (const item of list) {
      expect(Object.keys(item).sort()).toEqual(['_id', 'amountCents', 'appointmentId', 'createdAt', 'deletedAt', 'deletionReason', 'followupId', 'id', 'installments', 'method', 'notes', 'receivedAt']);
    }
  });

  it('gera o recibo do pagamento, sem depender de plano', async () => {
    const own = await clinic('receipt', 'standard');
    const headers = own.headers();
    await ok(headers, 'PUT', '/api/clinic/profile', { name: 'Clínica Aurora', cnpj: CNPJ, address: 'Rua das Flores, 10', phone: '(85) 98888-7777' });
    const patientId = await newPatient(own, 'Zulmira Quintanilha', '123.456.789-01');
    const followup = await comboFollowup(own, patientId, 200_000, [{ priceCents: 1000, sessions: 1 }]);
    const payment = await pay(headers, followup.id, 123_456, '2025-04-01T02:00:00Z');
    const desk = await addIntegrationMember(app, own.tenantId, 'reception');

    const receipt = await call(desk.headers, 'GET', `/api/payments/${payment.id}/receipt`);
    expect(receipt.status).toBe(200);
    expect(receipt.cache).toBe('no-store');
    expect(receipt.body).toEqual({
      number: payment.id.slice(0, 8).toUpperCase(), paymentId: payment.id,
      clinic: { name: 'Clínica Aurora', cnpj: CNPJ, address: 'Rua das Flores, 10', phone: '85988887777', logoUrl: null },
      patient: { name: 'Zulmira Quintanilha', cpf: '12345678901' },
      offer: { type: 'combo', name: expect.stringMatching(/^Combo /) },
      amountCents: 123_456, amountInWords: 'mil duzentos e trinta e quatro reais e cinquenta e seis centavos',
      method: 'pix', installments: 1, receivedAt: '2025-04-01T02:00:00.000Z', date: '2025-03-31',
    });

    const attending = await addIntegrationMember(app, own.tenantId, 'professional');
    expect((await call(attending.headers, 'GET', `/api/payments/${payment.id}/receipt`)).status).toBe(403);
    expect((await call(main.headers(), 'GET', `/api/payments/${payment.id}/receipt`)).status).toBe(404);
    expect((await call(headers, 'GET', '/api/payments/abc/receipt')).status).toBe(404);
    await ok(headers, 'DELETE', `/api/payments/${payment.id}`, { reason: 'estorno' });
    expect(await call(headers, 'GET', `/api/payments/${payment.id}/receipt`)).toMatchObject({ status: 409, body: { code: 'PAYMENT_DELETED' } });
    expect((await call(main.headers(), 'GET', `/api/payments/${payment.id}/receipt`)).status).toBe(404);
  });

  it('edita os dados da clínica com a validação do cadastro e audita só os campos', async () => {
    const own = await clinic('profile', null);
    const headers = own.headers();
    const before = await ok(headers, 'GET', '/api/clinic/profile');
    expect(before).toEqual({ name: before.name, cnpj: null, address: null, phone: null });
    const valid = { name: 'Clínica Boreal', cnpj: '11.222.333/0001-81', address: ' Av. Central, 1 ', phone: '(85) 3333-4444' };
    for (const change of [{ name: ' ' }, { cnpj: '11111111111111' }, { cnpj: undefined }, { address: '' }, { phone: '123' }]) {
      expect((await call(headers, 'PUT', '/api/clinic/profile', { ...valid, ...change })).status).toBe(400);
    }
    const saved = { name: 'Clínica Boreal', cnpj: CNPJ, address: 'Av. Central, 1', phone: '8533334444' };
    expect(await ok(headers, 'PUT', '/api/clinic/profile', valid)).toEqual(saved);
    expect(await ok(headers, 'PUT', '/api/clinic/profile', valid)).toEqual(saved);
    expect(await ok(headers, 'PUT', '/api/clinic/profile', { ...valid, phone: '85999990000' })).toEqual({ ...saved, phone: '85999990000' });
    expect(await ok(headers, 'GET', '/api/clinic/profile')).toEqual({ ...saved, phone: '85999990000' });
    expect((await ok(main.headers(), 'GET', '/api/clinic/profile')).name).not.toBe('Clínica Boreal');

    const audit = await getDatabase().select().from(clinicAuditLog)
      .where(and(eq(clinicAuditLog.tenantId, own.tenantId), eq(clinicAuditLog.action, 'clinic.profile.update'))).orderBy(clinicAuditLog.createdAt);
    expect(audit.map((entry) => entry.detail)).toEqual([{ fields: ['name', 'cnpj', 'address', 'phone'] }, { fields: ['phone'] }]);

    await ok(headers, 'PATCH', '/api/auth/me', { clinicName: 'Clínica Cruzeiro' });
    expect((await ok(headers, 'GET', '/api/clinic/profile')).name).toBe('Clínica Cruzeiro');
    const [tenant] = await getDatabase().select().from(tenants).where(eq(tenants.id, own.tenantId));
    expect(tenant!.cnpj).toBe(CNPJ);
  });

  it('a soma das sessões de meses diferentes é o preço contratado', async () => {
    const own = await clinic('months');
    const headers = own.headers();
    const id = await userIdOf(headers);
    const patientId = await newPatient(own, 'Zulmira Quintanilha');
    // 10001 centavos em 3 sessões de um item e 1 de outro: sobra centavo no rateio.
    const combo = await comboFollowup(own, patientId, 10_001, [{ priceCents: 1000, sessions: 3 }, { priceCents: 2000, sessions: 1 }]);
    await perform(headers, combo, 0, '2025-01-10T15:00:00Z');
    await perform(headers, combo, 0, '2025-02-01T02:59:00Z'); // Ainda 31 de janeiro na clínica.
    await perform(headers, combo, 1, '2025-02-10T15:00:00Z');
    await perform(headers, combo, 0, '2025-03-10T15:00:00Z');
    const dropped = await perform(headers, await comboFollowup(own, patientId, 500, [{ priceCents: 500, sessions: 1 }]), 0, '2025-02-11T15:00:00Z');
    await ok(headers, 'PATCH', `/api/attendances/${dropped.id}/cancel`, { reason: 'engano' });

    await pay(headers, combo.id, 10_001, '2025-01-05T15:00:00Z');
    const monthOf = async (month: string) => (await commissionOf(headers, id, month)).summary;
    const [january, february, march] = [await monthOf('2025-01'), await monthOf('2025-02'), await monthOf('2025-03')];
    expect([january.attendances, february.attendances, march.attendances]).toEqual([2, 1, 1]);
    expect(january.valueCents + february.valueCents + march.valueCents).toBe(10_001);
    expect(january.releasedCents + february.releasedCents + march.releasedCents).toBe(10_001);

    // Cancelar o acompanhamento não apaga o valor das sessões feitas.
    await perform(headers, await comboFollowup(own, patientId, 800, [{ priceCents: 400, sessions: 2 }]), 0, '2025-05-10T15:00:00Z');
    const [cancelled] = await getDatabase().select({ id: followups.id }).from(followups).where(and(eq(followups.tenantId, own.tenantId), eq(followups.priceCents, 800)));
    await pay(headers, cancelled!.id, 400, '2025-05-11T15:00:00Z');
    await ok(headers, 'POST', `/api/followups/${cancelled!.id}/cancel`, { reason: 'desistiu' }, 200);
    // Metade paga: metade da sessão feita, mesmo com o acompanhamento cancelado.
    expect(await monthOf('2025-05')).toMatchObject({ valueCents: 400, releasedCents: 200, pendingCents: 200 });
  });

  it('libera pelo recebido: adiantado, atrasado, parcial, pagamento excluído, outros meses e outros profissionais', async () => {
    const own = await clinic('received');
    const headers = own.headers();
    const ownerId = await userIdOf(headers);
    const doctor = await addIntegrationMember(app, own.tenantId, 'professional', 'Bruna Alves');
    await ok(headers, 'PUT', `/api/finance/commission-rates/${ownerId}/2025-01-01`, { basisPoints: 5000 });
    await ok(headers, 'PUT', `/api/finance/commission-rates/${doctor.userId}/2025-01-01`, { basisPoints: 1000 });
    // Muda o percentual depois dos atendimentos e antes dos pagamentos atrasados: não vale para eles.
    await ok(headers, 'PUT', `/api/finance/commission-rates/${ownerId}/2025-04-01`, { basisPoints: 9000 });
    const patientId = await newPatient(own, 'Zulmira Quintanilha');

    // Adiantado: pago em janeiro, sessão em março.
    const early = await comboFollowup(own, patientId, 2_000, [{ priceCents: 1000, sessions: 1 }]);
    await pay(headers, early.id, 2_000, '2025-01-05T15:00:00Z');
    await perform(headers, early, 0, '2025-03-10T15:00:00Z');
    // Parcial: combo de 4 sessões de 1000, uma em janeiro, outra em fevereiro (de outra pessoa); metade paga em março.
    const half = await comboFollowup(own, patientId, 4_000, [{ priceCents: 1000, sessions: 4 }]);
    await perform(headers, half, 0, '2025-01-10T15:00:00Z');
    await perform(headers, half, 0, '2025-02-10T15:00:00Z', doctor.userId);
    const wrong = await pay(headers, half.id, 4_000, '2025-02-15T15:00:00Z');
    await ok(headers, 'DELETE', `/api/payments/${wrong.id}`, { reason: 'lançado errado' });
    await pay(headers, half.id, 2_000, '2025-03-15T15:00:00Z');
    // Sem sessão alguma ainda não gera repasse.
    const idle = await comboFollowup(own, patientId, 7_000, [{ priceCents: 1000, sessions: 1 }]);
    await pay(headers, idle.id, 7_000, '2025-03-01T15:00:00Z');

    expect(await commissionOf(headers, ownerId, '2025-01')).toMatchObject({ summary: { attendances: 1, valueCents: 1000, releasedCents: 0, pendingCents: 1000, commissionCents: 0 } });
    expect((await commissionOf(headers, ownerId, '2025-02')).lines).toEqual([]);
    const march = await commissionOf(headers, ownerId, '2025-03');
    expect(march.lines.map((line: any) => [line.date, line.valueCents, line.releasedCents, line.pendingCents, line.basisPoints, line.commissionCents])).toEqual([
      ['2025-01-10', 1000, 500, 500, 5000, 250], ['2025-03-10', 2000, 2000, 0, 5000, 1000],
    ]);
    expect(march.summary).toEqual({ attendances: 2, withoutValue: 0, valueCents: 3000, releasedCents: 2500, pendingCents: 500, commissionCents: 1250 });
    expect(await ok(headers, 'GET', '/api/finance/commissions?month=2025-03')).toEqual({
      month: '2025-03',
      totals: [
        { userId: doctor.userId, name: 'Bruna Alves', attendances: 1, withoutValue: 0, valueCents: 1000, releasedCents: 500, pendingCents: 500, commissionCents: 50 },
        { userId: ownerId, name: expect.any(String), attendances: 2, withoutValue: 0, valueCents: 3000, releasedCents: 2500, pendingCents: 500, commissionCents: 1250 },
      ],
      withoutRate: [],
      withoutProfessional: emptyGroup,
    });

    // Quitado em maio, fora de qualquer mês com sessão: só o que faltava, pelo percentual do dia do atendimento.
    const rest = await pay(headers, half.id, 2_000, '2025-05-02T15:00:00Z');
    expect(money(await commissionOf(headers, ownerId, '2025-05'))).toEqual([[500, 0, 250]]);
    expect(money(await commissionOf(headers, doctor.userId, '2025-05'))).toEqual([[500, 0, 50]]);
    // Excluir um pagamento muda meses já vistos.
    await ok(headers, 'DELETE', `/api/payments/${rest.id}`, { reason: 'cheque voltou' });
    expect((await commissionOf(headers, ownerId, '2025-05')).lines).toEqual([]);
  });

  it('respeita a virada do mês no fuso e o mês corrente vai até agora', async () => {
    const own = await clinic('boundary');
    const headers = own.headers();
    const id = await userIdOf(headers);
    const patientId = await newPatient(own, 'Zulmira Quintanilha');
    const followup = await comboFollowup(own, patientId, 1_000, [{ priceCents: 500, sessions: 2 }]);
    // São Paulo está três horas atrás: 02h59 de 1º de abril em UTC ainda é março.
    await perform(headers, followup, 0, '2025-04-01T02:59:00Z');
    await pay(headers, followup.id, 500, '2025-04-01T03:00:00Z');
    expect(money(await commissionOf(headers, id, '2025-03'))).toEqual([[0, 500, null]]);
    expect(money(await commissionOf(headers, id, '2025-04'))).toEqual([[250, 250, null]]);

    // Sessão e pagamento com data futura não contam enquanto a data não chega.
    const month = civilDateOf(new Date()).slice(0, 7);
    await pay(headers, followup.id, 500, new Date(Date.now() + 3_600_000).toISOString());
    expect((await commissionOf(headers, id, month)).lines).toEqual([]);
    await perform(headers, followup, 0, new Date().toISOString());
    expect(money(await commissionOf(headers, id, month))).toEqual([[250, 250, null]]);
  });

  it('procedimento avulso gera cobrança ao ser realizado: entra no repasse pelo preço, a liberar', async () => {
    const own = await clinic('single');
    const headers = own.headers();
    const id = await userIdOf(headers);
    const patientId = await newPatient(own, 'Zulmira Quintanilha');
    const procedureId = await newProcedure(own.tenantId, 900);
    const appointment = await ok(headers, 'POST', '/api/appointments', {
      patientId, startsAt: new Date().toISOString(), endsAt: new Date(Date.now() + 1_800_000).toISOString(), items: [{ procedureId }],
    });
    await ok(headers, 'POST', `/api/appointments/${appointment.id}/confirm`, {}, 200);
    const detail = await commissionOf(headers, id, civilDateOf(new Date()).slice(0, 7));
    expect(detail.lines).toEqual([expect.objectContaining({ patientId, valueCents: 900, releasedCents: 0, pendingCents: 900, commissionCents: null })]);
    expect(detail.summary).toEqual({ ...emptyGroup, attendances: 1, valueCents: 900, pendingCents: 900, commissionCents: 0 });
  });

  it('evento: o total devido é o valor realizado, e o pacote só vale quando feito inteiro', async () => {
    const own = await clinic('event');
    const headers = own.headers();
    const id = await userIdOf(headers);
    await ok(headers, 'PUT', `/api/finance/commission-rates/${id}/2025-01-01`, { basisPoints: 10_000 });
    const patientId = await newPatient(own, 'Zulmira Quintanilha');
    const [single, first, second, comboId, followupId, eventId] = [await newProcedure(own.tenantId, 700), await newProcedure(own.tenantId, 1000), await newProcedure(own.tenantId, 3000), crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
    const today = civilDateOf(new Date());
    // Evento com contrato nasce ocioso; aqui interessam os itens, então o acompanhamento é gravado já ativo.
    await getDatabase().insert(events).values({ id: eventId, tenantId: own.tenantId, name: 'Dia do cuidado', eventDate: today });
    await getDatabase().insert(followups).values({ id: followupId, tenantId: own.tenantId, patientId, offerType: 'event', offerId: eventId, eventId, eventDate: today, status: 'active', offerNameSnapshot: 'Dia do cuidado', priceCents: 0 });
    const item = (procedureId: string, priceCents: number, sessionsTotal: number, pack = false) => ({
      id: crypto.randomUUID(), tenantId: own.tenantId, followupId, procedureId, procedureName: 'Item', sessionsTotal, durationMinutes: 30, priceCents, sessionSchema: {},
      ...(pack ? { comboId, comboName: 'Pacote', packagePriceCents: 2000 } : {}),
    });
    const items = [item(single, 700, 2), item(first, 1000, 1, true), item(second, 3000, 1, true)];
    await getDatabase().insert(followupItems).values(items);
    const month = today.slice(0, 7);
    const summary = async () => (await commissionOf(headers, id, month)).summary;

    // Nada realizado: o acompanhamento vale zero e não há o que receber nem dividir.
    expect(await summary()).toMatchObject({ valueCents: 0, releasedCents: 0, commissionCents: 0 });
    await ok(headers, 'POST', '/api/attendances', { patientId, followupItemId: items[0]!.id });
    await pay(headers, followupId, 700);
    expect(await summary()).toMatchObject({ valueCents: 700, releasedCents: 700, pendingCents: 0, commissionCents: 700 });

    // Pacote feito inteiro no mesmo ato: o devido vai a 2700, e os 700 pagos passam a valer para todas as sessões.
    const appointment = await ok(headers, 'POST', '/api/appointments', {
      patientId, startsAt: new Date().toISOString(), endsAt: new Date(Date.now() + 3_600_000).toISOString(),
      items: [{ followupItemId: items[1]!.id, quantity: 1 }, { followupItemId: items[2]!.id, quantity: 1 }],
    });
    await ok(headers, 'POST', `/api/appointments/${appointment.id}/confirm`, {}, 200);
    // 700, 500 e 1500 × 700 / 2700, cada um arredondado.
    expect(await summary()).toEqual({ attendances: 3, withoutValue: 0, valueCents: 2700, releasedCents: 181 + 130 + 389, pendingCents: 519 + 370 + 1111, commissionCents: 700 });
    await pay(headers, followupId, 2000);
    expect(await summary()).toMatchObject({ valueCents: 2700, releasedCents: 2700, pendingCents: 0, commissionCents: 2700 });
  });

  it('quem já estava desativado com saldo deixa de contar no a receber, sem mudar o recebido', async () => {
    const own = await clinic('archived');
    const headers = own.headers();
    const patientIds = [await newPatient(own, 'Ativa Devedora'), await newPatient(own, 'Desativada Devedora')];
    for (const patientId of patientIds) {
      const followup = await comboFollowup(own, patientId, 30_000, [{ priceCents: 30_000, sessions: 1 }]);
      await pay(headers, followup.id, 10_000);
    }
    const month = civilDateOf(new Date()).slice(0, 7);
    const read = () => ok(headers, 'GET', `/api/finance/report?month=${month}`);
    const before = await read();
    expect(before.receivableCents).toBe(40_000);
    // Como a rota antiga de excluir deixava: só `deleted_at`, sem conferir saldo nem acompanhamento.
    await getDatabase().update(patients).set({ deletedAt: new Date() }).where(eq(patients.id, patientIds[1]!));
    expect(await read()).toEqual({ ...before, receivableCents: 20_000 });
  });

  it('repasse por pessoa: percentual no meio do mês, sem profissional, sem percentual e quem foi desativado', async () => {
    const own = await clinic('commission');
    const headers = own.headers();
    const ownerId = await userIdOf(headers);
    const doctor = await addIntegrationMember(app, own.tenantId, 'professional', 'Bruna Alves');
    const desk = await addIntegrationMember(app, own.tenantId, 'reception', 'Carla Balcão');
    const patientId = await newPatient(own, 'Zulmira Quintanilha');
    const followup = await comboFollowup(own, patientId, 40_004, [{ priceCents: 1000, sessions: 4 }]);
    await pay(headers, followup.id, 40_004, '2025-07-01T15:00:00Z');
    await perform(headers, followup, 0, '2025-07-10T15:00:00Z', doctor.userId); // Sem percentual ainda.
    await perform(headers, followup, 0, '2025-07-15T15:00:00Z', doctor.userId);
    await perform(headers, followup, 0, '2025-07-20T15:00:00Z', doctor.userId);
    const orphan = await perform(headers, followup, 0, '2025-07-21T15:00:00Z', doctor.userId);
    // Registro anterior à equipe: sem profissional.
    await getDatabase().update(attendances).set({ performedByUserId: null }).where(eq(attendances.id, orphan.id));

    expect((await setRate(headers, doctor.userId, '2025-07-15', 3000)).body).toEqual({ userId: doctor.userId, startsOn: '2025-07-15', basisPoints: 3000 });
    expect((await setRate(headers, doctor.userId, '2025-07-20', 5000)).status).toBe(200);
    expect((await setRate(headers, ownerId, '2025-01-01', 10_000)).status).toBe(200);
    for (const basisPoints of [-1, 10_001, 1.5, '100']) {
      expect((await call(headers, 'PUT', `/api/finance/commission-rates/${doctor.userId}/2025-07-15`, { basisPoints })).body.code).toBe('COMMISSION_RATE_INVALID');
    }
    expect(await setRate(headers, desk.userId, '2025-01-01', 1000)).toMatchObject({ status: 400, body: { code: 'COMMISSION_ROLE_INVALID' } });
    // Gente de outra clínica não existe aqui.
    expect((await setRate(headers, professional.userId, '2025-01-01', 1000)).status).toBe(404);
    expect((await call(headers, 'GET', `/api/finance/commissions/${professional.userId}?month=2025-07`)).status).toBe(404);
    expect((await setRate(main.headers(), doctor.userId, '2025-07-15', 1)).status).toBe(404);
    expect((await call(main.headers(), 'DELETE', `/api/finance/commission-rates/${doctor.userId}/2025-07-15`)).status).toBe(404);

    await ok(headers, 'PATCH', `/api/team/members/${doctor.userId}`, { active: false });

    const report = await ok(headers, 'GET', '/api/finance/commissions?month=2025-07');
    expect(report).toEqual({
      month: '2025-07',
      totals: [{ userId: doctor.userId, name: 'Bruna Alves', attendances: 2, withoutValue: 0, valueCents: 20_002, releasedCents: 20_002, pendingCents: 0, commissionCents: 3_000 + 5_001 }],
      withoutRate: [{ userId: doctor.userId, name: 'Bruna Alves', attendances: 1, withoutValue: 0, valueCents: 10_001, releasedCents: 10_001, pendingCents: 0 }],
      withoutProfessional: { attendances: 1, withoutValue: 0, valueCents: 10_001, releasedCents: 10_001, pendingCents: 0 },
    });
    const detail = await ok(headers, 'GET', `/api/finance/commissions/${doctor.userId}?month=2025-07`);
    expect(detail.summary).toEqual({ attendances: 3, withoutValue: 0, valueCents: 30_003, releasedCents: 30_003, pendingCents: 0, commissionCents: 8_001 });
    expect(detail.lines.map((line: any) => [line.date, line.basisPoints, line.valueCents, line.commissionCents])).toEqual([
      ['2025-07-10', null, 10_001, null], ['2025-07-15', 3000, 10_001, 3_000], ['2025-07-20', 5000, 10_001, 5_001],
    ]);
    expect(detail.lines[0]).toMatchObject({ patientId, patientName: 'Zulmira Quintanilha', procedureName: expect.any(String), performedAt: '2025-07-10T15:00:00.000Z' });
    // Nada de outra clínica.
    expect(await ok(other.headers(), 'GET', '/api/finance/commissions?month=2025-07')).toEqual({ month: '2025-07', totals: [], withoutRate: [], withoutProfessional: emptyGroup });

    const rates = await ok(headers, 'GET', '/api/finance/commission-rates');
    expect(rates.map((row: any) => row.userId).sort()).toEqual([doctor.userId, ownerId].sort());
    expect(rates.find((row: any) => row.userId === doctor.userId)).toEqual({
      userId: doctor.userId, name: 'Bruna Alves', role: 'professional', active: false,
      rates: [{ startsOn: '2025-07-15', basisPoints: 3000 }, { startsOn: '2025-07-20', basisPoints: 5000 }],
    });
    expect(await ok(headers, 'DELETE', `/api/finance/commission-rates/${doctor.userId}/2025-07-20`)).toEqual({ deleted: true });
    expect((await call(headers, 'DELETE', `/api/finance/commission-rates/${doctor.userId}/2025-07-20`)).status).toBe(404);
    expect((await ok(headers, 'GET', `/api/finance/commissions/${doctor.userId}?month=2025-07`)).summary.commissionCents).toBe(6_000);
    const audit = await getDatabase().select().from(clinicAuditLog).where(and(eq(clinicAuditLog.tenantId, own.tenantId), eq(clinicAuditLog.targetId, doctor.userId), eq(clinicAuditLog.action, 'finance.commission.set')));
    expect(audit).toHaveLength(2);
  });

  it('percentual e despesa contam como histórico de quem os tem', async () => {
    const own = await clinic('history');
    const headers = own.headers();
    const fresh = await addIntegrationMember(app, own.tenantId, 'professional');
    const author = await addIntegrationMember(app, own.tenantId, 'admin');
    const ids = [fresh.userId, author.userId];
    expect(await membersWithHistory(getDatabase(), own.tenantId, ids)).toEqual(new Set());
    expect((await setRate(headers, fresh.userId, '2025-01-01', 100)).status).toBe(200);
    await ok(author.headers, 'POST', '/api/finance/expenses', expense());
    // A auditoria já contaria; sem ela, a referência da própria linha continua valendo.
    await getDatabase().delete(clinicAuditLog).where(eq(clinicAuditLog.tenantId, own.tenantId));
    expect(await membersWithHistory(getDatabase(), own.tenantId, ids)).toEqual(new Set(ids));
  });

  it('o histórico do paciente não devolve colunas cifradas', async () => {
    const own = await clinic('patient-history');
    const headers = own.headers();
    const patientId = await newPatient(own, 'Zulmira Quintanilha');
    const followup = await comboFollowup(own, patientId, 5_000, [{ priceCents: 1000, sessions: 2 }]);
    await ok(headers, 'POST', '/api/appointments', {
      patientId, startsAt: new Date(Date.now() + 86_400_000).toISOString(), endsAt: new Date(Date.now() + 88_200_000).toISOString(),
      notes: 'observação reservada', items: [{ followupItemId: followup.items[0], quantity: 1 }],
    });
    await ok(headers, 'POST', '/api/attendances', { patientId, followupItemId: followup.items[0], notes: 'nota da sessão', data: {} });
    await pay(headers, followup.id, 100);
    const history = await ok(headers, 'GET', `/api/patients/${patientId}/history`);
    expect(history.events.map((event: any) => event.type).sort()).toEqual(['appointment', 'attendance', 'followup', 'payment']);
    expect(JSON.stringify(history)).not.toMatch(/Ciphertext|Nonce|KeyVersion/i);
    expect(Object.keys(history.events.find((event: any) => event.type === 'appointment').details).sort()).toEqual([
      '_id', 'createdAt', 'endsAt', 'id', 'noShowReason', 'patientConfirmedAt', 'patientId', 'professionalName', 'professionalUserId', 'startsAt', 'status', 'updatedAt',
    ]);
  });
});
