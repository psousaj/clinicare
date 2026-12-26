import { afterAll, beforeAll, expect, it } from 'bun:test';
import { and, asc, eq, inArray } from 'drizzle-orm';
import {
  appointmentConfirmations, appointmentItems, appointments, attendances, clinicAuditLog, clinicEntitlements, closeDatabase,
  crmOpportunities, crmOpportunityEvents, followupItems, followups, getDatabase, migrateDatabase, patients, payments, platformAdmins,
  procedureVersions, procedures, recoveryActions,
} from '@clinicare/db';
import { app } from './app';
import type { ClinicSession } from './auth-routes';
import { civilDateOf } from './civil-date';
import {
  addIntegrationMember, assertSafeIntegrationDatabase, cleanupIntegrationClinics, grantIntegrationPlan, integration,
  provisionIntegrationClinic, type IntegrationClinic,
} from './integration-support';
import { getRecovery, getRecoveryCounts, recordRecoveryAction, undoRecoveryAction } from './recovery';
import { membersWithHistory } from './team-history';

type Headers_ = Record<string, string>;
type Member = Awaited<ReturnType<typeof addIntegrationMember>>;

const tenantIds: string[] = [];
const BASE = '/api/crm/recovery';
const ACTIONS = `${BASE}/actions`;
const DAY = 86_400_000;
const TODAY = civilDateOf(new Date());

/** Meio-dia da clínica, tantos dias antes ou depois de hoje: o dia civil não depende da hora em que o teste roda. */
const noon = (days: number) => new Date(Date.parse(`${TODAY}T15:00:00Z`) + days * DAY);
const later = (days: number) => new Date(Date.now() + days * DAY);

/** Toda resposta passa por aqui: nenhuma pode levar coluna cifrada nem texto livre de atendimento ou agenda. */
async function call(headers: Headers_, method: string, path: string, body?: unknown) {
  const response = await app.request(path, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await response.text();
  expect(text).not.toMatch(/Ciphertext|Nonce|KeyVersion|SearchHash|passwordHash|SEGREDO/i);
  return { status: response.status, body: text.startsWith('{') || text.startsWith('[') ? JSON.parse(text) : null, cache: response.headers.get('cache-control') };
}

async function clinic(label: string, plan: 'standard' | 'pro' = 'pro') {
  const created = await provisionIntegrationClinic(app, `radar-${label}`);
  tenantIds.push(created.tenantId);
  await grantIntegrationPlan(created.tenantId, plan);
  return created;
}

const actorOf = async (own: IntegrationClinic) => {
  const me = await call(own.headers(), 'GET', '/api/auth/get-session');
  return { tenantId: own.tenantId, userId: me.body.user.id } as ClinicSession;
};

async function newPatient(own: IntegrationClinic, fullName: string, phone?: string) {
  const response = await call(own.headers(), 'POST', '/api/patients', { fullName, ...(phone ? { phone } : {}) });
  expect({ fullName, status: response.status }).toEqual({ fullName, status: 201 });
  return response.body.id as string;
}

const deactivate = (patientId: string) => getDatabase().update(patients).set({ deletedAt: new Date() }).where(eq(patients.id, patientId));

async function newProcedure(tenantId: string, name: string, data: Partial<typeof procedures.$inferInsert> = {}) {
  const id = crypto.randomUUID();
  await getDatabase().insert(procedures).values({ id, tenantId, name, durationMinutes: 30, priceCents: 15_000, sessionSchema: { type: 'object', properties: {} }, ...data });
  return id;
}

async function newFollowup(tenantId: string, patientId: string, priceCents: number, data: Partial<typeof followups.$inferInsert> = {}) {
  const id = crypto.randomUUID();
  await getDatabase().insert(followups).values({ id, tenantId, patientId, offerType: 'procedure', offerId: crypto.randomUUID(), offerNameSnapshot: 'Pacote de limpeza', priceCents, ...data });
  return id;
}

async function attend(tenantId: string, patientId: string, procedureId: string, performedAt: Date, data: Partial<typeof attendances.$inferInsert> = {}) {
  const id = crypto.randomUUID();
  await getDatabase().insert(attendances).values({ id, tenantId, patientId, procedureId, procedureName: 'Limpeza', performedAt, schemaSnapshot: {}, ...data });
  return id;
}

async function pay(tenantId: string, followupId: string, amountCents: number, data: Partial<typeof payments.$inferInsert> = {}) {
  await getDatabase().insert(payments).values({ tenantId, followupId, amountCents, method: 'pix', ...data });
}

async function schedule(
  tenantId: string, patientId: string, startsAt: Date,
  data: Partial<typeof appointments.$inferInsert> = {}, items: Array<{ procedureId: string; followupId?: string; followupItemId?: string }> = [],
) {
  const id = crypto.randomUUID();
  await getDatabase().insert(appointments).values({ id, tenantId, patientId, startsAt, endsAt: new Date(startsAt.getTime() + 1_800_000), ...data });
  if (items.length) {
    await getDatabase().insert(appointmentItems).values(items.map((item) => ({ tenantId, appointmentId: id, procedureName: 'Limpeza de pele', minutesEach: 30, ...item })));
  }
  return id;
}

/** Orçamento parado desde `movedAt`. */
async function newQuote(own: IntegrationClinic, data: Record<string, unknown>, movedAt = noon(-10), stage = 'quote') {
  const response = await call(own.headers(), 'POST', '/api/crm/opportunities', { ...data, stage: 'new' });
  expect(response.status).toBe(201);
  await getDatabase().update(crmOpportunities).set({ stage, lastMovedAt: movedAt }).where(eq(crmOpportunities.id, response.body.id));
  return response.body.id as string;
}

const radar = async (headers: Headers_, query = '') => {
  const response = await call(headers, 'GET', `${BASE}${query}`);
  expect(response.status).toBe(200);
  return response.body;
};
const listOf = (body: any, type: string) => body.lists.find((list: any) => list.type === type);
const keysOf = (body: any, type: string) => listOf(body, type).items.map((item: any) => item.key);
const keysAt = async (tenantId: string, type: string, now: Date) => keysOf(await getRecovery(tenantId, undefined, now), type);
const act = (headers: Headers_, key: string, action: string, valueCents?: number) =>
  call(headers, 'POST', ACTIONS, { key, action, ...(valueCents === undefined ? {} : { valueCents }) });
const undo = (headers: Headers_, id: string) => call(headers, 'DELETE', `${ACTIONS}/${id}`);
/** Marca pelos chamados recentes, para a ocorrência do contato. */
const close = (headers: Headers_, key: string, contactId: string, action: string, valueCents?: number) =>
  call(headers, 'POST', ACTIONS, { key, action, contactId, ...(valueCents === undefined ? {} : { valueCents }) });
const recentKeys = (body: any) => body.recentContacts.items.map((item: any) => item.key);
const moveAppointment = (id: string, startsAt: Date) => getDatabase().update(appointments)
  .set({ startsAt, endsAt: new Date(startsAt.getTime() + 1_800_000), status: 'rescheduled' }).where(eq(appointments.id, id));
const actionsOf = (tenantId: string) => getDatabase().select().from(recoveryActions)
  .where(eq(recoveryActions.tenantId, tenantId)).orderBy(asc(recoveryActions.createdAt));

/** Uma clínica com um item em cada lista. */
async function seeded(label: string) {
  const own = await clinic(label);
  const { tenantId } = own;
  const procedureId = await newProcedure(tenantId, 'Limpeza de pele', { returnIntervalDays: 30 });
  const patient = async (name: string) => newPatient(own, name);
  const [risky, returning, debtor] = [await patient('Rui Risco'), await patient('Rosa Retorno'), await patient('Davi Devedor')];
  const followupId = await newFollowup(tenantId, debtor, 40_000);
  await attend(tenantId, debtor, await newProcedure(tenantId, 'Drenagem'), noon(-2), { followupId });
  await attend(tenantId, returning, procedureId, noon(-45));
  const appointmentId = await schedule(tenantId, risky, noon(1), {}, [{ procedureId }]);
  const opportunityId = await newQuote(own, { name: 'Olga Orçamento', valueCents: 80_000, phone: '85977770000' });
  const keys = {
    no_show_risk: `no_show_risk:${appointmentId}`, stale_quote: `stale_quote:${opportunityId}`,
    overdue_return: `overdue_return:${returning}:${procedureId}`, open_balance: `open_balance:${followupId}`,
  };
  return { own, keys, procedureId, followupId, appointmentId, opportunityId, risky, returning, debtor };
}

integration('Radar de recuperação com PostgreSQL', () => {
  let adminId: string;

  beforeAll(async () => {
    assertSafeIntegrationDatabase();
    await migrateDatabase();
    const email = `radar-operator-${crypto.randomUUID()}@example.test`;
    adminId = (await getDatabase().insert(platformAdmins).values({ name: 'Radar operator', email, passwordHash: 'not-a-login' }).returning({ id: platformAdmins.id }))[0]!.id;
  });

  afterAll(async () => {
    for (const table of [recoveryActions, crmOpportunityEvents, crmOpportunities, appointmentConfirmations, appointmentItems, attendances, appointments, payments, followupItems, followups, procedureVersions, procedures, patients]) {
      await getDatabase().delete(table).where(inArray(table.tenantId, tenantIds));
    }
    await cleanupIntegrationClinics(tenantIds);
    await getDatabase().delete(platformAdmins).where(eq(platformAdmins.id, adminId));
    await closeDatabase();
  });

  it('é do administrador e da recepção, no plano Pró', async () => {
    const { own, keys } = await seeded('roles');
    const standard = await clinic('standard', 'standard');
    const reception: Member = await addIntegrationMember(app, own.tenantId, 'reception', 'Rita Recepção');
    const professional = await addIntegrationMember(app, own.tenantId, 'professional', 'Paula Profissional');
    const routes: Array<[string, string, unknown?]> = [
      ['GET', BASE], ['POST', ACTIONS, { key: keys.open_balance, action: 'contacted' }], ['DELETE', `${ACTIONS}/${crypto.randomUUID()}`],
    ];
    for (const [method, path, body] of routes) {
      expect({ path, ...await call(professional.headers, method, path, body) }).toMatchObject({ path, status: 403, body: { code: 'CLINIC_PERMISSION_REQUIRED' } });
      expect({ path, ...await call(standard.headers(), method, path, body) }).toMatchObject({ path, status: 403, body: { code: 'SAAS_CAPABILITY_REQUIRED' } });
      expect((await call({ 'content-type': 'application/json' }, method, path, body)).status).toBe(401);
    }
    expect(await actionsOf(own.tenantId)).toEqual([]);

    const listed = await call(reception.headers, 'GET', BASE);
    expect(listed).toMatchObject({ status: 200, cache: 'no-store' });
    expect(listed.body.lists.map((list: any) => [list.type, list.total])).toEqual([['no_show_risk', 1], ['stale_quote', 1], ['overdue_return', 1], ['open_balance', 1], ['overdue_installment', 0]]);
    // O radar só mostra de clínico o que a recepção já vê na agenda: o nome do procedimento.
    const agenda = await call(reception.headers, 'GET', `/api/appointments?from=${noon(0).toISOString()}&to=${noon(2).toISOString()}`);
    expect(JSON.stringify(agenda.body)).toContain('Limpeza de pele');
    const acted = await act(reception.headers, keys.open_balance, 'contacted');
    expect(acted).toMatchObject({ status: 201, cache: 'no-store' });
    expect((await undo(reception.headers, acted.body.id)).status).toBe(200);

    expect(await getRecoveryCounts(own.tenantId)).toEqual({ no_show_risk: 1, stale_quote: 1, overdue_return: 1, open_balance: 1, overdue_installment: 0 });
    expect(await getRecoveryCounts(standard.tenantId)).toBeNull();
    const members = await membersWithHistory(getDatabase(), own.tenantId, [reception.userId, professional.userId]);
    expect([...members]).toEqual([reception.userId]);
  });

  it('lista o risco de falta do dia a confirmar, com quem já faltou primeiro', async () => {
    const own = await clinic('no-show');
    const { tenantId } = own;
    const procedureId = await newProcedure(tenantId, 'Limpeza de pele');
    const person = async (name: string, phone?: string) => newPatient(own, name, phone);

    const loose = await person('Lia Avulsa', '(85) 98888-0001');
    const looseId = await schedule(tenantId, loose, noon(1), {}, [{ procedureId }]);
    const missed = await person('Fábio Faltoso');
    for (const days of [-20, -10]) await schedule(tenantId, missed, noon(days), { status: 'no_show', noShowReason: 'SEGREDO da falta' });
    await schedule(tenantId, missed, noon(-5), { status: 'no_show', noShowReason: 'SEGREDO', deletedAt: new Date() });
    const followupId = await newFollowup(tenantId, missed, 25_000);
    const followupItemId = crypto.randomUUID();
    await getDatabase().insert(followupItems).values({ id: followupItemId, tenantId, followupId, procedureId, procedureName: 'Limpeza de pele', sessionsTotal: 5, durationMinutes: 30, priceCents: 5_000, sessionSchema: {} });
    const missedId = await schedule(tenantId, missed, new Date(noon(1).getTime() + 3_600_000), { status: 'rescheduled' }, [{ procedureId, followupId, followupItemId }]);
    // Confirmação de um horário antigo não vale para o atual.
    const moved = await person('Marta Remarcada');
    const movedId = await schedule(tenantId, moved, new Date(noon(1).getTime() + 7_200_000));
    await getDatabase().insert(appointmentConfirmations).values({ tenantId, appointmentId: movedId, tokenHash: crypto.randomUUID(), expiresAt: noon(5), confirmedAt: new Date() });

    const confirmed = await person('Carla Confirmou');
    const confirmedId = await schedule(tenantId, confirmed, noon(1));
    await getDatabase().insert(appointmentConfirmations).values({ tenantId, appointmentId: confirmedId, tokenHash: crypto.randomUUID(), expiresAt: noon(1), confirmedAt: new Date() });
    await schedule(tenantId, await person('Sônia Status'), noon(1), { status: 'confirmed' });
    await schedule(tenantId, await person('Caio Cancelado'), noon(1), { status: 'cancelled' });
    await schedule(tenantId, await person('Elis Excluído'), noon(1), { deletedAt: new Date() });
    await schedule(tenantId, await person('Depois De Amanhã'), noon(2));
    const gone = await person('Gil Desativado');
    await schedule(tenantId, gone, noon(1));
    await deactivate(gone);

    const body = await radar(own.headers());
    const list = listOf(body, 'no_show_risk');
    expect(list).toMatchObject({ available: true, confirmationLinkAvailable: true, confirmationDay: { date: civilDateOf(noon(1)), isTomorrow: true }, total: 3 });
    expect(list.items.map((item: any) => item.appointmentId)).toEqual([missedId, looseId, movedId]);
    expect(list.items[0]).toMatchObject({
      type: 'no_show_risk', key: `no_show_risk:${missedId}`, previousNoShows: 2, valueCents: 25_000, procedureNames: ['Limpeza de pele'],
      person: { name: 'Fábio Faltoso', patientId: missed, opportunityId: null }, phone: null, referenceDate: civilDateOf(noon(1)),
      message: { templateKind: 'confirmation', date: civilDateOf(noon(1)), time: '13:00' }, lastAction: null,
    });
    // Sem preço no horário nem acompanhamento, o valor em jogo não é inventado.
    expect(list.items[1]).toMatchObject({ previousNoShows: 0, valueCents: null, phone: '85988880001', message: { time: '12:00' } });
    expect(body.clinicName).toContain('radar-no-show');

    const limited = listOf(await radar(own.headers(), '?limit=1'), 'no_show_risk');
    expect([limited.total, limited.items.length]).toEqual([3, 1]);
    for (const limit of ['0', '101', 'muitos', '-1']) {
      expect(await call(own.headers(), 'GET', `${BASE}?limit=${limit}`)).toMatchObject({ status: 400, body: { code: 'RECOVERY_LIMIT_INVALID' } });
    }
  });

  it('lista o orçamento parado há 3 dias ou mais, e o radar segue sem o funil no plano', async () => {
    const own = await clinic('quotes');
    const patientId = await newPatient(own, 'Paciente Do Orçamento', '85966660000');
    const gone = await newPatient(own, 'Paciente Que Saiu');
    const oldest = await newQuote(own, { name: 'Sem Valor', patientId }, noon(-12));
    const edge = await newQuote(own, { name: 'Na Borda', valueCents: 50_000, phone: '85955550000' }, noon(-3));
    await newQuote(own, { name: 'Muito Recente' }, noon(-2));
    await newQuote(own, { name: 'Outra Etapa' }, noon(-10), 'contacted');
    await newQuote(own, { name: 'Já Ganha' }, noon(-10), 'won');
    const removed = await newQuote(own, { name: 'Excluída' });
    await getDatabase().update(crmOpportunities).set({ deletedAt: new Date() }).where(eq(crmOpportunities.id, removed));
    await newQuote(own, { name: 'Do Desativado', patientId: gone });
    await deactivate(gone);

    const list = listOf(await radar(own.headers()), 'stale_quote');
    expect(list).toMatchObject({ available: true, total: 2 });
    expect(list.items).toEqual([
      expect.objectContaining({
        key: `stale_quote:${oldest}`, opportunityId: oldest, valueCents: null, phone: '85966660000', referenceDate: civilDateOf(noon(-12)),
        person: { name: 'Sem Valor', patientId, opportunityId: oldest }, message: { templateKind: 'recovery', amountCents: null }, procedureName: null,
      }),
      expect.objectContaining({ key: `stale_quote:${edge}`, valueCents: 50_000, phone: '85955550000', message: { templateKind: 'recovery', amountCents: 50_000 } }),
    ]);

    await getDatabase().insert(clinicEntitlements).values({ tenantId: own.tenantId, featureId: 'crm.pipeline', mode: 'revoke', reason: 'Teste', createdByAdminId: adminId });
    const without = await radar(own.headers());
    expect(listOf(without, 'stale_quote')).toEqual({ type: 'stale_quote', available: false, total: 0, items: [] });
    expect(listOf(without, 'open_balance').available).toBe(true);
    expect((await getRecoveryCounts(own.tenantId))!.stale_quote).toBeNull();
    expect(await act(own.headers(), `stale_quote:${edge}`, 'contacted')).toMatchObject({ status: 403, body: { code: 'SAAS_CAPABILITY_REQUIRED' } });

    await getDatabase().insert(clinicEntitlements).values({ tenantId: own.tenantId, featureId: 'appointments.patient_confirmation', mode: 'revoke', reason: 'Teste', createdByAdminId: adminId });
    expect(listOf(await radar(own.headers()), 'no_show_risk')).toMatchObject({ available: true, confirmationLinkAvailable: false });
  });

  it('lista o retorno vencido pelo último atendimento, sem agendamento em aberto', async () => {
    const own = await clinic('returns');
    const { tenantId } = own;
    const monthly = await newProcedure(tenantId, 'Limpeza de pele', { returnIntervalDays: 30 });
    const free = await newProcedure(tenantId, 'Sem intervalo');
    const retired = await newProcedure(tenantId, 'Retirado', { returnIntervalDays: 30, active: false });
    const visited = async (name: string, days: number, procedureId = monthly) => {
      const patientId = await newPatient(own, name);
      await attend(tenantId, patientId, procedureId, noon(days));
      return patientId;
    };
    const due = await visited('Vera Vencida', -31);
    // Só o último atendimento conta; um cancelado depois dele não.
    const twice = await visited('Tais Duas Vezes', -90);
    await attend(tenantId, twice, monthly, noon(-40));
    await attend(tenantId, twice, monthly, noon(-1), { status: 'cancelled', cancellationReason: 'SEGREDO' });
    const rebooked = await visited('Caio Cancelou', -60);
    await schedule(tenantId, rebooked, noon(3), { status: 'cancelled' });
    await schedule(tenantId, rebooked, noon(-3), { status: 'planned' });

    await visited('No Prazo', -30);
    const again = await visited('Voltou Depois', -90);
    await attend(tenantId, again, monthly, noon(-5));
    await schedule(tenantId, await visited('Já Agendou', -60), noon(20));
    await schedule(tenantId, await visited('Agendado Hoje', -60), noon(0), { status: 'rescheduled' });
    await schedule(tenantId, await visited('Já Confirmou', -60), noon(2), { status: 'confirmed' });
    await visited('Sem Intervalo', -400, free);
    await visited('Procedimento Retirado', -400, retired);
    await deactivate(await visited('Saiu Da Clínica', -60));

    const list = listOf(await radar(own.headers()), 'overdue_return');
    expect(list.items.map((item: any) => item.person.name)).toEqual(['Caio Cancelou', 'Tais Duas Vezes', 'Vera Vencida']);
    expect(list.total).toBe(3);
    expect(list.items[2]).toMatchObject({
      key: `overdue_return:${due}:${monthly}`, procedureId: monthly, procedureName: 'Limpeza de pele', intervalDays: 30, valueCents: 15_000,
      referenceDate: civilDateOf(noon(-31)), dueOn: civilDateOf(noon(-1)), message: { templateKind: 'return' },
    });
    expect(list.items[1].referenceDate).toBe(civilDateOf(noon(-40)));
  });

  it('lista o saldo em aberto de quem já teve sessão, pela conta do financeiro', async () => {
    const own = await clinic('balances');
    const { tenantId } = own;
    const procedureId = await newProcedure(tenantId, 'Drenagem');
    const owing = async (name: string, priceCents: number, data: Partial<typeof followups.$inferInsert> = {}, session: 'performed' | 'cancelled' | null = 'performed') => {
      const patientId = await newPatient(own, name);
      const followupId = await newFollowup(tenantId, patientId, priceCents, data);
      if (session) await attend(tenantId, patientId, procedureId, noon(-4), { followupId, status: session, ...(session === 'cancelled' ? { cancellationReason: 'Lançada por engano' } : {}) });
      return followupId;
    };
    const partial = await owing('Parte Paga', 40_000);
    await pay(tenantId, partial, 10_000);
    await pay(tenantId, partial, 5_000, { deletedAt: new Date(), deletionReason: 'Lançado em dobro' });
    const untouched = await owing('Nada Pago', 12_000);
    await pay(tenantId, await owing('Quitado', 20_000), 20_000);
    await pay(tenantId, await owing('Pago A Mais', 1_000), 2_000);
    await owing('Sem Sessão', 30_000, {}, null);
    await owing('Sessão Cancelada', 30_000, {}, 'cancelled');
    await owing('Cancelado', 30_000, { status: 'cancelled', cancelledAt: new Date(), cancellationReason: 'Desistência' });

    const list = listOf(await radar(own.headers()), 'open_balance');
    expect(list.items.map((item: any) => [item.followupId, item.valueCents])).toEqual([[partial, 30_000], [untouched, 12_000]]);
    expect(list.items[0]).toMatchObject({
      key: `open_balance:${partial}`, offerName: 'Pacote de limpeza', referenceDate: civilDateOf(noon(-4)),
      message: { templateKind: 'charge', amountCents: 30_000 },
    });
  });

  it('registra contato e dispensa sem duplicar, e a dispensa vale 30 dias', async () => {
    const { own, keys } = await seeded('dismiss');
    const headers = own.headers();
    for (const [body, code] of [
      [{ key: 'open_balance:123', action: 'contacted' }, 'RECOVERY_KEY_INVALID'], [{ key: `other:${crypto.randomUUID()}`, action: 'contacted' }, 'RECOVERY_KEY_INVALID'],
      [{ key: `overdue_return:${crypto.randomUUID()}`, action: 'contacted' }, 'RECOVERY_KEY_INVALID'], [{ action: 'contacted' }, 'RECOVERY_KEY_INVALID'],
      [{ key: keys.open_balance, action: 'sold' }, 'RECOVERY_ACTION_INVALID'], [{ key: keys.open_balance, action: 'recovered' }, 'RECOVERY_VALUE_INVALID'],
      [{ key: keys.open_balance, action: 'recovered', valueCents: 0 }, 'RECOVERY_VALUE_INVALID'],
      [{ key: keys.open_balance, action: 'recovered', valueCents: 1.5 }, 'RECOVERY_VALUE_INVALID'],
      [{ key: keys.open_balance, action: 'contacted', valueCents: 100 }, 'RECOVERY_VALUE_INVALID'],
    ] as const) {
      expect({ sent: body, ...await call(headers, 'POST', ACTIONS, body) }).toMatchObject({ sent: body, status: 400, body: { code } });
    }
    expect(await actionsOf(own.tenantId)).toEqual([]);

    const contacted = await act(headers, keys.open_balance, 'contacted');
    expect(contacted).toMatchObject({ status: 201, body: { key: keys.open_balance, type: 'open_balance', action: 'contacted', valueCents: null } });
    expect(await act(headers, keys.open_balance, 'contacted')).toMatchObject({ status: 200, body: { id: contacted.body.id } });
    expect(listOf(await radar(headers), 'open_balance').items[0].lastAction).toMatchObject({
      id: contacted.body.id, action: 'contacted', valueCents: null, actor: { name: 'Integration Administrator' },
    });

    for (const key of Object.values(keys)) {
      const dismissed = await act(headers, key, 'dismissed');
      expect({ key, status: dismissed.status }).toEqual({ key, status: 201 });
      expect(await act(headers, key, 'dismissed')).toMatchObject({ status: 200, body: { id: dismissed.body.id } });
    }
    expect((await radar(headers)).lists.map((list: any) => list.total)).toEqual([0, 0, 0, 0, 0]);
    expect(await actionsOf(own.tenantId)).toHaveLength(5);

    // O risco de falta é do dia; as outras três situações continuam e voltam depois de 30 dias.
    for (const type of ['stale_quote', 'overdue_return', 'open_balance'] as const) {
      expect(await keysAt(own.tenantId, type, later(29))).toEqual([]);
      expect(await keysAt(own.tenantId, type, later(30))).toEqual([keys[type]]);
    }
  });

  it('o recuperado sai da lista, soma uma vez só e volta apenas numa ocorrência nova', async () => {
    const { own, keys, procedureId, followupId, returning, debtor, opportunityId, appointmentId } = await seeded('recovered');
    const headers = own.headers();
    const month = TODAY.slice(0, 7);

    const clicks = await Promise.all(Array.from({ length: 5 }, () => act(headers, keys.open_balance, 'recovered', 25_000)));
    expect(clicks.map((click) => click.status).sort()).toEqual([200, 200, 200, 200, 201]);
    expect(new Set(clicks.map((click) => click.body.id)).size).toBe(1);
    expect(await act(headers, keys.open_balance, 'recovered', 100)).toMatchObject({ status: 409, body: { code: 'RECOVERY_ALREADY_RECOVERED' } });
    let body = await radar(headers);
    expect(keysOf(body, 'open_balance')).toEqual([]);
    expect(body.recovered).toEqual({ month, count: 1, valueCents: 25_000 });
    // Continua fora meses depois, porque a situação é a mesma.
    expect(await keysAt(own.tenantId, 'open_balance', later(90))).toEqual([]);

    for (const [key, value] of [[keys.no_show_risk, 1_000], [keys.stale_quote, 2_000], [keys.overdue_return, 3_000]] as const) {
      expect((await act(headers, key, 'recovered', value)).status).toBe(201);
    }
    body = await radar(headers);
    expect(body.lists.map((list: any) => list.total)).toEqual([0, 0, 0, 0, 0]);
    expect(body.recovered).toEqual({ month, count: 4, valueCents: 31_000 });

    // Ocorrências novas: outra sessão, outro atendimento, outra movimentação e outro horário.
    await attend(own.tenantId, debtor, procedureId, noon(-1), { followupId });
    await attend(own.tenantId, returning, procedureId, noon(-35));
    await getDatabase().update(crmOpportunities).set({ lastMovedAt: noon(-4) }).where(eq(crmOpportunities.id, opportunityId));
    await getDatabase().update(appointments).set({ startsAt: new Date(noon(1).getTime() + 3_600_000), endsAt: new Date(noon(1).getTime() + 5_400_000) }).where(eq(appointments.id, appointmentId));
    body = await radar(headers);
    for (const [type, key] of Object.entries(keys)) expect({ type, keys: keysOf(body, type) }).toEqual({ type, keys: [key] });
    expect((await act(headers, keys.overdue_return, 'recovered', 4_000)).status).toBe(201);
    expect((await radar(headers)).recovered).toEqual({ month, count: 5, valueCents: 35_000 });
  });

  it('marcar depois de o paciente já ter voltado não esconde o retorno seguinte', async () => {
    const { own, keys, returning, procedureId } = await seeded('came-back');
    await attend(own.tenantId, returning, procedureId, noon(0));
    expect((await act(own.headers(), keys.overdue_return, 'recovered', 15_000)).status).toBe(201);
    expect(await keysAt(own.tenantId, 'overdue_return', later(40))).toEqual([keys.overdue_return]);
  });

  it('guarda nos chamados recentes quem saiu das listas depois do contato, sem repetir quem continua nelas', async () => {
    const world = await seeded('recent');
    const { own, keys, returning, debtor, followupId, appointmentId, opportunityId, procedureId } = world;
    const headers = own.headers();
    const contacts: Record<string, string> = {};
    for (const [type, key] of Object.entries(keys)) contacts[type] = (await act(headers, key, 'contacted')).body.id;
    // Enquanto o item está na lista, o contato aparece só nela.
    expect((await radar(headers)).recentContacts).toEqual({ total: 0, items: [] });

    // Foi atendida, fechou o orçamento, agendou o retorno e pagou.
    await getDatabase().update(appointments).set({ status: 'confirmed' }).where(eq(appointments.id, appointmentId));
    await getDatabase().update(crmOpportunities).set({ stage: 'won' }).where(eq(crmOpportunities.id, opportunityId));
    await schedule(own.tenantId, returning, noon(10));
    await pay(own.tenantId, followupId, 40_000);

    const body = await radar(headers);
    expect(body.lists.map((list: any) => list.total)).toEqual([0, 0, 0, 0, 0]);
    expect(body.recentContacts.total).toBe(4);
    // Do contato mais novo para o mais antigo, no formato dos itens das listas.
    expect(body.recentContacts.items).toEqual([
      expect.objectContaining({
        type: 'open_balance', key: keys.open_balance, contactId: contacts.open_balance, followupId, valueCents: null,
        person: { name: 'Davi Devedor', patientId: debtor, opportunityId: null }, referenceDate: civilDateOf(noon(-2)),
        message: { templateKind: 'charge', amountCents: null },
        lastAction: expect.objectContaining({ id: contacts.open_balance, action: 'contacted', actor: expect.objectContaining({ name: 'Integration Administrator' }) }),
      }),
      expect.objectContaining({
        type: 'overdue_return', key: keys.overdue_return, contactId: contacts.overdue_return, procedureId, valueCents: 15_000,
        referenceDate: civilDateOf(noon(-45)), dueOn: civilDateOf(noon(-15)), message: { templateKind: 'return' },
      }),
      expect.objectContaining({
        type: 'stale_quote', key: keys.stale_quote, contactId: contacts.stale_quote, opportunityId, valueCents: 80_000,
        phone: '85977770000', referenceDate: civilDateOf(noon(-10)),
      }),
      expect.objectContaining({
        type: 'no_show_risk', key: keys.no_show_risk, contactId: contacts.no_show_risk, appointmentId, valueCents: null,
        referenceDate: civilDateOf(noon(1)), procedureNames: ['Limpeza de pele'],
      }),
    ]);
    const limited = (await radar(headers, '?limit=1')).recentContacts;
    expect([limited.total, limited.items.map((item: any) => item.type)]).toEqual([4, ['open_balance']]);

    // O contato vale 30 dias civis.
    expect((await getRecovery(own.tenantId, undefined, later(29))).recentContacts.total).toBeGreaterThan(0);
    expect((await getRecovery(own.tenantId, undefined, later(30))).recentContacts).toEqual({ total: 0, items: [] });

    // Cada desfecho tira o item dos chamados recentes; desfazer o devolve.
    const recovered = await close(headers, keys.open_balance, contacts.open_balance!, 'recovered', 40_000);
    expect(recovered).toMatchObject({ status: 201, body: { action: 'recovered', valueCents: 40_000 } });
    expect(await close(headers, keys.open_balance, contacts.open_balance!, 'recovered', 40_000)).toMatchObject({ status: 200, body: { id: recovered.body.id } });
    expect((await close(headers, keys.no_show_risk, contacts.no_show_risk!, 'dismissed')).status).toBe(201);
    let after = await radar(headers);
    expect(recentKeys(after)).toEqual([keys.overdue_return, keys.stale_quote]);
    expect(after.recovered).toMatchObject({ count: 1, valueCents: 40_000 });
    // Um contato novo sobre o que já foi recuperado não o devolve.
    expect((await act(headers, keys.open_balance, 'contacted')).status).toBe(201);
    expect((await radar(headers)).recentContacts.total).toBe(2);
    await getDatabase().delete(recoveryActions).where(and(eq(recoveryActions.itemKey, keys.open_balance), eq(recoveryActions.action, 'contacted'), eq(recoveryActions.tenantId, own.tenantId)));
    expect((await undo(headers, recovered.body.id)).status).toBe(200);
    expect((await radar(headers)).recentContacts.total).toBe(2);

    // Paciente desativado, oportunidade excluída e funil fora do plano não voltam por aqui.
    await deactivate(returning);
    expect(recentKeys(await radar(headers))).toEqual([keys.stale_quote]);
    await getDatabase().insert(clinicEntitlements).values({ tenantId: own.tenantId, featureId: 'crm.pipeline', mode: 'revoke', reason: 'Teste', createdByAdminId: adminId });
    expect((await radar(headers)).recentContacts.total).toBe(0);
    await getDatabase().delete(clinicEntitlements).where(eq(clinicEntitlements.tenantId, own.tenantId));
    await getDatabase().update(crmOpportunities).set({ deletedAt: new Date() }).where(eq(crmOpportunities.id, opportunityId));
    expect((await radar(headers)).recentContacts.total).toBe(0);
  });

  it('marca pelos chamados recentes a ocorrência em que a pessoa foi chamada, não a nova', async () => {
    const { own, keys, returning, procedureId, appointmentId } = await seeded('recent-cycle');
    const headers = own.headers();
    const noShow = (await act(headers, keys.no_show_risk, 'contacted')).body.id;
    const overdue = (await act(headers, keys.overdue_return, 'contacted')).body.id;

    // Remarcou dentro do mesmo dia e, no outro caso, houve um atendimento que também já venceu: ocorrências novas.
    await moveAppointment(appointmentId, new Date(noon(1).getTime() + 3_600_000));
    await attend(own.tenantId, returning, procedureId, noon(-33));
    let body = await radar(headers);
    expect([keysOf(body, 'no_show_risk'), keysOf(body, 'overdue_return'), body.recentContacts.total]).toEqual([[keys.no_show_risk], [keys.overdue_return], 0]);

    // A tela ainda tinha o contato antigo: o recuperado é dele, e as ocorrências novas continuam na lista.
    expect((await close(headers, keys.no_show_risk, noShow, 'recovered', 1_000)).status).toBe(201);
    expect((await close(headers, keys.overdue_return, overdue, 'recovered', 2_000)).status).toBe(201);
    body = await radar(headers);
    expect([keysOf(body, 'no_show_risk'), keysOf(body, 'overdue_return')]).toEqual([[keys.no_show_risk], [keys.overdue_return]]);
    expect(body.recovered).toMatchObject({ count: 2, valueCents: 3_000 });
    // Pela lista, marcar vale para a ocorrência atual.
    expect((await act(headers, keys.overdue_return, 'recovered', 5_000)).status).toBe(201);
    expect(keysOf(await radar(headers), 'overdue_return')).toEqual([]);
  });

  it('recusa um contato que não é do item, da clínica ou vigente', async () => {
    const { own, keys } = await seeded('recent-refused');
    const other = await seeded('recent-other');
    const headers = own.headers();
    const contact = (await act(headers, keys.open_balance, 'contacted')).body.id;
    const dismissed = (await act(headers, keys.overdue_return, 'dismissed')).body.id;
    const foreign = (await act(other.own.headers(), other.keys.open_balance, 'contacted')).body.id;

    for (const [key, contactId, action] of [[keys.open_balance, 'abc', 'dismissed'], [keys.open_balance, contact, 'contacted']] as const) {
      expect(await close(headers, key, contactId, action)).toMatchObject({ status: 400, body: { code: 'RECOVERY_CONTACT_INVALID' } });
    }
    for (const [key, contactId] of [
      [keys.open_balance, crypto.randomUUID()], [keys.stale_quote, contact], [keys.overdue_return, dismissed],
      [keys.open_balance, foreign], [other.keys.open_balance, foreign],
    ] as const) {
      expect({ key, ...await close(headers, key, contactId, 'dismissed') }).toMatchObject({ key, status: 404, body: { code: 'RECOVERY_CONTACT_NOT_FOUND' } });
    }
    await undo(headers, contact);
    expect((await close(headers, keys.open_balance, contact, 'dismissed')).status).toBe(404);
    expect((await actionsOf(own.tenantId)).map((row) => row.action).sort()).toEqual(['contacted', 'dismissed']);
  });

  it('conta o mês no fuso da clínica', async () => {
    const { own, keys } = await seeded('month');
    const actor = await actorOf(own);
    const february = new Date('2031-03-01T02:30:00Z');
    const march = new Date('2031-03-01T03:30:00Z');
    await recordRecoveryAction(actor, { key: keys.open_balance, action: 'recovered', valueCents: 7_000 }, february);
    await recordRecoveryAction(actor, { key: keys.overdue_return, action: 'recovered', valueCents: 900 }, march);
    expect((await getRecovery(own.tenantId, undefined, february)).recovered).toEqual({ month: '2031-02', count: 1, valueCents: 7_000 });
    expect((await getRecovery(own.tenantId, undefined, march)).recovered).toEqual({ month: '2031-03', count: 1, valueCents: 900 });
  });

  it('desfaz só a última ação do item e devolve o item e o total', async () => {
    const { own, keys, debtor, followupId } = await seeded('undo');
    const headers = own.headers();
    const contacted = (await act(headers, keys.open_balance, 'contacted')).body;
    const recovered = (await act(headers, keys.open_balance, 'recovered', 5_000)).body;
    expect(await undo(headers, contacted.id)).toMatchObject({ status: 409, body: { code: 'RECOVERY_NOT_LAST_ACTION' } });

    const undone = await undo(headers, recovered.id);
    expect(undone).toMatchObject({ status: 200, body: { id: recovered.id } });
    expect((await undo(headers, recovered.id)).body).toEqual(undone.body);
    let body = await radar(headers);
    expect(body.recovered).toMatchObject({ count: 0, valueCents: 0 });
    expect(listOf(body, 'open_balance').items[0].lastAction.id).toBe(contacted.id);

    expect((await act(headers, keys.open_balance, 'recovered', 6_000)).status).toBe(201);
    body = await radar(headers);
    expect(body.recovered).toMatchObject({ count: 1, valueCents: 6_000 });
    for (const id of ['abc', crypto.randomUUID()]) expect(await undo(headers, id)).toMatchObject({ status: 404, body: { code: 'RECOVERY_ACTION_NOT_FOUND' } });

    const audit = await getDatabase().select().from(clinicAuditLog)
      .where(and(eq(clinicAuditLog.tenantId, own.tenantId), eq(clinicAuditLog.targetId, recovered.id))).orderBy(asc(clinicAuditLog.createdAt));
    expect(audit.map((entry) => entry.action)).toEqual(['crm.recovery.action', 'crm.recovery.undo']);
    expect(audit[0]!.detail).toMatchObject({ type: 'open_balance', action: 'recovered', valueCents: 5_000, patientId: debtor, followupId });
    expect(JSON.stringify(audit)).not.toContain('Davi');
  });

  it('isola as clínicas nas listas, nas ações e no desfazer', async () => {
    const mine = await seeded('mine');
    const theirs = await seeded('theirs');
    const theirAction = (await act(theirs.own.headers(), theirs.keys.open_balance, 'contacted')).body;
    const listed = JSON.stringify(await radar(mine.own.headers()));
    for (const id of [theirs.risky, theirs.returning, theirs.debtor, theirs.followupId, theirs.appointmentId, theirs.opportunityId]) expect(listed).not.toContain(id);

    const foreign = [
      ...Object.values(theirs.keys),
      `overdue_return:${mine.returning}:${theirs.procedureId}`, `overdue_return:${theirs.returning}:${mine.procedureId}`,
    ];
    for (const key of foreign) {
      expect({ key, ...await act(mine.own.headers(), key, 'dismissed') }).toMatchObject({ key, status: 404, body: { code: 'RECOVERY_ITEM_NOT_FOUND' } });
    }
    expect(await undo(mine.own.headers(), theirAction.id)).toMatchObject({ status: 404, body: { code: 'RECOVERY_ACTION_NOT_FOUND' } });
    expect(await actionsOf(mine.own.tenantId)).toEqual([]);
    expect((await actionsOf(theirs.own.tenantId)).map((row) => row.undoneAt)).toEqual([null]);
    expect((await radar(theirs.own.headers())).lists.map((list: any) => list.total)).toEqual([1, 1, 1, 1, 0]);
  });

  it('aceita e devolve o intervalo de retorno nas rotas de procedimento', async () => {
    const own = await clinic('procedures');
    const headers = own.headers();
    const created = await call(headers, 'POST', '/api/procedures', { name: 'Peeling', durationMinutes: 30, returnIntervalDays: 45 });
    expect(created).toMatchObject({ status: 201, body: { returnIntervalDays: 45 } });
    const id = created.body.id;
    const stored = async () => (await call(headers, 'GET', '/api/procedures')).body.find((item: any) => item.id === id).returnIntervalDays;
    expect(await stored()).toBe(45);
    await call(headers, 'PUT', `/api/procedures/${id}`, { name: 'Peeling químico' });
    expect(await stored()).toBe(45);
    for (const returnIntervalDays of [0, 1096, 1.5, '30']) {
      expect((await call(headers, 'PUT', `/api/procedures/${id}`, { returnIntervalDays })).status).toBe(400);
      expect((await call(headers, 'POST', '/api/procedures', { name: 'Outro', durationMinutes: 30, returnIntervalDays })).status).toBe(400);
    }
    expect((await call(headers, 'PUT', `/api/procedures/${id}`, { returnIntervalDays: 1095 })).status).toBe(200);
    expect(await stored()).toBe(1095);
    await call(headers, 'PUT', `/api/procedures/${id}`, { returnIntervalDays: null });
    expect(await stored()).toBeNull();
  });
});
