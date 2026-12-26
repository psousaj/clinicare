import { afterAll, beforeAll, expect, it } from 'bun:test';
import { and, asc, eq, inArray } from 'drizzle-orm';
import {
  attendances, clinicAuditLog, clinicEntitlements, clinicSubscriptions, closeDatabase, followupInstallments, followupItems, followups, getDatabase,
  migrateDatabase, patients, payments, platformAdmins, procedures, recoveryActions,
} from '@clinicare/db';
import { app } from './app';
import type { ClinicSession } from './auth-routes';
import { civilDateOf } from './civil-date';
import { getDashboardToday } from './dashboard';
import { saveInstallments } from './installment-store';
import {
  addIntegrationMember, assertSafeIntegrationDatabase, cleanupIntegrationClinics, grantIntegrationPlan, integration,
  provisionIntegrationClinic, type IntegrationClinic,
} from './integration-support';
import { permissionsFor } from './permissions';
import { listReceivables } from './receivables';
import { getRecovery, getRecoveryCounts } from './recovery';
import { membersWithHistory } from './team-history';

type Headers_ = Record<string, string>;
type Member = Awaited<ReturnType<typeof addIntegrationMember>>;

const tenantIds: string[] = [];
const db = () => getDatabase();
const DAY = 86_400_000;
const TODAY = civilDateOf(new Date());
const day = (offset: number) => new Date(Date.parse(`${TODAY}T00:00:00Z`) + offset * DAY).toISOString().slice(0, 10);

async function call(headers: Headers_, method: string, path: string, body?: unknown) {
  const response = await app.request(path, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await response.text();
  return { status: response.status, body: text.startsWith('{') || text.startsWith('[') ? JSON.parse(text) : null, cache: response.headers.get('cache-control') };
}

async function ok(headers: Headers_, method: string, path: string, body?: unknown, status = method === 'POST' ? 201 : 200) {
  const response = await call(headers, method, path, body);
  expect({ path, status: response.status, body: response.status === status ? undefined : response.body }).toEqual({ path, status, body: undefined });
  return response.body;
}

async function clinic(label: string) {
  const created = await provisionIntegrationClinic(app, `installments-${label}`);
  tenantIds.push(created.tenantId);
  await grantIntegrationPlan(created.tenantId, 'pro');
  return created;
}

const newPatient = async (own: IntegrationClinic, fullName: string) => (await ok(own.headers(), 'POST', '/api/patients', { fullName })).id as string;

async function newProcedure(tenantId: string, priceCents = 10_000) {
  const id = crypto.randomUUID();
  await db().insert(procedures).values({ id, tenantId, name: `Procedimento ${id.slice(0, 8)}`, durationMinutes: 30, priceCents, sessionSchema: { type: 'object', properties: {} } });
  return id;
}

async function newFollowup(tenantId: string, patientId: string, priceCents: number, data: Partial<typeof followups.$inferInsert> = {}) {
  const id = crypto.randomUUID();
  await db().insert(followups).values({ id, tenantId, patientId, offerType: 'procedure', offerId: crypto.randomUUID(), offerNameSnapshot: 'Pacote', priceCents, ...data });
  return id;
}

/** Sessão realizada: é o que põe o saldo sem vencimento no radar. */
const attend = async (tenantId: string, patientId: string, followupId: string) => db().insert(attendances)
  .values({ tenantId, patientId, followupId, procedureId: await newProcedure(tenantId), procedureName: 'Sessão', performedAt: new Date(Date.now() - DAY), schemaSnapshot: {} });

const reprice = (followupId: string, priceCents: number) => db().update(followups).set({ priceCents }).where(eq(followups.id, followupId));
const pay = async (headers: Headers_, followupId: string, amountCents: number) =>
  (await ok(headers, 'POST', '/api/payments', { followupId, amountCents, method: 'pix', idempotencyKey: crypto.randomUUID() })).id as string;
const unpay = (headers: Headers_, paymentId: string) => ok(headers, 'DELETE', `/api/payments/${paymentId}`, { reason: 'engano' });

const path = (followupId: string) => `/api/followups/${followupId}/installments`;
const items = (...entries: Array<[number, number]>) => entries.map(([offset, amountCents]) => ({ dueOn: day(offset), amountCents }));
const put = (headers: Headers_, followupId: string, expectedPriceCents: number, installments: unknown) => call(headers, 'PUT', path(followupId), { expectedPriceCents, installments });
const define = (headers: Headers_, followupId: string, price: number, ...entries: Array<[number, number]>) =>
  ok(headers, 'PUT', path(followupId), { expectedPriceCents: price, installments: items(...entries) });
const stored = (followupId: string) => db().select().from(followupInstallments).where(eq(followupInstallments.followupId, followupId)).orderBy(asc(followupInstallments.position));
const rowOf = async (headers: Headers_, patientId: string, followupId: string) => (await ok(headers, 'GET', `/api/followups?patientId=${patientId}`)).find((row: any) => row.id === followupId);
const statusOf = (row: any) => row.installments.map((item: any) => [item.status, item.openCents]);

const receivables = (headers: Headers_, status: string, query = '') => ok(headers, 'GET', `/api/receivables?status=${status}${query}`);
const month = () => TODAY.slice(0, 7);
const reportTotal = async (headers: Headers_) => (await ok(headers, 'GET', `/api/finance/report?month=${month()}`)).receivableCents as number;
const radarList = async (headers: Headers_, type: string) => (await ok(headers, 'GET', '/api/crm/recovery?limit=100')).lists.find((list: any) => list.type === type);
const act = (headers: Headers_, key: string, action: string, extra: Record<string, unknown> = {}) => call(headers, 'POST', '/api/crm/recovery/actions', { key, action, ...extra });

async function actorOf(own: IntegrationClinic, role: 'admin' | 'reception' = 'admin') {
  const me = await ok(own.headers(), 'GET', '/api/auth/me');
  return { tenantId: own.tenantId, userId: me.user.id, permissions: permissionsFor(role) } as ClinicSession;
}

integration('A receber com vencimento, com PostgreSQL', () => {
  let main: IntegrationClinic, other: IntegrationClinic;
  let reception: Member, professional: Member;
  let adminId: string;

  beforeAll(async () => {
    assertSafeIntegrationDatabase();
    await migrateDatabase();
    main = await clinic('main');
    other = await clinic('other');
    reception = await addIntegrationMember(app, main.tenantId, 'reception', 'Rita Recepção');
    professional = await addIntegrationMember(app, main.tenantId, 'professional', 'Paula Profissional');
    const email = `installments-operator-${crypto.randomUUID()}@example.test`;
    adminId = (await db().insert(platformAdmins).values({ name: 'Operador', email, passwordHash: 'not-a-login' }).returning({ id: platformAdmins.id }))[0]!.id;
  }, 120_000);

  afterAll(async () => {
    if (tenantIds.length) {
      for (const table of [recoveryActions, followupInstallments, attendances, payments, followupItems, followups, procedures, patients]) {
        await db().delete(table).where(inArray(table.tenantId, tenantIds));
      }
      await cleanupIntegrationClinics(tenantIds);
    }
    await db().delete(platformAdmins).where(eq(platformAdmins.id, adminId));
    await closeDatabase();
  }, 60_000);

  it('três parcelas e um pagamento de uma e meia; excluir o pagamento reabre as certas', async () => {
    const patient = await newPatient(main, 'Ana Três Vezes');
    const followupId = await newFollowup(main.tenantId, patient, 30_000);
    const saved = await define(reception.headers, followupId, 30_000, [30, 10_000], [-30, 10_000], [0, 10_000]);
    expect(saved).toEqual({
      followupId, priceCents: 30_000,
      receivable: { outstandingCents: 30_000, overdueCents: 10_000, upcomingCents: 20_000, undatedCents: 0 },
      // Gravadas na ordem do vencimento.
      installments: [
        { position: 1, dueOn: day(-30), amountCents: 10_000, openCents: 10_000, status: 'overdue' },
        { position: 2, dueOn: day(0), amountCents: 10_000, openCents: 10_000, status: 'upcoming' },
        { position: 3, dueOn: day(30), amountCents: 10_000, openCents: 10_000, status: 'upcoming' },
      ],
    });

    const first = await pay(reception.headers, followupId, 5_000);
    await pay(reception.headers, followupId, 10_000);
    const paid = await rowOf(reception.headers, patient, followupId);
    expect(statusOf(paid)).toEqual([['paid', 0], ['upcoming', 5_000], ['upcoming', 10_000]]);
    expect(paid.receivable).toEqual({ outstandingCents: 15_000, overdueCents: 0, upcomingCents: 15_000, undatedCents: 0 });

    await unpay(main.headers(), first);
    expect(statusOf(await rowOf(reception.headers, patient, followupId))).toEqual([['paid', 0], ['upcoming', 10_000], ['upcoming', 10_000]]);

    // Quem não cobra não vê cronograma nem saldo.
    const clinical = await rowOf(professional.headers, patient, followupId);
    for (const key of ['installments', 'receivable', 'payments']) expect(clinical).not.toHaveProperty(key);
    expect(await ok(main.headers(), 'GET', `/api/followups/${followupId}`)).toMatchObject({ installments: [{}, {}, {}] });
    expect(await membersWithHistory(db(), main.tenantId, [reception.userId, professional.userId])).toEqual(new Set([reception.userId]));
  });

  it('confere valor, soma, estado, papel, clínica e paciente antes de gravar', async () => {
    const patient = await newPatient(main, 'Vera Validação');
    const followupId = await newFollowup(main.tenantId, patient, 20_000);
    await define(main.headers(), followupId, 20_000, [10, 20_000]);
    const before = await stored(followupId);

    for (const [expected, installments, status, code] of [
      [20_000, items([10, 19_999]), 400, 'INSTALLMENTS_SUM_MISMATCH'],
      [20_000, items(...Array.from({ length: 25 }, (_, index): [number, number] => [index, 800])), 400, 'INSTALLMENTS_INVALID'],
      [20_000, [{ dueOn: '2030-02-30', amountCents: 20_000 }], 400, 'DATE_INVALID'],
      [20_000, undefined, 400, 'INSTALLMENTS_INVALID'],
      [undefined, items([10, 20_000]), 400, 'INSTALLMENTS_INVALID'],
      [19_000, items([10, 19_000]), 409, 'FOLLOWUP_PRICE_CHANGED'],
      [19_000, [], 409, 'FOLLOWUP_PRICE_CHANGED'],
    ] as const) {
      expect({ installments, ...await put(main.headers(), followupId, expected as number, installments) }).toMatchObject({ status, body: { code } });
    }
    expect((await put(professional.headers, followupId, 20_000, [])).body).toMatchObject({ code: 'CLINIC_PERMISSION_REQUIRED' });
    expect((await put(other.headers(), followupId, 20_000, [])).status).toBe(404);
    for (const id of [crypto.randomUUID(), 'nao-e-uuid']) expect((await put(main.headers(), id, 20_000, [])).status).toBe(404);
    expect((await call({ 'content-type': 'application/json' }, 'PUT', path(followupId), {})).status).toBe(401);
    expect(await stored(followupId)).toEqual(before);

    await db().update(followups).set({ status: 'cancelled', cancellationReason: 'engano', cancelledAt: new Date() }).where(eq(followups.id, followupId));
    expect(await put(main.headers(), followupId, 20_000, [])).toMatchObject({ status: 409, body: { code: 'FOLLOWUP_CANCELLED' } });
    // Cancelado sai do a receber, com o cronograma guardado.
    expect(statusOf(await rowOf(main.headers(), patient, followupId))).toEqual([['void', 0]]);

    await db().update(followups).set({ status: 'active', cancellationReason: null, cancelledAt: null }).where(eq(followups.id, followupId));
    await db().update(patients).set({ deletedAt: new Date() }).where(eq(patients.id, patient));
    expect(await put(main.headers(), followupId, 20_000, [])).toMatchObject({ status: 409, body: { code: 'PATIENT_ARCHIVED' } });
    expect(await stored(followupId)).toEqual(before);
  });

  it('sem o plano não grava, mas o cronograma continua valendo e pode ser removido', async () => {
    const own = await clinic('plan');
    const headers = own.headers();
    const patient = await newPatient(own, 'Paula Plano');
    const followupId = await newFollowup(own.tenantId, patient, 10_000);
    await define(headers, followupId, 10_000, [-5, 10_000]);
    await db().delete(clinicSubscriptions).where(eq(clinicSubscriptions.tenantId, own.tenantId));

    expect(await put(headers, followupId, 10_000, items([5, 10_000]))).toMatchObject({ status: 403, body: { code: 'SAAS_CAPABILITY_REQUIRED' } });
    expect((await rowOf(headers, patient, followupId)).receivable).toEqual({ outstandingCents: 10_000, overdueCents: 10_000, upcomingCents: 0, undatedCents: 0 });
    expect((await receivables(headers, 'overdue')).items).toMatchObject([{ patient: { id: patient }, amountCents: 10_000, dueOn: day(-5) }]);
    expect((await ok(headers, 'GET', '/api/dashboard/today')).todo).toContainEqual({ type: 'overdue_installments', count: 1, amountCents: 10_000, target: { area: 'receivables', status: 'overdue' } });

    expect(await ok(headers, 'PUT', path(followupId), { expectedPriceCents: 10_000, installments: [] })).toMatchObject({ installments: [], receivable: { overdueCents: 0, undatedCents: 10_000 } });
    expect(await stored(followupId)).toEqual([]);
    expect((await receivables(headers, 'overdue')).items).toEqual([]);
  });

  it('atrasado, a vencer e sem vencimento somam o a receber, na lista, no radar e no painel', async () => {
    const own = await clinic('sum');
    const headers = own.headers();
    const [ana, bia, caio, dora, edu] = [
      await newPatient(own, 'Ana Soma'), await newPatient(own, 'Bia Sobe'), await newPatient(own, 'Caio Desce'), await newPatient(own, 'Dora Arquivada'), await newPatient(own, 'Edu Cancelado'),
    ];
    const entries: Array<[string, string]> = [];
    const owe = async (patientId: string, price: number, data: Partial<typeof followups.$inferInsert> = {}, ...installments: Array<[number, number]>) => {
      const followupId = await newFollowup(own.tenantId, patientId, price, data);
      await attend(own.tenantId, patientId, followupId);
      if (installments.length) await define(headers, followupId, price, ...installments);
      entries.push([patientId, followupId]);
      return followupId;
    };
    // Sem cronograma: nada vira atraso.
    await owe(ana, 1_100);
    // Pagamento maior que a primeira parcela, e um excluído.
    const split = await owe(ana, 30_000, {}, [-20, 10_000], [-10, 10_000], [20, 10_000]);
    await pay(headers, split, 13_000);
    await unpay(headers, await pay(headers, split, 7_000));
    // Preço que sobe e preço que desce depois do cronograma.
    const up = await owe(bia, 20_000, {}, [-3, 10_000], [15, 10_000]);
    await reprice(up, 27_500);
    const down = await owe(caio, 30_000, {}, [-40, 10_000], [-1, 10_000], [40, 10_000]);
    await pay(headers, down, 2_000);
    await reprice(down, 15_000);
    await owe(dora, 9_000, {}, [-5, 9_000]);
    const cancelled = await owe(edu, 8_000, {}, [-5, 8_000]);
    await db().update(patients).set({ deletedAt: new Date() }).where(eq(patients.id, dora));
    await ok(headers, 'PATCH', `/api/followups/${cancelled}/state`, { status: 'cancelled', reason: 'desistiu' });

    const [overdue, upcoming, undated] = [await receivables(headers, 'overdue'), await receivables(headers, 'upcoming'), await receivables(headers, 'undated')];
    expect(overdue.totals).toEqual({ outstandingCents: 58_600, overdueCents: 30_000, upcomingCents: 20_000, undatedCents: 8_600 });
    expect(overdue.totals.outstandingCents).toBe(await reportTotal(headers));
    const amounts = (list: any) => list.items.map((item: any) => [item.patient.name, item.amountCents, item.dueOn]);
    expect(amounts(overdue)).toEqual([['Caio Desce', 13_000, day(-40)], ['Ana Soma', 7_000, day(-10)], ['Bia Sobe', 10_000, day(-3)]]);
    expect(amounts(upcoming)).toEqual([['Bia Sobe', 10_000, day(15)], ['Ana Soma', 10_000, day(20)]]);
    expect(amounts(undated)).toEqual([['Ana Soma', 1_100, null], ['Bia Sobe', 7_500, null]]);
    for (const [bucket, list] of [['overdueCents', overdue], ['upcomingCents', upcoming], ['undatedCents', undated]] as const) {
      expect(list.items.reduce((sum: number, item: any) => sum + item.amountCents, 0)).toBe(overdue.totals[bucket]);
    }
    // A mesma conta por acompanhamento na ficha.
    for (const [patientId, followupId] of entries) {
      const { receivable } = await rowOf(headers, patientId, followupId);
      expect(receivable.overdueCents + receivable.upcomingCents + receivable.undatedCents).toBe(receivable.outstandingCents);
    }

    // O radar separa a parcela atrasada do saldo sem vencimento: nenhuma dívida aparece duas vezes.
    const [late, openBalance] = [await radarList(headers, 'overdue_installment'), await radarList(headers, 'open_balance')];
    expect(late.items.map((item: any) => [item.person.name, item.valueCents, item.referenceDate, item.overdueInstallments])).toEqual([
      ['Caio Desce', 13_000, day(-40), 2], ['Ana Soma', 7_000, day(-10), 1], ['Bia Sobe', 10_000, day(-3), 1],
    ]);
    expect(late.items[1]).toMatchObject({ type: 'overdue_installment', key: `overdue_installment:${split}`, followupId: split, message: { templateKind: 'charge', amountCents: 7_000 } });
    expect(openBalance.items.map((item: any) => [item.person.name, item.valueCents])).toEqual([['Bia Sobe', 7_500], ['Ana Soma', 1_100]]);
    expect([late.total, openBalance.total]).toEqual([3, 2]);
    expect(await getRecoveryCounts(own.tenantId)).toMatchObject({ overdue_installment: 3, open_balance: 2 });

    const dashboard = await ok(headers, 'GET', '/api/dashboard/today');
    expect(dashboard.todo).toContainEqual({ type: 'overdue_installments', count: 4, amountCents: 30_000, target: { area: 'receivables', status: 'overdue' } });
    // O radar do painel não repete as mesmas parcelas.
    expect(dashboard.todo.map((item: any) => item.type)).not.toContain('radar_overdue_installment');
    const desk = await addIntegrationMember(app, own.tenantId, 'reception');
    const deskToday = await ok(desk.headers, 'GET', '/api/dashboard/today');
    expect(deskToday.todo.find((item: any) => item.type === 'overdue_installments')).toEqual({ type: 'overdue_installments', count: 4, target: { area: 'receivables', status: 'overdue' } });
    const deskList = await receivables(desk.headers, 'overdue');
    expect(deskList).not.toHaveProperty('totals');
    expect(deskList.items).toEqual(overdue.items);
  }, 60_000);

  it('vale para o atendimento avulso', async () => {
    const own = await clinic('standalone');
    const headers = own.headers();
    const patient = await newPatient(own, 'Avelino Avulso');
    const attendance = await ok(headers, 'POST', '/api/attendances', { patientId: patient, procedureId: await newProcedure(own.tenantId, 9_000) });
    await define(headers, attendance.followupId, 9_000, [-1, 4_000], [30, 5_000]);
    await pay(headers, attendance.followupId, 1_000);
    expect((await receivables(headers, 'overdue')).items).toMatchObject([{ amountCents: 3_000, followups: [{ id: attendance.followupId, offerType: 'procedure', priceCents: 9_000, amountCents: 3_000, dueOn: day(-1) }] }]);
    expect((await radarList(headers, 'overdue_installment')).total).toBe(1);
    expect((await radarList(headers, 'open_balance')).total).toBe(0);
  });

  it('pagina por cursor sem repetir nem pular, mesmo com a lista mudando entre as páginas', async () => {
    const own = await clinic('pages');
    const headers = own.headers();
    const followupIds: string[] = [];
    const patientIds: string[] = [];
    for (const [name, offset] of [['Elis', -1], ['Bruno', -3], ['Alice', -3], ['Dario', -2], ['Carla', -3]] as const) {
      const patient = await newPatient(own, name);
      const followupId = await newFollowup(own.tenantId, patient, 1_000);
      await define(headers, followupId, 1_000, [offset, 1_000]);
      patientIds.push(patient);
      followupIds.push(followupId);
    }
    const names = (list: any) => list.items.map((item: any) => item.patient.name);
    const first = await receivables(headers, 'overdue', '&limit=2');
    expect(names(first)).toEqual(['Alice', 'Bruno']);
    // Quem já saiu na primeira página quita: a segunda continua de onde parou.
    await pay(headers, followupIds[2]!, 1_000);
    const second = await receivables(headers, 'overdue', `&limit=2&cursor=${first.nextCursor}`);
    expect(names(second)).toEqual(['Carla', 'Dario']);
    const third = await receivables(headers, 'overdue', `&limit=2&cursor=${second.nextCursor}`);
    expect([names(third), third.nextCursor]).toEqual([['Elis'], null]);
    expect(Buffer.from(first.nextCursor, 'base64url').toString()).not.toContain('Bruno');
    expect((await ok(headers, 'GET', '/api/receivables?status=upcoming')).items).toEqual([]);

    for (const [query, code] of [
      ['', 'RECEIVABLES_STATUS_INVALID'], ['?status=paid', 'RECEIVABLES_STATUS_INVALID'], ['?status=overdue&limit=0', 'RECEIVABLES_LIMIT_INVALID'],
      ['?status=overdue&limit=101', 'RECEIVABLES_LIMIT_INVALID'], ['?status=overdue&cursor=xx', 'RECEIVABLES_CURSOR_INVALID'],
      [`?status=undated&cursor=${first.nextCursor}`, 'RECEIVABLES_CURSOR_INVALID'],
    ]) expect({ query, ...await call(headers, 'GET', `/api/receivables${query}`) }).toMatchObject({ status: 400, body: { code } });
    // Cursor com paciente de outra clínica não serve.
    expect(await call(other.headers(), 'GET', `/api/receivables?status=overdue&cursor=${first.nextCursor}`)).toMatchObject({ status: 400, body: { code: 'RECEIVABLES_CURSOR_INVALID' } });
    expect((await receivables(other.headers(), 'overdue')).items.map((item: any) => item.patient.id)).not.toContain(patientIds[0]);
    expect((await call(professional.headers, 'GET', '/api/receivables?status=overdue')).status).toBe(403);
    expect((await call(headers, 'GET', '/api/receivables?status=overdue')).cache).toBe('no-store');
  }, 60_000);

  it('a virada do dia segue o fuso da clínica', async () => {
    const own = await clinic('midnight');
    const patient = await newPatient(own, 'Nina Noite');
    const followupId = await newFollowup(own.tenantId, patient, 7_000);
    await ok(own.headers(), 'PUT', path(followupId), { expectedPriceCents: 7_000, installments: [{ dueOn: '2030-05-10', amountCents: 7_000 }] });
    const actor = await actorOf(own);
    // 23:59 e 00:01 em São Paulo; em UTC os dois já são dia 11.
    const before = new Date('2030-05-11T02:59:00Z'), after = new Date('2030-05-11T03:01:00Z');
    const at = async (now: Date) => ({
      overdue: (await listReceivables(actor, { status: 'overdue' }, now)).items.length,
      upcoming: (await listReceivables(actor, { status: 'upcoming' }, now)).items.length,
      radar: (await getRecovery(own.tenantId, undefined, now)).lists.find((list) => list.type === 'overdue_installment')!.total,
      panel: (await getDashboardToday(actor, now)).todo.filter((item) => item.type === 'overdue_installments').length,
    });
    expect(await at(before)).toEqual({ overdue: 0, upcoming: 1, radar: 0, panel: 0 });
    expect(await at(after)).toEqual({ overdue: 1, upcoming: 0, radar: 1, panel: 1 });
  });

  it('no radar, a parcela atrasada volta só quando há um vencimento novo, e as ações antigas continuam', async () => {
    const own = await clinic('radar');
    const headers = own.headers();
    const patient = await newPatient(own, 'Rosa Radar');
    const followupId = await newFollowup(own.tenantId, patient, 30_000);
    await attend(own.tenantId, patient, followupId);
    const [balanceKey, key] = [`open_balance:${followupId}`, `overdue_installment:${followupId}`];
    // Dispensado antes de haver cronograma: definir vencimentos não traz o saldo de volta.
    expect((await act(headers, balanceKey, 'dismissed')).status).toBe(201);
    await define(headers, followupId, 20_000 + 10_000, [-20, 10_000], [-10, 10_000], [10, 9_000], [20, 1_000]);
    await reprice(followupId, 36_000);
    expect((await radarList(headers, 'open_balance')).items).toEqual([]);

    const listed = async () => (await radarList(headers, 'overdue_installment')).items;
    expect(await listed()).toMatchObject([{ key, referenceDate: day(-20), valueCents: 20_000, lastAction: null }]);
    const contact = await act(headers, key, 'contacted');
    expect(contact).toMatchObject({ status: 201, body: { type: 'overdue_installment' } });
    expect((await act(headers, key, 'recovered', { valueCents: 10_000 })).status).toBe(201);
    expect(await listed()).toEqual([]);
    // Pagamento de parte da mais antiga: o vencimento é o mesmo, continua recuperado.
    await pay(headers, followupId, 4_000);
    expect(await listed()).toEqual([]);
    // Quitada a mais antiga, o vencimento seguinte é uma ocorrência nova.
    await pay(headers, followupId, 6_000);
    expect(await listed()).toMatchObject([{ key, referenceDate: day(-10), valueCents: 10_000 }]);
    expect((await act(headers, key, 'contacted')).status).toBe(201);

    // Quitado o atraso, o contato fica nos chamados recentes com a data em que foi chamado.
    const last = await pay(headers, followupId, 10_000);
    expect(await listed()).toEqual([]);
    const recent = (await ok(headers, 'GET', '/api/crm/recovery')).recentContacts.items;
    expect(recent).toMatchObject([{ type: 'overdue_installment', key, followupId, referenceDate: day(-10), valueCents: null }]);
    expect((await act(headers, key, 'recovered', { valueCents: 10_000, contactId: recent[0].contactId })).status).toBe(201);
    // Excluído o pagamento, a ocorrência já recuperada não reaparece.
    await unpay(headers, last);
    expect(await listed()).toEqual([]);

    await db().delete(recoveryActions).where(and(eq(recoveryActions.tenantId, own.tenantId), eq(recoveryActions.itemKey, key)));
    expect((await act(headers, key, 'dismissed')).status).toBe(201);
    expect(await listed()).toEqual([]);
    const without = await newFollowup(own.tenantId, patient, 100);
    expect(await act(headers, `overdue_installment:${without}`, 'contacted')).toMatchObject({ status: 404, body: { code: 'RECOVERY_ITEM_NOT_FOUND' } });
    expect((await act(other.headers(), key, 'contacted')).status).toBe(404);
    expect((await db().select().from(clinicAuditLog).where(eq(clinicAuditLog.tenantId, own.tenantId))).length).toBeGreaterThan(0);
  }, 60_000);

  it('duas gravações ao mesmo tempo deixam um cronograma só', async () => {
    const patient = await newPatient(main, 'Cida Corrida');
    const followupId = await newFollowup(main.tenantId, patient, 12_000);
    for (let round = 0; round < 5; round++) {
      const results = await Promise.all([
        put(main.headers(), followupId, 12_000, items([1, 6_000], [2, 6_000])),
        put(reception.headers, followupId, 12_000, items([3, 4_000], [4, 4_000], [5, 4_000])),
      ]);
      expect(results.map((result) => result.status)).toEqual([200, 200]);
      const rows = await stored(followupId);
      expect([2, 3]).toContain(rows.length);
      expect(rows.reduce((sum, row) => sum + row.amountCents, 0)).toBe(12_000);
    }
  });

  it('grava na transação de quem chama, e desfaz junto', async () => {
    const patient = await newPatient(main, 'Tina Transação');
    const actor = await actorOf(main);
    const followupId = crypto.randomUUID();
    const create = (fail: boolean) => db().transaction(async (tx) => {
      await tx.insert(followups).values({ id: followupId, tenantId: main.tenantId, patientId: patient, offerType: 'procedure', offerId: crypto.randomUUID(), offerNameSnapshot: 'Orçamento', priceCents: 500 });
      await saveInstallments(tx, { tenantId: main.tenantId, followupId, priceCents: 500, installments: items([1, 500]), actorUserId: actor.userId });
      if (fail) throw new Error('falha depois das parcelas');
    });
    await expect(create(true)).rejects.toThrow('falha depois');
    expect(await stored(followupId)).toEqual([]);
    await create(false);
    expect(await stored(followupId)).toMatchObject([{ position: 1, dueOn: day(1), amountCents: 500, createdByUserId: actor.userId }]);
  });
});
