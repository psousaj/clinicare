/** Relatório mensal gerencial (spec 2.1 E). */
import { afterAll, beforeAll, expect, it } from 'bun:test';
import { eq, inArray } from 'drizzle-orm';
import {
  appointments, attendances, closeDatabase, comboItems, combos, followupInstallments, followupItems, followups, followupSnapshots, getDatabase, migrateDatabase, patients,
  payments, procedures,
} from '@clinicare/db';
import { app } from './app';
import { civilDateOf } from './civil-date';
import {
  addIntegrationMember, assertSafeIntegrationDatabase, cleanupIntegrationClinics, grantIntegrationPlan, integration, provisionIntegrationClinic,
  type IntegrationClinic,
} from './integration-support';

type Headers_ = Record<string, string>;

const tenantIds: string[] = [];
const db = () => getDatabase();

async function call(headers: Headers_, method: string, path: string, body?: unknown) {
  const response = await app.request(path, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await response.text();
  return { status: response.status, cache: response.headers.get('cache-control'), body: (text ? JSON.parse(text) : null) as any };
}

async function ok(headers: Headers_, method: string, path: string, body?: unknown) {
  const response = await call(headers, method, path, body);
  expect([path, response.status, response.status < 300 ? undefined : response.body]).toEqual([path, response.status < 300 ? response.status : 200, undefined]);
  return response.body;
}

async function clinic(label: string, plan: 'standard' | 'pro' = 'pro') {
  const own = await provisionIntegrationClinic(app, `management-${label}`);
  tenantIds.push(own.tenantId);
  await grantIntegrationPlan(own.tenantId, plan);
  return own;
}

async function newProcedure(tenantId: string, name: string, priceCents: number) {
  const id = crypto.randomUUID();
  await db().insert(procedures).values({ id, tenantId, name, durationMinutes: 30, priceCents, sessionSchema: { type: 'object', properties: {} } });
  return id;
}

const newPatient = async (own: IntegrationClinic, fullName: string) => (await ok(own.headers(), 'POST', '/api/patients', { fullName })).id as string;

const report = (headers: Headers_, month: string) => ok(headers, 'GET', `/api/finance/management-report?month=${month}`);
const sum = (rows: any[], key = 'valueCents') => rows.reduce((total, row) => total + (row[key] ?? 0), 0);

integration('relatório gerencial com PostgreSQL', () => {
  beforeAll(async () => {
    assertSafeIntegrationDatabase();
    await migrateDatabase();
  });

  afterAll(async () => {
    for (const table of [appointments, attendances, payments, followupInstallments, followupItems, followupSnapshots, followups, comboItems, combos, procedures, patients]) {
      await db().delete(table).where(inArray(table.tenantId, tenantIds));
    }
    await cleanupIntegrationClinics(tenantIds);
    await closeDatabase();
  });

  it('produção por profissional e por serviço fecham com as sessões do repasse, e o mês é o da clínica', async () => {
    const own = await clinic('main');
    const admin = own.headers();
    const adminId = (await ok(admin, 'GET', '/api/auth/me')).user.id as string;
    const other = await addIntegrationMember(app, own.tenantId, 'professional', 'Bruna Profissional');
    const laser = await newProcedure(own.tenantId, 'Laser', 30_000);
    const peeling = await newProcedure(own.tenantId, 'Peeling', 10_000);

    // Pacote com desconto: três sessões por R$ 1.000,01, para sobrar centavo no rateio.
    const comboId = crypto.randomUUID();
    await db().insert(combos).values({ id: comboId, tenantId: own.tenantId, name: 'Pacote', priceCents: 100_001 });
    await db().insert(comboItems).values([
      { tenantId: own.tenantId, comboId, procedureId: laser, sessions: 2 },
      { tenantId: own.tenantId, comboId, procedureId: peeling, sessions: 1 },
    ]);
    const ana = await newPatient(own, 'Ana Nova');
    const combo = await ok(admin, 'POST', '/api/followups', { patientId: ana, offerType: 'combo', offerId: comboId });
    const item = (procedureId: string) => combo.items.find((row: any) => row.procedureId === procedureId).id as string;
    const perform = (followupItemId: string, performedAt: string, professionalUserId: string) =>
      ok(admin, 'POST', '/api/attendances', { patientId: ana, followupItemId, performedAt, professionalUserId });
    await perform(item(laser), '2025-03-05T10:00:00-03:00', adminId);
    await perform(item(laser), '2025-03-12T10:00:00-03:00', other.userId);
    const unassigned = await perform(item(peeling), '2025-03-13T10:00:00-03:00', adminId);
    await db().update(attendances).set({ performedByUserId: null }).where(eq(attendances.id, unassigned.id));

    // Veio em fevereiro: não é nova em março, e a sessão de fevereiro paga em março não é produção de março.
    const bia = await newPatient(own, 'Bia Antiga');
    const earlier = await ok(admin, 'POST', '/api/attendances', { patientId: bia, procedureId: laser, performedAt: '2025-02-10T10:00:00-03:00' });
    await ok(admin, 'POST', '/api/attendances', { patientId: bia, procedureId: peeling, performedAt: '2025-03-20T10:00:00-03:00' });
    // Último dia do mês, 23h30 no fuso da clínica: já é abril em UTC.
    const caio = await newPatient(own, 'Caio Noturno');
    await ok(admin, 'POST', '/api/attendances', { patientId: caio, procedureId: peeling, performedAt: '2025-03-31T23:30:00-03:00', professionalUserId: other.userId });
    // Sem valor registrado (sem acompanhamento) e cancelado, gravados direto.
    for (const [status, performedAt] of [['performed', '2025-03-07T10:00:00-03:00'], ['cancelled', '2025-03-08T10:00:00-03:00']] as const) {
      await db().insert(attendances).values({
        tenantId: own.tenantId, patientId: bia, procedureId: laser, procedureName: 'Laser', performedByUserId: adminId, performedAt: new Date(performedAt),
        schemaSnapshot: {}, status, ...(status === 'cancelled' ? { cancellationReason: 'engano' } : {}),
      });
    }

    const booking = async (status: string, startsAt: string, extra: Partial<typeof appointments.$inferInsert> = {}) => {
      const start = new Date(startsAt);
      await db().insert(appointments).values({ tenantId: own.tenantId, patientId: ana, status, startsAt: start, endsAt: new Date(start.getTime() + 60_000), ...(status === 'no_show' ? { noShowReason: 'não veio' } : {}), ...extra });
    };
    await booking('no_show', '2025-03-31T23:30:00-03:00');
    await booking('no_show', '2025-04-01T00:00:00-03:00');
    await booking('cancelled', '2025-03-01T00:00:00-03:00');
    await booking('cancelled', '2025-03-02T10:00:00-03:00', { deletedAt: new Date() });
    await booking('planned', '2025-03-03T10:00:00-03:00');

    const pay = (followupId: string, amountCents: number, receivedAt: string) =>
      ok(admin, 'POST', '/api/payments', { followupId, amountCents, method: 'pix', receivedAt, idempotencyKey: crypto.randomUUID() });
    await pay(combo.id, 40_000, '2025-03-31T23:30:00-03:00');
    await pay(combo.id, 7, '2025-04-01T00:00:00-03:00');
    await pay(earlier.followupId, 30_000, '2025-03-15T12:00:00-03:00');
    const removed = await pay(combo.id, 500, '2025-03-15T12:00:00-03:00');
    await ok(admin, 'DELETE', `/api/payments/${removed.id}`, { reason: 'lançado errado' });
    // Uma parcela já vencida, para o "em atraso".
    await ok(admin, 'PUT', `/api/followups/${combo.id}/installments`, {
      expectedPriceCents: 100_001, installments: [{ dueOn: '2025-04-10', amountCents: 50_000 }, { dueOn: '2099-01-10', amountCents: 50_001 }],
    });
    await ok(admin, 'PUT', `/api/finance/commission-rates/${adminId}/2025-01-01`, { basisPoints: 5_000 });

    const march = await call(admin, 'GET', '/api/finance/management-report?month=2025-03');
    expect([march.status, march.cache]).toEqual([200, 'no-store']);
    const { production } = march.body;
    expect({ ...march.body, production: undefined, position: undefined }).toEqual({
      month: '2025-03', attendances: 6, noShows: 1, cancellations: 1, newPatients: 2, receivedCents: 70_000, production: undefined, position: undefined,
    });
    // Aceite 1: os dois quadros têm o mesmo total, o das sessões que o repasse usa.
    expect(sum(production.byProfessional) + production.withoutProfessional.valueCents).toBe(production.totalCents);
    expect(sum(production.byService)).toBe(production.totalCents);
    expect(sum(production.byProfessional, 'attendances') + production.withoutProfessional.attendances + production.withoutValue.attendances).toBe(march.body.attendances);
    expect(sum(production.byService, 'attendances') + production.withoutValue.attendances).toBe(march.body.attendances);
    expect(production.withoutValue).toEqual({ attendances: 1 });
    expect(production.byService.map((row: any) => [row.name, row.procedureId])).toEqual([['Laser', laser], ['Peeling', peeling]]);
    const monthLines = async (userId: string) => (await ok(admin, 'GET', `/api/finance/commissions/${userId}?month=2025-03`)).lines
      .filter((line: any) => civilDateOf(new Date(line.performedAt)).startsWith('2025-03'));
    for (const userId of [adminId, other.userId]) {
      const lines = await monthLines(userId);
      const row = production.byProfessional.find((entry: any) => entry.userId === userId);
      expect([row.valueCents, row.attendances]).toEqual([sum(lines), lines.filter((line: any) => line.valueCents !== null).length]);
    }
    expect(production.byProfessional.map((row: any) => row.name)).toEqual(['Bruna Profissional', 'Integration Administrator']);
    const summary = await ok(admin, 'GET', '/api/finance/commissions?month=2025-03');
    expect(production.withoutProfessional).toEqual({ attendances: 1, valueCents: summary.withoutProfessional.valueCents });
    // O pacote inteiro é o preço com desconto; mais o avulso de Bia e o de Caio.
    expect(production.totalCents).toBe(100_001 + 10_000 + 10_000);

    // Aceite 2: abril fica só com o que é de abril.
    const april = await report(admin, '2025-04');
    expect([april.attendances, april.noShows, april.cancellations, april.newPatients, april.receivedCents]).toEqual([0, 1, 0, 0, 7]);

    // A receber e em atraso são a posição de hoje, qualquer que seja o mês.
    const finance = await ok(admin, 'GET', '/api/finance/report?month=2025-03');
    expect(march.body.position).toEqual({ date: civilDateOf(new Date()), receivableCents: finance.receivableCents, overdueCents: 50_000 - 40_007 });
    expect(april.position).toEqual(march.body.position);
    expect(march.body.receivedCents).toBe(finance.receivedCents);

    // Arquivada: a produção e o recebido ficam; o saldo sai do a receber e do atraso.
    // Direto no banco: o agendamento em aberto impediria a rota de arquivar.
    await db().update(patients).set({ deletedAt: new Date() }).where(eq(patients.id, ana));
    const archived = await report(admin, '2025-03');
    expect([archived.production, archived.receivedCents, archived.newPatients, archived.noShows]).toEqual([production, 70_000, 2, 1]);
    expect([archived.position.receivableCents, archived.position.overdueCents]).toEqual([march.body.position.receivableCents - (100_001 - 40_007), 0]);
  });

  it('é só de `finance` com o plano Pró, e recusa o mês inválido', async () => {
    const own = await clinic('guard');
    const standard = await clinic('standard', 'standard');
    const path = '/api/finance/management-report?month=2025-03';
    for (const role of ['reception', 'professional'] as const) {
      const member = await addIntegrationMember(app, own.tenantId, role);
      expect(await call(member.headers, 'GET', path)).toMatchObject({ status: 403, body: { code: 'CLINIC_PERMISSION_REQUIRED' } });
    }
    expect(await call(standard.headers(), 'GET', path)).toMatchObject({ status: 403, body: { code: 'SAAS_CAPABILITY_REQUIRED' } });
    for (const month of ['', '2025-13', '25-03']) {
      expect(await call(own.headers(), 'GET', `/api/finance/management-report?month=${month}`)).toMatchObject({ status: 400, body: { code: 'MONTH_INVALID' } });
    }
    const empty = await report(own.headers(), '2025-03');
    expect(empty).toMatchObject({
      attendances: 0, noShows: 0, cancellations: 0, newPatients: 0, receivedCents: 0,
      production: { totalCents: 0, byProfessional: [], withoutProfessional: { attendances: 0, valueCents: 0 }, byService: [], withoutValue: { attendances: 0 } },
      position: { receivableCents: 0, overdueCents: 0 },
    });
  });
});
