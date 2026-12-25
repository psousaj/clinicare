import { afterAll, beforeAll, expect, it } from 'bun:test';
import { eq, inArray, sql } from 'drizzle-orm';
import {
  appointmentItems, appointments, attendances, closeDatabase, comboItems, combos, followupItems, followups, followupSnapshots,
  getDatabase, migrateDatabase, patients, payments, procedures,
} from '@clinicare/db';
import { app } from './app';
import { civilDateOf } from './civil-date';
import {
  addIntegrationMember, assertSafeIntegrationDatabase, cleanupIntegrationClinics, grantIntegrationPlan, integration,
  provisionIntegrationClinic, type IntegrationClinic,
} from './integration-support';

type Headers_ = Record<string, string>;

const tenantIds: string[] = [];

async function call(headers: Headers_, method: string, path: string, body?: unknown) {
  const response = await app.request(path, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await response.text();
  return { status: response.status, body: text.startsWith('{') || text.startsWith('[') ? JSON.parse(text) : null };
}

async function ok(headers: Headers_, method: string, path: string, body?: unknown, status = method === 'POST' ? 201 : 200) {
  const response = await call(headers, method, path, body);
  expect({ path, status: response.status, body: response.status === status ? undefined : response.body }).toEqual({ path, status, body: undefined });
  return response.body;
}

async function clinic(label: string, plan: 'standard' | 'pro' | null = 'pro') {
  const created = await provisionIntegrationClinic(app, `standalone-${label}`);
  tenantIds.push(created.tenantId);
  if (plan) await grantIntegrationPlan(created.tenantId, plan);
  return created;
}

async function newProcedure(tenantId: string, priceCents: number, name = 'Limpeza de pele') {
  const id = crypto.randomUUID();
  await getDatabase().insert(procedures).values({ id, tenantId, name, durationMinutes: 30, priceCents, returnIntervalDays: 30, sessionSchema: { type: 'object', properties: {} } });
  return id;
}

const newPatient = async (own: IntegrationClinic, fullName = 'Zulmira Quintanilha') =>
  (await ok(own.headers(), 'POST', '/api/patients', { fullName })).id as string;

/** Clínica própria do teste, com um paciente e um procedimento avulso. */
async function scenario(label: string, priceCents = 900, plan: 'standard' | 'pro' | null = 'pro') {
  const own = await clinic(label, plan);
  const headers = own.headers();
  return { own, headers, patientId: await newPatient(own), procedureId: await newProcedure(own.tenantId, priceCents) };
}

let slot = 0;
/** Um horário de uma hora que não bate com os outros; negativo cai no passado, para poder faltar. */
const schedule = (headers: Headers_, patientId: string, items: unknown[], direction = 1) => {
  const startsAt = Date.now() + direction * (++slot) * 7_200_000;
  return ok(headers, 'POST', '/api/appointments', { patientId, startsAt: new Date(startsAt).toISOString(), endsAt: new Date(startsAt + 3_600_000).toISOString(), items });
};
const confirm = (headers: Headers_, appointmentId: string, body: unknown = {}) => call(headers, 'POST', `/api/appointments/${appointmentId}/confirm`, body);
const record = (headers: Headers_, patientId: string, procedureId: string, extra: Record<string, unknown> = {}) =>
  call(headers, 'POST', '/api/attendances', { patientId, procedureId, ...extra });
const cancel = (headers: Headers_, attendanceId: string, reason = 'Lançado por engano') =>
  call(headers, 'PATCH', `/api/attendances/${attendanceId}/cancel`, { reason });
const pay = (headers: Headers_, followupId: string, amountCents: number) =>
  call(headers, 'POST', '/api/payments', { followupId, amountCents, method: 'pix', idempotencyKey: crypto.randomUUID() });

const chargesOf = (tenantId: string) => getDatabase().select().from(followups).where(eq(followups.tenantId, tenantId));
const attendancesOf = (tenantId: string) => getDatabase().select().from(attendances).where(eq(attendances.tenantId, tenantId));
const thisMonth = () => civilDateOf(new Date()).slice(0, 7);
const report = (headers: Headers_) => ok(headers, 'GET', `/api/finance/report?month=${thisMonth()}`);
const userIdOf = async (headers: Headers_) => (await ok(headers, 'GET', '/api/auth/me')).user.id as string;
const radar = async (headers: Headers_, type: string) => (await ok(headers, 'GET', '/api/crm/recovery')).lists.find((list: any) => list.type === type);

integration('registro de cobrança do atendimento avulso com PostgreSQL', () => {
  beforeAll(async () => {
    assertSafeIntegrationDatabase();
    await migrateDatabase();
  });

  afterAll(async () => {
    for (const table of [payments, attendances, appointmentItems, appointments, followupSnapshots, followupItems, followups, comboItems, combos]) {
      await getDatabase().delete(table).where(inArray(table.tenantId, tenantIds));
    }
    await getDatabase().delete(procedures).where(inArray(procedures.tenantId, tenantIds));
    await getDatabase().delete(patients).where(inArray(patients.tenantId, tenantIds));
    await cleanupIntegrationClinics(tenantIds);
    await closeDatabase();
  });

  /** Acompanhamento `procedure` como os de antes da 2.0: gravado direto, porque a API não os cria. */
  async function oldProcedureFollowup(tenantId: string, patientId: string, procedureId: string, sessions: number[]) {
    const id = crypto.randomUUID();
    await getDatabase().insert(followups).values({ id, tenantId, patientId, offerType: 'procedure', offerId: procedureId, offerNameSnapshot: 'Pacote antigo', priceCents: 500 });
    const items = sessions.map((sessionsTotal) => ({ id: crypto.randomUUID(), tenantId, followupId: id, procedureId, procedureName: 'Sessão antiga', sessionsTotal, durationMinutes: 30, priceCents: 100, sessionSchema: {} }));
    await getDatabase().insert(followupItems).values(items);
    return { id, items: items.map((item) => item.id) };
  }

  it('reenvio com outro profissional ou outra duração é recusado; o idêntico continua passando', async () => {
    const { own, headers, patientId, procedureId } = await scenario('replay');
    const professional = await addIntegrationMember(app, own.tenantId, 'professional', 'Paula Profissional');
    const conflict = { status: 409, body: { code: 'ATTENDANCE_ID_CONFLICT' } };

    // Sem informar profissional nem duração: vale a pessoa logada e a duração padrão do primeiro envio.
    const id = crypto.randomUUID(), body = { id, notes: null, data: {} };
    expect((await record(headers, patientId, procedureId, body)).status).toBe(201);
    await getDatabase().update(procedures).set({ durationMinutes: 90 }).where(eq(procedures.id, procedureId));
    for (const resend of [body, { ...body, performedAt: null }, { ...body, professionalUserId: null, durationMinutes: null }, { ...body, professionalUserId: await userIdOf(headers), durationMinutes: 30 }]) {
      expect(await record(headers, patientId, procedureId, resend)).toMatchObject({ status: 201, body: { id, durationMinutes: 30 } });
    }
    expect(await record(headers, patientId, procedureId, { ...body, professionalUserId: professional.userId })).toMatchObject(conflict);
    expect(await record(headers, patientId, procedureId, { ...body, durationMinutes: 45 })).toMatchObject(conflict);
    // Outra pessoa logada, sem informar o profissional, levaria o repasse: não é o mesmo envio.
    expect(await record(professional.headers, patientId, procedureId, body)).toMatchObject(conflict);

    // Informados no primeiro envio: repetir passa, mudar ou omitir não.
    const informed = { id: crypto.randomUUID(), professionalUserId: professional.userId, durationMinutes: 45 };
    for (const _ of [1, 2]) expect(await record(headers, patientId, procedureId, informed)).toMatchObject({ status: 201, body: { performedByUserId: professional.userId, durationMinutes: 45 } });
    expect(await record(headers, patientId, procedureId, { id: informed.id, durationMinutes: 45 })).toMatchObject(conflict);
    expect(await record(headers, patientId, procedureId, { id: informed.id, professionalUserId: professional.userId })).toMatchObject(conflict);
    expect(await attendancesOf(own.tenantId)).toHaveLength(2);
    expect(await chargesOf(own.tenantId)).toHaveLength(2);
  });

  it('corpo inválido é 400 e não grava nada', async () => {
    const { own, headers, patientId, procedureId } = await scenario('invalid', 900, null);
    const appointment = await schedule(headers, patientId, [{ procedureId }]);
    const send = async (method: string, path: string, body: string) => (await app.request(path, { method, headers, body })).status;
    for (const body of ['null', '[]', '"texto"', '5', '{quebrado']) {
      expect({ body, status: await send('POST', '/api/attendances', body) }).toEqual({ body, status: 400 });
    }
    for (const body of ['null', '[]', '5']) expect({ body, status: await send('POST', `/api/appointments/${appointment.id}/attendance`, body) }).toEqual({ body, status: 400 });
    for (const extra of [
      { data: 'texto' }, { data: ['a'] }, { data: 1 }, { notes: 5 }, { notes: {} }, { durationMinutes: 0 }, { durationMinutes: 1.5 }, { durationMinutes: '30' },
      { durationMinutes: 1441 }, { performedAt: 'ontem' }, { performedAt: 5 }, { performedAt: '' }, { id: 'abc' },
    ]) {
      expect({ extra, status: (await record(headers, patientId, procedureId, extra)).status }).toEqual({ extra, status: 400 });
    }
    expect(await attendancesOf(own.tenantId)).toEqual([]);
    expect(await chargesOf(own.tenantId)).toEqual([]);

    // Campo preenchido exige o plano; vazio ou nulo, como a tela manda sem campos, passa no Free.
    expect((await record(headers, patientId, procedureId, { data: { campo: 'valor' } })).status).toBe(403);
    const accepted = await record(headers, patientId, procedureId, { data: {}, notes: null, durationMinutes: null, performedAt: null });
    expect(accepted).toMatchObject({ status: 201, body: { durationMinutes: 30 } });
    expect(await send('PATCH', `/api/attendances/${accepted.body.id}`, 'null')).toBe(400);
    expect((await call(headers, 'PATCH', `/api/attendances/${accepted.body.id}`, { notes: 5 })).status).toBe(400);
  });

  it('pagamento ao mesmo tempo que o cancelamento: entra antes dele ou é recusado, sem nada a receber', async () => {
    const { headers, patientId, procedureId } = await scenario('pay-cancel');
    let received = 0;
    for (let round = 0; round < 6; round++) {
      const attendance = (await record(headers, patientId, procedureId)).body;
      const charge = () => pay(headers, attendance.followupId, 900);
      const remove = () => cancel(headers, attendance.id);
      const [payment, cancelled] = round % 2
        ? await Promise.all([charge(), remove()])
        : await Promise.all([remove(), charge()]).then(([first, second]) => [second, first] as const);
      expect(cancelled.status).toBe(200);
      expect([201, 409]).toContain(payment.status);
      if (payment.status === 409) expect(payment.body.error).toBe('Atendimento avulso cancelado não aceita pagamentos.');
      else received += 900;
      const followup = await ok(headers, 'GET', `/api/followups/${attendance.followupId}`);
      expect(followup.status).toBe('cancelled');
      expect(followup.payments).toHaveLength(payment.status === 201 ? 1 : 0);
    }
    expect(await report(headers)).toMatchObject({ receivableCents: 0, receivedCents: received });
  });

  it('pagamento que chega com o cancelamento em andamento espera por ele e é recusado', async () => {
    const { headers, patientId, procedureId } = await scenario('cancel-first');
    const attendance = (await record(headers, patientId, procedureId)).body;
    const waiting = async () => Number((await getDatabase().execute(sql`select count(*) as total from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`)).rows[0]!.total);
    /** Volta quando há `total` conexões paradas em trava, ou quando o pedido termina sem parar. */
    const until = async (total: number, request: Promise<unknown>) => {
      let done = false;
      void request.finally(() => { done = true; });
      while (!done && await waiting() < total);
    };
    const requests: Array<ReturnType<typeof call>> = [];
    await getDatabase().transaction(async (tx) => {
      // O cancelamento para no fim, ao ler as fotos: a cobrança já está cancelada e a transação, aberta.
      await tx.execute(sql`lock table attendance_photos in access exclusive mode`);
      requests.push(cancel(headers, attendance.id));
      await until(1, requests[0]!);
      requests.push(pay(headers, attendance.followupId, 900));
      await until(2, requests[1]!);
    });
    const [cancelled, payment] = await Promise.all(requests);
    expect(cancelled!.status).toBe(200);
    expect(payment).toMatchObject({ status: 409, body: { error: 'Atendimento avulso cancelado não aceita pagamentos.' } });
    expect(await report(headers)).toMatchObject({ receivableCents: 0, receivedCents: 0 });
  });

  it('não cancela como avulso um acompanhamento `procedure` antigo com vários itens ou sessões', async () => {
    const { own, headers, patientId } = await scenario('old-followup');
    for (const sessions of [[1, 1], [2]]) {
      // Um procedimento por volta: o anterior fica em aberto, e a mesma oferta não abre duas vezes.
      const old = await oldProcedureFollowup(own.tenantId, patientId, await newProcedure(own.tenantId, 100), sessions);
      const attendance = await ok(headers, 'POST', '/api/attendances', { patientId, followupItemId: old.items[0] });
      expect((await cancel(headers, attendance.id)).status).toBe(200);
      const [row] = await getDatabase().select().from(followups).where(eq(followups.id, old.id));
      expect(row).toMatchObject({ status: 'active', cancellationReason: null });
    }
  });

  it('erro no meio de uma confirmação mista não grava nada', async () => {
    const { own, headers, patientId, procedureId } = await scenario('rollback');
    const comboId = crypto.randomUUID(), inCombo = await newProcedure(own.tenantId, 400, 'Drenagem');
    await getDatabase().insert(combos).values({ id: comboId, tenantId: own.tenantId, name: 'Combo corpo', priceCents: 700 });
    await getDatabase().insert(comboItems).values({ tenantId: own.tenantId, comboId, procedureId: inCombo, sessions: 1 });
    const followup = await ok(headers, 'POST', '/api/followups', { patientId, offerType: 'combo', offerId: comboId });
    const appointment = await schedule(headers, patientId, [{ procedureId }, { followupItemId: followup.items[0].id }]);
    // Os itens são baixados na ordem do id: o avulso primeiro, para já ter sido gravado quando o combo falhar.
    const [first, second] = [crypto.randomUUID(), crypto.randomUUID()].sort();
    for (const item of appointment.items) {
      await getDatabase().update(appointmentItems).set({ id: item.followupItemId ? second : first }).where(eq(appointmentItems.id, item.id));
    }
    await getDatabase().update(followupItems).set({ sessionsPerformed: 1 }).where(eq(followupItems.id, followup.items[0].id));

    expect(await confirm(headers, appointment.id)).toMatchObject({ status: 409, body: { error: 'Drenagem: todas as sessões já foram realizadas.' } });
    expect(await attendancesOf(own.tenantId)).toEqual([]);
    expect((await chargesOf(own.tenantId)).map((row) => row.offerType)).toEqual(['combo']);
    expect((await getDatabase().select().from(appointments).where(eq(appointments.id, appointment.id)))[0]!.status).toBe('planned');
    const items = await getDatabase().select().from(appointmentItems).where(eq(appointmentItems.appointmentId, appointment.id));
    expect(items.map((item) => item.confirmationStatus)).not.toContain('confirmed');
  });

  it('só a realização cobra: agendar, faltar e desmarcar não criam nada; confirmar cria a cobrança já concluída', async () => {
    const { own, headers, patientId, procedureId } = await scenario('confirm');
    const scheduled = await schedule(headers, patientId, [{ procedureId }]);
    const missed = await schedule(headers, patientId, [{ procedureId }], -1);
    const dropped = await schedule(headers, patientId, [{ procedureId }]);
    await ok(headers, 'POST', `/api/appointments/${missed.id}/no-show`, { reason: 'Não apareceu' }, 200);
    await ok(headers, 'DELETE', `/api/appointments/${dropped.id}`, undefined, 200);
    expect(await chargesOf(own.tenantId)).toEqual([]);

    expect((await confirm(headers, scheduled.id)).status).toBe(200);
    const [charge, ...others] = await ok(headers, 'GET', '/api/followups');
    expect(others).toEqual([]);
    expect(charge).toMatchObject({
      patientId, offerType: 'procedure', offerId: procedureId, offerName: 'Limpeza de pele', priceCents: 900, status: 'completed', payments: [], contracts: [], anamneses: [],
      items: [{ procedureId, sessionsTotal: 1, sessionsPerformed: 1, priceCents: 900 }],
    });
    const [attendance] = await ok(headers, 'GET', '/api/attendances');
    expect(attendance).toMatchObject({ followupId: charge.id, followupItemId: charge.items[0].id, appointmentId: scheduled.id, standalone: true });
    expect((await ok(headers, 'GET', `/api/followups/${charge.id}`))).toMatchObject({ id: charge.id, priceCents: 900 });
    expect((await report(headers)).receivableCents).toBe(900);

    // Nome e preço são os do dia da realização.
    await getDatabase().update(procedures).set({ priceCents: 5000, name: 'Limpeza profunda' }).where(eq(procedures.id, procedureId));
    expect(await ok(headers, 'GET', `/api/followups/${charge.id}`)).toMatchObject({ offerName: 'Limpeza de pele', priceCents: 900 });
    expect((await report(headers)).receivableCents).toBe(900);
    // O registro nasce concluído: não oferece sessão nem aceita encerramento pela rota comum.
    expect((await call(headers, 'POST', `/api/followups/${charge.id}/cancel`, { reason: 'engano' })).status).toBe(409);
    expect((await record(headers, patientId, procedureId, { followupItemId: charge.items[0].id })).status).toBe(404);
  });

  it('dois avulsos iguais do mesmo paciente geram duas cobranças', async () => {
    const { own, headers, patientId, procedureId } = await scenario('twice');
    for (const _ of [1, 2]) expect((await record(headers, patientId, procedureId)).status).toBe(201);
    const charges = await chargesOf(own.tenantId);
    expect(charges.map((row) => [row.status, row.priceCents])).toEqual([['completed', 900], ['completed', 900]]);
    expect((await report(headers)).receivableCents).toBe(1800);
  });

  it('confirmação concorrente e reenvio do registro direto cobram uma vez só', async () => {
    const { own, headers, patientId, procedureId } = await scenario('race');
    const appointment = await schedule(headers, patientId, [{ procedureId }]);
    const results = await Promise.all(Array.from({ length: 5 }, () => confirm(headers, appointment.id)));
    expect(results.filter((result) => result.status === 200).length).toBeGreaterThan(0);
    expect(await chargesOf(own.tenantId)).toHaveLength(1);
    expect(await attendancesOf(own.tenantId)).toHaveLength(1);

    const id = crypto.randomUUID();
    const body = { id, notes: 'Pele sensível', data: {} };
    const sent = await Promise.all(Array.from({ length: 5 }, () => record(headers, patientId, procedureId, body)));
    expect(sent.map((result) => [result.status, result.body.id])).toEqual(Array(5).fill([201, id]));
    expect((await record(headers, patientId, procedureId, body)).body).toMatchObject({ id, standalone: true, notes: 'Pele sensível' });
    expect(await chargesOf(own.tenantId)).toHaveLength(2);
    expect(await attendancesOf(own.tenantId)).toHaveLength(2);

    // O mesmo id com outro conteúdo, ou de outra clínica, é recusado sem revelar nada.
    expect(await record(headers, patientId, procedureId, { ...body, notes: 'Outra coisa' })).toMatchObject({ status: 409, body: { code: 'ATTENDANCE_ID_CONFLICT' } });
    const other = await scenario('race-other');
    expect(await record(other.headers, other.patientId, other.procedureId, body)).toMatchObject({ status: 409, body: { code: 'ATTENDANCE_ID_CONFLICT' } });
    expect(await chargesOf(other.own.tenantId)).toEqual([]);
    expect((await record(headers, patientId, procedureId, { id: 'abc' })).status).toBe(400);
    // Paciente e procedimento têm de ser da clínica.
    expect((await record(headers, other.patientId, procedureId)).status).toBe(404);
    expect((await record(headers, patientId, other.procedureId)).status).toBe(404);
    expect(await chargesOf(own.tenantId)).toHaveLength(2);
  });

  it('avulso com item de combo no mesmo horário, e confirmação parcial', async () => {
    const { own, headers, patientId, procedureId } = await scenario('mixed');
    const comboId = crypto.randomUUID(), inCombo = await newProcedure(own.tenantId, 400, 'Drenagem');
    await getDatabase().insert(combos).values({ id: comboId, tenantId: own.tenantId, name: 'Combo corpo', priceCents: 700 });
    await getDatabase().insert(comboItems).values({ tenantId: own.tenantId, comboId, procedureId: inCombo, sessions: 3 });
    const followup = await ok(headers, 'POST', '/api/followups', { patientId, offerType: 'combo', offerId: comboId });
    const items = [{ procedureId }, { followupItemId: followup.items[0].id }];

    // Só a sessão do combo foi escolhida: o avulso não realizado não é cobrado.
    const partial = await schedule(headers, patientId, items);
    const comboOnly = partial.items.find((item: any) => item.followupItemId);
    expect((await confirm(headers, partial.id, { selectedItemIds: [comboOnly.id] })).status).toBe(200);
    expect((await chargesOf(own.tenantId)).map((row) => row.offerType)).toEqual(['combo']);

    const full = await schedule(headers, patientId, items);
    expect((await confirm(headers, full.id)).status).toBe(200);
    expect((await chargesOf(own.tenantId)).map((row) => [row.offerType, row.priceCents, row.status]).sort()).toEqual([['combo', 700, 'active'], ['procedure', 900, 'completed']]);
    const performed = await ok(headers, 'GET', '/api/attendances');
    expect(performed.map((row: any) => row.standalone).sort()).toEqual([false, false, true]);
    expect((await report(headers)).receivableCents).toBe(1600);
  });

  it('cancelar sem pagamento cancela a cobrança: sai do a receber, não aceita pagamento e não vira sessão a fazer', async () => {
    const { own, headers, patientId, procedureId } = await scenario('cancel');
    const attendance = (await record(headers, patientId, procedureId)).body;
    expect((await cancel(headers, attendance.id, 'Lançado no paciente errado')).status).toBe(200);
    const [charge] = await chargesOf(own.tenantId);
    expect(charge).toMatchObject({ status: 'cancelled', cancellationReason: 'Lançado no paciente errado', completedAt: null });
    expect(charge!.cancelledAt).toBeInstanceOf(Date);
    expect((await report(headers)).receivableCents).toBe(0);
    expect(await pay(headers, charge!.id, 100)).toMatchObject({ status: 409, body: { error: 'Atendimento avulso cancelado não aceita pagamentos.' } });
    expect((await radar(headers, 'open_balance')).total).toBe(0);
    expect((await ok(headers, 'GET', `/api/patients/${patientId}/relationship`)).totals).toMatchObject({ followups: 0, contractedCents: 0, pendingCents: 0, paidCents: 0 });
    // Cancelar de novo não muda nada.
    expect((await cancel(headers, attendance.id, 'Outro motivo')).status).not.toBe(200);
    expect((await chargesOf(own.tenantId))[0]).toMatchObject({ status: 'cancelled', cancellationReason: 'Lançado no paciente errado' });
  });

  it('cancelar um avulso pago mantém o dinheiro no recebido e tira o atendimento do repasse', async () => {
    const { headers, patientId, procedureId } = await scenario('paid');
    const userId = await userIdOf(headers);
    await ok(headers, 'PUT', `/api/finance/commission-rates/${userId}/2025-01-01`, { basisPoints: 5_000 });
    const attendance = (await record(headers, patientId, procedureId)).body;
    const commission = () => ok(headers, 'GET', `/api/finance/commissions/${userId}?month=${thisMonth()}`);
    expect((await commission()).summary).toMatchObject({ valueCents: 900, releasedCents: 0, commissionCents: 0 });
    const payment = await pay(headers, attendance.followupId, 900);
    expect(payment.status).toBe(201);
    expect((await commission()).summary).toMatchObject({ withoutValue: 0, valueCents: 900, releasedCents: 900, pendingCents: 0, commissionCents: 450 });

    expect((await cancel(headers, attendance.id)).status).toBe(200);
    const [charge] = await ok(headers, 'GET', '/api/followups');
    expect(charge).toMatchObject({ status: 'cancelled', payments: [{ id: payment.body.id, amountCents: 900 }] });
    const month = await report(headers);
    expect(month.receivableCents).toBe(0);
    expect(month).toMatchObject({ receivedCents: 900 });
    expect((await commission()).summary).toMatchObject({ attendances: 0, commissionCents: 0 });
    expect((await ok(headers, 'GET', `/api/patients/${patientId}/relationship`)).totals).toMatchObject({ contractedCents: 0, paidCents: 900, pendingCents: 0 });
    expect((await ok(headers, 'GET', `/api/payments/${payment.body.id}/receipt`)).offer).toEqual({ type: 'procedure', name: 'Limpeza de pele' });
    // Quem estornar o dinheiro exclui o pagamento, como em qualquer acompanhamento cancelado.
    await ok(headers, 'DELETE', `/api/payments/${payment.body.id}`, { reason: 'Estorno' }, 200);
  });

  it('procedimento sem preço gera registro sem nada a receber', async () => {
    const { headers, patientId, procedureId } = await scenario('free-of-charge', 0);
    const attendance = (await record(headers, patientId, procedureId)).body;
    expect(await ok(headers, 'GET', `/api/followups/${attendance.followupId}`)).toMatchObject({ priceCents: 0, status: 'completed' });
    expect((await report(headers)).receivableCents).toBe(0);
    expect((await radar(headers, 'open_balance')).total).toBe(0);
    expect((await pay(headers, attendance.followupId, 1)).body.error).toBe('Atendimento avulso não possui saldo disponível.');
    expect((await cancel(headers, attendance.id)).status).toBe(200);
  });

  it('avulso no plano Free: realiza, cobra, recebe e cancela sem 403', async () => {
    const { own, headers, patientId, procedureId } = await scenario('plan-free', 900, null);
    const appointment = await schedule(headers, patientId, [{ procedureId }]);
    expect((await confirm(headers, appointment.id)).status).toBe(200);
    const direct = await record(headers, patientId, procedureId);
    expect(direct.status).toBe(201);
    expect((await pay(headers, direct.body.followupId, 900)).status).toBe(201);
    expect((await call(headers, 'PATCH', `/api/attendances/${direct.body.id}`, { notes: 'ok' })).status).toBe(200);
    expect((await cancel(headers, direct.body.id)).status).toBe(200);
    expect(await chargesOf(own.tenantId)).toHaveLength(2);
  });

  it('avulso antigo, sem registro, continua funcionando e não é cobrado', async () => {
    const { own, headers, patientId, procedureId } = await scenario('legacy');
    const userId = await userIdOf(headers);
    const id = crypto.randomUUID();
    await getDatabase().insert(attendances).values({ id, tenantId: own.tenantId, patientId, procedureId, procedureName: 'Limpeza de pele', performedByUserId: userId, performedAt: new Date(), durationMinutes: 30, schemaSnapshot: {} });
    expect(await ok(headers, 'GET', `/api/attendances/${id}`)).toMatchObject({ followupId: null, standalone: true });
    await ok(headers, 'PATCH', `/api/attendances/${id}`, { notes: 'retorno em um mês' });
    expect((await report(headers)).receivableCents).toBe(0);
    expect((await ok(headers, 'GET', `/api/finance/commissions/${userId}?month=${thisMonth()}`)).summary).toMatchObject({ attendances: 1, withoutValue: 1 });
    expect((await cancel(headers, id)).status).toBe(200);
    expect(await chargesOf(own.tenantId)).toEqual([]);
  });

  it('radar, painel do dia, histórico e relacionamento leem a cobrança sem tratá-la como acompanhamento', async () => {
    const { headers, patientId, procedureId } = await scenario('readers');
    const attendance = (await record(headers, patientId, procedureId)).body;
    expect((await radar(headers, 'open_balance')).items).toEqual([expect.objectContaining({ followupId: attendance.followupId, offerName: 'Limpeza de pele', valueCents: 900 })]);
    expect((await ok(headers, 'GET', '/api/dashboard/today')).payments).toMatchObject({ receivables: [{ patientId, balanceCents: 900 }], receivableTotalCents: 900 });

    const history = await ok(headers, 'GET', `/api/patients/${patientId}/history`);
    const events = history.events ?? history;
    expect(events.map((event: any) => event.type)).not.toContain('followup');
    expect(events.find((event: any) => event.type === 'attendance').details).toMatchObject({ id: attendance.id, standalone: true });

    const relationship = await ok(headers, 'GET', `/api/patients/${patientId}/relationship`);
    expect(relationship.followups).toEqual([]);
    expect(relationship.totals).toMatchObject({ followups: 0, attendancesPerformed: 1, attendancesContracted: 0, contractedCents: 900, paidCents: 0, pendingCents: 900, dueForPerformedCents: 900 });

    // Retorno vencido: um item por paciente e procedimento, com ou sem cobrança.
    await getDatabase().update(attendances).set({ performedAt: new Date(Date.now() - 90 * 86_400_000) }).where(eq(attendances.id, attendance.id));
    expect((await radar(headers, 'overdue_return')).total).toBe(1);
  });

  it('recepção e profissional: cada um vê só o que já via', async () => {
    const { own, headers, patientId, procedureId } = await scenario('roles');
    const reception = await addIntegrationMember(app, own.tenantId, 'reception', 'Rita Recepção');
    const professional = await addIntegrationMember(app, own.tenantId, 'professional', 'Paula Profissional');
    const appointment = await schedule(headers, patientId, [{ procedureId }]);
    expect((await confirm(professional.headers, appointment.id)).status).toBe(200);
    const [charge] = await chargesOf(own.tenantId);

    const [seenByProfessional] = await ok(professional.headers, 'GET', '/api/followups');
    expect(seenByProfessional.payments).toBeUndefined();
    expect((await pay(professional.headers, charge!.id, 100)).status).toBe(403);
    expect((await call(professional.headers, 'GET', '/api/finance/report?month=2025-03')).status).toBe(403);

    expect((await pay(reception.headers, charge!.id, 400)).status).toBe(201);
    const [seenByReception] = await ok(reception.headers, 'GET', '/api/followups');
    expect(seenByReception).toMatchObject({ offerType: 'procedure', priceCents: 900, payments: [{ amountCents: 400 }], anamneses: [], contracts: [] });
    expect((await call(reception.headers, 'GET', '/api/attendances')).status).toBe(403);
    expect(await attendancesOf(own.tenantId)).toHaveLength(1);
  });
});
