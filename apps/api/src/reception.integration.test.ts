import { afterAll, beforeAll, expect, it } from 'bun:test';
import { eq, inArray } from 'drizzle-orm';
import PizZip from 'pizzip';
import {
  appointmentConfirmations, appointmentItems, appointments, attendances, authUsers, closeDatabase, followupItems, followups,
  getDatabase, migrateDatabase, patients, payments, procedures,
} from '@clinicare/db';
import { app } from './app';
import { civilDateOf, civilDayStart, nextCivilDate } from './civil-date';
import {
  addIntegrationMember, assertSafeIntegrationDatabase, cleanupIntegrationClinics, grantIntegrationPlan, integration,
  provisionIntegrationClinic, type IntegrationClinic,
} from './integration-support';

type Headers_ = Record<string, string>;

const tenantIds: string[] = [];
const db = () => getDatabase();

async function call(headers: Headers_, method: string, path: string, body?: unknown) {
  const response = await app.request(path, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await response.text();
  return { status: response.status, body: text.startsWith('{') || text.startsWith('[') ? JSON.parse(text) : text };
}

async function ok(headers: Headers_, method: string, path: string, body?: unknown) {
  const response = await call(headers, method, path, body);
  if (response.status >= 300) throw new Error(`${method} ${path}: ${response.status} ${JSON.stringify(response.body)}`);
  return response.body;
}

/** A clínica com um administrador, uma pessoa na recepção e um profissional. */
async function clinic(label: string) {
  const own = await provisionIntegrationClinic(app, `reception-${label}`);
  tenantIds.push(own.tenantId);
  await grantIntegrationPlan(own.tenantId, 'pro');
  const adminId = (await ok(own.headers(), 'GET', '/api/auth/me')).user.id as string;
  const desk = await addIntegrationMember(app, own.tenantId, 'reception', 'Rita Recepção');
  const professional = await addIntegrationMember(app, own.tenantId, 'professional', 'Paulo Profissional');
  return { own, admin: own.headers(), adminId, desk, professional };
}

const today = () => civilDateOf(new Date());
/** Um instante de hoje, em horas e minutos desde a virada do dia da clínica. */
const todayAt = (hours: number, minutes = 0) => new Date(civilDayStart(today()).getTime() + (hours * 60 + minutes) * 60_000);

async function newPatient(tenantId: string, fullName: string) {
  const id = crypto.randomUUID();
  await db().insert(patients).values({ id, tenantId, fullName });
  return id;
}

async function newProcedure(tenantId: string, priceCents = 10_000) {
  const id = crypto.randomUUID();
  await db().insert(procedures).values({ id, tenantId, name: `Procedimento ${id.slice(0, 8)}`, durationMinutes: 30, priceCents, sessionSchema: { type: 'object', properties: {} } });
  return id;
}

async function appointmentAt(tenantId: string, patientId: string, startsAt: Date, data: Partial<typeof appointments.$inferInsert> = {}) {
  const id = crypto.randomUUID();
  await db().insert(appointments).values({ id, tenantId, patientId, startsAt, endsAt: new Date(startsAt.getTime() + 60_000), ...data });
  return id;
}

async function charge(tenantId: string, patientId: string, priceCents: number) {
  const id = crypto.randomUUID();
  await db().insert(followups).values({ id, tenantId, patientId, offerType: 'combo', offerId: crypto.randomUUID(), offerNameSnapshot: 'Pacote', priceCents, status: 'active' });
  return id;
}

const pay = (headers: Headers_, followupId: string, amountCents: number, method: string, extra: Record<string, unknown> = {}) =>
  call(headers, 'POST', '/api/payments', { followupId, amountCents, method, idempotencyKey: crypto.randomUUID(), ...extra });
const arrive = (headers: Headers_, id: string) => call(headers, 'POST', `/api/appointments/${id}/arrival`);
const undo = (headers: Headers_, id: string) => call(headers, 'DELETE', `/api/appointments/${id}/arrival`);
const stored = async (id: string) => (await db().select().from(appointments).where(eq(appointments.id, id)))[0]!;
const paymentRow = async (id: string) => (await db().select().from(payments).where(eq(payments.id, id)))[0]!;
const none = { cash: 0, pix: 0, credit_card: 0, debit_card: 0 };
const sum = (byMethod: Record<string, number>) => Object.values(byMethod).reduce((total, cents) => total + cents, 0);

integration('recepção e caixa do dia com PostgreSQL', () => {
  beforeAll(async () => {
    assertSafeIntegrationDatabase();
    await migrateDatabase();
  });

  afterAll(async () => {
    for (const table of [payments, appointmentConfirmations, appointmentItems, attendances, appointments, followupItems, followups, procedures, patients]) {
      await db().delete(table).where(inArray(table.tenantId, tenantIds));
    }
    await cleanupIntegrationClinics(tenantIds);
    await closeDatabase();
  });

  it('duas chegadas simultâneas gravam um só horário, e repetir não o muda', async () => {
    const { own, admin, desk, professional, adminId } = await clinic('arrival');
    const patientId = await newPatient(own.tenantId, 'Clara Chegada');
    for (let round = 0; round < 5; round++) {
      const id = await appointmentAt(own.tenantId, patientId, todayAt(9, round));
      const [one, other] = await Promise.all([arrive(desk.headers, id), arrive(admin, id)]);
      expect([one.status, other.status]).toEqual([200, 200]);
      expect(one.body).toEqual(other.body);
      const row = await stored(id);
      expect(row.arrivedAt!.toISOString()).toBe(one.body.arrivedAt);
      expect([desk.userId, adminId]).toContain(row.arrivedByUserId!);
      // Quem repete não toma a autoria.
      expect((await arrive(professional.headers, id)).body).toEqual(one.body);
      expect((await stored(id)).arrivedByUserId).toBe(row.arrivedByUserId);
    }
  });

  it('só aceita a chegada de um agendamento de hoje que ainda vai ser atendido', async () => {
    const { own, admin } = await clinic('allowed');
    const other = await clinic('allowed-other');
    const patientId = await newPatient(own.tenantId, 'Nora Negada');
    const refused = [
      await appointmentAt(own.tenantId, patientId, new Date(civilDayStart(today()).getTime() - 1)),
      await appointmentAt(own.tenantId, patientId, civilDayStart(nextCivilDate(today()))),
      await appointmentAt(own.tenantId, patientId, todayAt(9), { status: 'cancelled' }),
      await appointmentAt(own.tenantId, patientId, todayAt(10), { status: 'no_show', noShowReason: 'faltou' }),
      await appointmentAt(own.tenantId, patientId, todayAt(11), { status: 'confirmed' }),
    ];
    for (const id of refused) {
      expect(await arrive(admin, id)).toMatchObject({ status: 409, body: { code: 'ARRIVAL_NOT_ALLOWED' } });
      expect((await stored(id)).arrivedAt).toBeNull();
    }
    for (const id of [await appointmentAt(own.tenantId, patientId, civilDayStart(today())), await appointmentAt(own.tenantId, patientId, todayAt(23, 59), { status: 'rescheduled' })]) {
      expect((await arrive(admin, id)).status).toBe(200);
    }
    const open = await appointmentAt(own.tenantId, patientId, todayAt(12));
    const deleted = await appointmentAt(own.tenantId, patientId, todayAt(13), { deletedAt: new Date() });
    for (const [headers, id] of [[other.admin, open], [admin, deleted], [admin, crypto.randomUUID()], [admin, 'nao-e-uuid']] as const) {
      expect((await arrive(headers, id)).status).toBe(404);
      expect((await undo(headers, id)).status).toBe(404);
    }
    await db().update(patients).set({ deletedAt: new Date() }).where(eq(patients.id, patientId));
    for (const method of [arrive, undo]) expect(await method(admin, open)).toMatchObject({ status: 409, body: { code: 'PATIENT_ARCHIVED' } });
    expect((await stored(open)).arrivedAt).toBeNull();
  });

  it('remarcar limpa a chegada, a falta exige desfazê-la e o atendido não a desfaz', async () => {
    const { own, admin, desk } = await clinic('changes');
    const patientId = await newPatient(own.tenantId, 'Rosa Remarca');
    const moved = await appointmentAt(own.tenantId, patientId, todayAt(9));
    await ok(desk.headers, 'POST', `/api/appointments/${moved}/arrival`);
    await ok(desk.headers, 'PATCH', `/api/appointments/${moved}`, { professionalUserId: null });
    expect((await stored(moved)).arrivedAt).not.toBeNull();
    const patched = await ok(desk.headers, 'PATCH', `/api/appointments/${moved}`, { startsAt: todayAt(15), endsAt: todayAt(16), status: 'rescheduled' });
    expect(patched.arrivedAt).toBeNull();
    expect(await stored(moved)).toMatchObject({ arrivedAt: null, arrivedByUserId: null });

    // Terminou à 00h01: já pode virar falta.
    const missed = await appointmentAt(own.tenantId, patientId, todayAt(0));
    await ok(desk.headers, 'POST', `/api/appointments/${missed}/arrival`);
    const noShow = () => call(desk.headers, 'POST', `/api/appointments/${missed}/no-show`, { reason: 'não veio' });
    expect(await noShow()).toMatchObject({ status: 409, body: { code: 'ARRIVAL_REGISTERED' } });
    expect((await stored(missed)).status).toBe('planned');
    expect(await undo(desk.headers, missed)).toMatchObject({ status: 200, body: { id: missed, arrivedAt: null } });
    expect((await undo(desk.headers, missed)).status).toBe(200);
    expect(await stored(missed)).toMatchObject({ arrivedAt: null, arrivedByUserId: null });
    expect((await noShow()).status).toBe(200);

    const procedureId = await newProcedure(own.tenantId);
    const attended = (await ok(admin, 'POST', '/api/appointments', { patientId, startsAt: todayAt(10), endsAt: todayAt(11), items: [{ procedureId }] })).id as string;
    await ok(admin, 'POST', `/api/appointments/${attended}/arrival`);
    await ok(admin, 'POST', `/api/appointments/${attended}/attendance`, {});
    expect(await undo(admin, attended)).toMatchObject({ status: 409, body: { code: 'ARRIVAL_NOT_ALLOWED' } });
    expect((await stored(attended)).arrivedAt).not.toBeNull();
  });

  it('a fila de hoje entrega o saldo só a quem recebe pagamentos', async () => {
    const { own, admin, desk, professional } = await clinic('queue');
    const other = await clinic('queue-other');
    const owes = await newPatient(own.tenantId, 'Dora Deve');
    const archived = await newPatient(own.tenantId, 'Ari Arquivado');
    const first = await charge(own.tenantId, owes, 30_000);
    await charge(own.tenantId, owes, 5_000);
    await ok(admin, 'POST', '/api/payments', { followupId: first, amountCents: 12_000, method: 'pix' });
    const procedureId = await newProcedure(own.tenantId);
    const standalone = (await ok(admin, 'POST', '/api/appointments', {
      patientId: owes, startsAt: todayAt(14), endsAt: todayAt(15), items: [{ procedureId }], professionalUserId: professional.userId,
    })).id as string;
    const cancelled = await appointmentAt(own.tenantId, owes, todayAt(8), { status: 'cancelled' });
    await appointmentAt(own.tenantId, owes, civilDayStart(nextCivilDate(today())));
    await appointmentAt(own.tenantId, archived, todayAt(9));
    await db().update(patients).set({ deletedAt: new Date() }).where(eq(patients.id, archived));
    await ok(desk.headers, 'POST', `/api/appointments/${standalone}/arrival`);

    const base = { patient: { id: owes, name: 'Dora Deve' }, professional: null, arrivedAt: null, fitIn: false };
    for (const headers of [admin, desk.headers]) {
      expect(await ok(headers, 'GET', '/api/reception/today')).toEqual({
        date: today(),
        appointments: [
          { ...base, id: cancelled, startsAt: todayAt(8).toISOString(), status: 'cancelled', openBalanceCents: 23_000, chargeOnAttendance: false },
          {
            ...base, id: standalone, startsAt: todayAt(14).toISOString(), status: 'planned', openBalanceCents: 23_000, chargeOnAttendance: true,
            professional: { userId: professional.userId, name: 'Paulo Profissional' }, arrivedAt: expect.any(String),
          },
        ],
      });
    }
    const queue = await ok(professional.headers, 'GET', '/api/reception/today');
    expect(queue.appointments).toHaveLength(2);
    for (const entry of queue.appointments) expect(Object.keys(entry).sort()).toEqual(['arrivedAt', 'fitIn', 'id', 'patient', 'professional', 'startsAt', 'status']);
    expect((await ok(other.admin, 'GET', '/api/reception/today')).appointments).toEqual([]);
  });

  it('cada um vê no caixa o que registrou; finance vê tudo, por forma e por pessoa', async () => {
    const { own, admin, adminId, desk, professional } = await clinic('cash');
    const other = await clinic('cash-other');
    const patientId = await newPatient(own.tenantId, 'Caio Caixa');
    const followupId = await charge(own.tenantId, patientId, 100_000);
    const cashOf = (headers: Headers_, date?: string) => ok(headers, 'GET', `/api/reception/cash${date ? `?date=${date}` : ''}`);

    const byAdmin = (await pay(admin, followupId, 10_000, 'cash')).body.id as string;
    await ok(desk.headers, 'POST', '/api/payments', { followupId, amountCents: 700, method: 'pix' });
    await ok(desk.headers, 'POST', '/api/payments', { followupId, amountCents: 800, method: 'credit_card', installments: 3 });
    await ok(desk.headers, 'POST', '/api/payments', { followupId, amountCents: 900, method: 'debit_card' });
    const removed = (await pay(desk.headers, followupId, 5_000, 'cash')).body.id as string;
    await ok(desk.headers, 'DELETE', `/api/payments/${removed}`, { reason: 'lançado em dobro' });
    // Anterior à autoria: sem registro de quem recebeu.
    await db().insert(payments).values({ tenantId: own.tenantId, followupId, amountCents: 300, method: 'pix' });

    expect(await paymentRow(byAdmin)).toMatchObject({ recordedByUserId: adminId, deletedByUserId: null });
    expect(await paymentRow(removed)).toMatchObject({ recordedByUserId: desk.userId, deletedByUserId: desk.userId });
    // Quem recebeu não se reescreve.
    const rewritten = await db().update(payments).set({ recordedByUserId: desk.userId }).where(eq(payments.id, byAdmin))
      .then(() => null, (error: { cause?: { code?: string } }) => error.cause?.code);
    expect(rewritten).toBe('55000');

    const mine = { ...none, pix: 700, credit_card: 800, debit_card: 900 };
    expect(await cashOf(desk.headers)).toEqual({ date: today(), scope: 'own', byMethod: mine, totalCents: 2_400 });
    const all = await cashOf(admin);
    expect(all).toEqual({
      date: today(), scope: 'clinic', byMethod: { ...mine, cash: 10_000, pix: 1_000 }, totalCents: 12_700,
      byPerson: [
        { userId: adminId, name: 'Integration Administrator', byMethod: { ...none, cash: 10_000 }, totalCents: 10_000 },
        { userId: desk.userId, name: 'Rita Recepção', byMethod: mine, totalCents: 2_400 },
        { userId: null, name: null, byMethod: { ...none, pix: 300 }, totalCents: 300 },
      ],
    });
    expect(sum(all.byMethod)).toBe(all.totalCents);
    expect(all.byPerson.reduce((total: number, person: any) => total + person.totalCents, 0)).toBe(all.totalCents);
    expect(await cashOf(other.admin)).toEqual({ date: today(), scope: 'clinic', byMethod: none, totalCents: 0, byPerson: [] });
    expect(await cashOf(other.desk.headers)).toEqual({ date: today(), scope: 'own', byMethod: none, totalCents: 0 });
    expect((await call(professional.headers, 'GET', '/api/reception/cash')).status).toBe(403);
    for (const date of ['', '2026-02-30', '10/03/2026']) {
      expect(await call(admin, 'GET', `/api/reception/cash?date=${date}`)).toMatchObject({ status: 400, body: { code: 'DATE_INVALID' } });
    }
  });

  it('o caixa usa o dia civil no fuso da clínica', async () => {
    const { own, admin } = await clinic('civil-day');
    const patientId = await newPatient(own.tenantId, 'Davi Data');
    const followupId = await charge(own.tenantId, patientId, 100_000);
    const start = civilDayStart('2026-03-10').getTime(), end = civilDayStart('2026-03-11').getTime();
    // Cada centavo marca um instante: a soma diz quais entraram.
    for (const [instant, amountCents] of [[start - 1, 1], [start, 2], [end - 1, 4], [end, 8]] as const) {
      await ok(admin, 'POST', '/api/payments', { followupId, amountCents, method: 'cash', receivedAt: new Date(instant).toISOString() });
    }
    expect(await ok(admin, 'GET', '/api/reception/cash?date=2026-03-10')).toMatchObject({ date: '2026-03-10', totalCents: 6 });
    expect(await ok(admin, 'GET', '/api/reception/cash?date=2026-03-09')).toMatchObject({ totalCents: 1 });
    expect(await ok(admin, 'GET', '/api/reception/cash?date=2026-03-11')).toMatchObject({ totalCents: 8 });
  });

  it('débito é sempre em uma parcela e sai no recibo e na exportação', async () => {
    const { own, admin } = await clinic('debit');
    const patientId = await newPatient(own.tenantId, 'Bia Débito');
    const followupId = await charge(own.tenantId, patientId, 20_000);
    expect(await pay(admin, followupId, 1_000, 'debit_card', { installments: 2 })).toMatchObject({ status: 400 });
    expect(await pay(admin, followupId, 1_000, 'boleto')).toMatchObject({ status: 400 });
    const violated = await db().insert(payments).values({ tenantId: own.tenantId, followupId, amountCents: 1, method: 'debit_card', installments: 2 })
      .then(() => null, (error: { cause?: { constraint?: string } }) => error.cause?.constraint);
    expect(violated).toBe('payments_debit_single_installment');
    const paid = await pay(admin, followupId, 1_500, 'debit_card');
    expect(paid).toMatchObject({ status: 201, body: { method: 'debit_card', installments: 1 } });
    expect(await ok(admin, 'GET', `/api/payments/${paid.body.id}/receipt`)).toMatchObject({ method: 'debit_card', installments: 1, amountCents: 1_500 });

    const arrival = await appointmentAt(own.tenantId, patientId, todayAt(9));
    await ok(admin, 'POST', `/api/appointments/${arrival}/arrival`);
    const response = await app.request(`/api/patients/${patientId}/export`, { headers: admin });
    expect(response.status).toBe(200);
    const data = JSON.parse(new PizZip(new Uint8Array(await response.arrayBuffer())).files['dados.json']!.asText());
    expect(data.pagamentos).toMatchObject([{ forma: 'cartão de débito', parcelas: 1 }]);
    expect(data.agendamentos).toMatchObject([{ chegadaEm: (await stored(arrival)).arrivedAt!.toISOString() }]);
  });

  it('quem registrou chegada, pagamento ou exclusão tem histórico e não é removido da equipe', async () => {
    const { own, admin } = await clinic('history');
    const patientId = await newPatient(own.tenantId, 'Hugo Histórico');
    const followupId = await charge(own.tenantId, patientId, 20_000);
    const appointmentId = await appointmentAt(own.tenantId, patientId, todayAt(9));
    const [arrived, recorded, deleted, idle] = await Promise.all(['Ana', 'Beto', 'Cida', 'Edu'].map((name) => addIntegrationMember(app, own.tenantId, 'reception', name)));
    await ok(arrived!.headers, 'POST', `/api/appointments/${appointmentId}/arrival`);
    await ok(recorded!.headers, 'POST', '/api/payments', { followupId, amountCents: 100, method: 'cash' });
    const paymentId = (await pay(admin, followupId, 200, 'cash')).body.id as string;
    await ok(deleted!.headers, 'DELETE', `/api/payments/${paymentId}`, { reason: 'engano' });
    for (const member of [arrived!, recorded!, deleted!, idle!]) await db().update(authUsers).set({ emailVerified: false }).where(eq(authUsers.id, member.userId));
    for (const member of [arrived!, recorded!, deleted!]) {
      expect(await call(admin, 'DELETE', `/api/team/members/${member.userId}`)).toMatchObject({ status: 409, body: { code: 'TEAM_MEMBER_HAS_HISTORY' } });
    }
    expect((await call(admin, 'DELETE', `/api/team/members/${idle!.userId}`)).status).toBe(200);
  });
});
