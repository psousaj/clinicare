/** Bloqueios e encaixes na agenda (spec C, ADR 0020). */
import { afterAll, beforeAll, expect, it } from 'bun:test';
import { eq, inArray } from 'drizzle-orm';
import {
  appointmentConfirmations, appointmentItems, appointments, attendances, closeDatabase, followupItems, followups, getDatabase, migrateDatabase,
  patients, procedures, scheduleBlocks,
} from '@clinicare/db';
import { app } from './app';
import { civilDateOf, civilInstant } from './civil-date';
import {
  addIntegrationMember, assertSafeIntegrationDatabase, cleanupIntegrationClinics, grantIntegrationPlan, integration, provisionIntegrationClinic,
} from './integration-support';
import { membersWithHistory } from './team-history';

type Headers_ = Record<string, string>;

const tenantIds: string[] = [];
const db = () => getDatabase();
/** Segunda-feira distante, para os bloqueios ficarem no futuro. */
const MONDAY = '2031-05-12';
const day = (offset: number) => new Date(Date.parse(`${MONDAY}T00:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10);
const at = (date: string, time: string) => civilInstant(date, Number(time.slice(0, 2)) * 60 + Number(time.slice(3))).toISOString();

async function call(headers: Headers_, method: string, path: string, body?: unknown) {
  const response = await app.request(path, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await response.text();
  return { status: response.status, body: (text ? JSON.parse(text) : null) as any, text };
}

/** Uma clínica por teste, para os horários de um não ocuparem a agenda do outro. */
async function setup(label: string) {
  const own = await provisionIntegrationClinic(app, `blocks-${label}`);
  tenantIds.push(own.tenantId);
  const admin = own.headers();
  const procedureId = crypto.randomUUID();
  await db().insert(procedures).values({ id: procedureId, tenantId: own.tenantId, name: 'Peeling sigiloso', durationMinutes: 30, priceCents: 1000, sessionSchema: { type: 'object', properties: {} } });
  const patient = async (name = 'Marieta Vasconcelos') => {
    const created = await call(admin, 'POST', '/api/patients', { fullName: name, phone: `859${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}` });
    expect(created.status).toBe(201);
    return created.body.id as string;
  };
  const patientId = await patient();
  const book = (date: string, from: string, to: string, extra: Record<string, unknown> = {}, headers = admin) => call(headers, 'POST', '/api/appointments', {
    patientId, startsAt: at(date, from), endsAt: at(date, to), items: [{ procedureId }], ...extra,
  });
  const booked = async (date: string, from: string, to: string, extra: Record<string, unknown> = {}) => {
    const response = await book(date, from, to, extra);
    expect([response.status, response.body.code]).toEqual([201, undefined]);
    return response.body as { id: string; fitIn: boolean };
  };
  const move = (id: string, date: string, from: string, to: string, extra: Record<string, unknown> = {}) => call(admin, 'PATCH', `/api/appointments/${id}`, {
    startsAt: at(date, from), endsAt: at(date, to), ...extra,
  });
  const block = async (body: Record<string, unknown>) => {
    const response = await call(admin, 'POST', '/api/schedule-blocks', { title: 'Almoço', startsOn: MONDAY, startMinute: 720, endMinute: 780, ...body });
    expect([response.status, response.body.code]).toEqual([201, undefined]);
    return response.body as { block: { id: string }; affectedAppointments: any[] };
  };
  const member = () => addIntegrationMember(app, own.tenantId, 'professional');
  return { own, admin, patientId, procedureId, patient, book, booked, move, block, member };
}

const stored = async (id: string) => (await db().select().from(appointments).where(eq(appointments.id, id)))[0]!;
const refusal = (response: { status: number; body: any }) => [response.status, response.body.code];
const BLOCKED = [409, 'SCHEDULE_BLOCKED'], OVERLAP = [409, 'SCHEDULE_OVERLAP'];

integration('bloqueios e encaixes na agenda', () => {
  beforeAll(async () => {
    assertSafeIntegrationDatabase();
    await migrateDatabase();
  });

  afterAll(async () => {
    for (const table of [appointmentConfirmations, attendances, appointmentItems, appointments, followupItems, followups, procedures, patients]) {
      await db().delete(table).where(inArray(table.tenantId, tenantIds));
    }
    await cleanupIntegrationClinics(tenantIds);
    await closeDatabase();
  });

  it('o almoço semanal aparece em todas as semanas e bloqueia cada uma', async () => {
    const { admin, block, book, booked } = await setup('weekly');
    const { block: lunch } = await block({ weekdays: [1, 3] });
    const listed = await call(admin, 'GET', `/api/schedule-blocks?from=${day(-7)}&to=${day(27)}`);
    expect(listed.status).toBe(200);
    expect(listed.body.map((row: any) => row.date)).toEqual([0, 2, 7, 9, 14, 16, 21, 23].map(day));
    expect(listed.body[0]).toEqual({
      id: lunch.id, title: 'Almoço', professionalUserId: null, professionalName: null, startsOn: MONDAY, endsOn: null, weekdays: [1, 3],
      startMinute: 720, endMinute: 780, date: MONDAY, startsAt: at(MONDAY, '12:00'), endsAt: at(MONDAY, '13:00'),
    });
    const refused = await book(day(14), '12:30', '13:00');
    expect(refusal(refused)).toEqual(BLOCKED);
    expect(refused.body.error).toBe('Este horário está bloqueado: Almoço.');
    await booked(day(14), '11:30', '12:00');
    await booked(day(14), '13:00', '13:30');
    await booked(day(15), '12:00', '13:00');
    const [row] = await db().select().from(scheduleBlocks).where(eq(scheduleBlocks.id, lunch.id));
    expect(JSON.stringify(row)).not.toContain('Almoço');
  });

  it('dois agendamentos simultâneos no mesmo horário: um grava, o outro recebe 409', async () => {
    const { own, book } = await setup('race');
    for (let round = 0; round < 5; round++) {
      const both = await Promise.all([book(day(round), '09:00', '09:30'), book(day(round), '09:00', '09:30')]);
      expect(both.map((response) => response.status).sort()).toEqual([201, 409]);
      expect(both.find((response) => response.status === 409)!.body.code).toBe('SCHEDULE_OVERLAP');
    }
    const rows = await db().select().from(appointments).where(eq(appointments.tenantId, own.tenantId));
    expect(rows.map((row) => row.fitIn)).toEqual([false, false, false, false, false]);
  });

  it('o bloqueio de um profissional não afeta outro, e o da clínica afeta todos', async () => {
    const { block, book, booked, member } = await setup('who');
    const [one, other] = [await member(), await member()];
    await block({ title: 'Curso', professionalUserId: one.userId });
    const lunch = (professionalUserId: string | null, date: string) => book(date, '12:00', '12:30', { professionalUserId });
    expect(refusal(await lunch(one.userId, MONDAY))).toEqual(BLOCKED);
    expect((await lunch(other.userId, MONDAY)).status).toBe(201);
    expect((await lunch(null, MONDAY)).status).toBe(201);

    await block({ title: 'Dedetização', startsOn: day(1) });
    for (const professionalUserId of [one.userId, other.userId, null]) expect(refusal(await lunch(professionalUserId, day(1)))).toEqual(BLOCKED);
    // Outro agendamento só conflita com o do mesmo profissional; os sem profissional, entre si.
    await booked(day(2), '09:00', '10:00', { professionalUserId: one.userId });
    await booked(day(2), '09:00', '10:00', { professionalUserId: other.userId });
    await booked(day(2), '09:00', '10:00');
    for (const professionalUserId of [one.userId, other.userId, null]) {
      expect(refusal(await book(day(2), '09:30', '10:30', { professionalUserId }))).toEqual(OVERLAP);
    }
    await booked(day(2), '10:00', '10:30', { professionalUserId: one.userId });
  });

  it('encaixe: grava com a marca no horário ocupado, e sem ela no livre; a recusa não diz de quem é', async () => {
    const { admin, book, booked, patient } = await setup('fit-in');
    const first = await booked(MONDAY, '09:00', '10:00', { notes: 'queixa sigilosa', fitIn: true });
    expect([first.fitIn, (await stored(first.id)).fitIn]).toEqual([false, false]);
    const refused = await book(MONDAY, '09:30', '10:30', { patientId: await patient('Outra Pessoa') });
    expect(refusal(refused)).toEqual(OVERLAP);
    expect(refused.body).toEqual({ error: 'Já há outro agendamento neste horário, das 09:00 às 10:00.', code: 'SCHEDULE_OVERLAP' });
    for (const secret of ['Marieta', 'sigilos', first.id]) expect(refused.text).not.toContain(secret);
    expect((await book(MONDAY, '09:30', '10:30', { fitIn: 'true' })).status).toBe(409);
    const squeezed = await booked(MONDAY, '09:30', '10:30', { fitIn: true });
    expect([squeezed.fitIn, (await stored(squeezed.id)).fitIn]).toEqual([true, true]);
    const listed = await call(admin, 'GET', `/api/appointments?from=${at(MONDAY, '00:00')}&to=${at(day(1), '00:00')}`);
    expect(listed.body.map((row: any) => row.fitIn)).toEqual([false, true]);
    // Cancelado não ocupa.
    await booked(day(1), '09:00', '10:00');
    const gone = await booked(day(2), '09:00', '10:00');
    expect((await call(admin, 'POST', `/api/appointments/${gone.id}/cancel`)).status).toBe(200);
    await booked(day(2), '09:00', '10:00');
  });

  it('remarcar confere de novo; editar sem mudar horário nem profissional, não', async () => {
    const { admin, block, booked, move, member } = await setup('move');
    const professional = await member();
    const busy = await booked(MONDAY, '09:00', '10:00', { professionalUserId: professional.userId });
    const moving = await booked(MONDAY, '14:00', '15:00');

    // Trocar o profissional confere o horário na agenda dele.
    const assigned = await booked(MONDAY, '09:00', '10:00');
    expect(refusal(await call(admin, 'PATCH', `/api/appointments/${assigned.id}`, { professionalUserId: professional.userId }))).toEqual(OVERLAP);
    expect((await call(admin, 'PATCH', `/api/appointments/${assigned.id}`, { professionalUserId: professional.userId, fitIn: true })).body).toMatchObject({ fitIn: true });

    // Sobre um bloqueio criado depois, só a mudança de horário ou de profissional é conferida.
    await block({ title: 'Manutenção', startMinute: 840, endMinute: 900 });
    for (const body of [
      { status: 'rescheduled' }, { startsAt: at(MONDAY, '14:00'), endsAt: at(MONDAY, '15:00') }, { professionalUserId: null }, { notes: 'x' },
    ]) {
      expect([body, (await call(admin, 'PATCH', `/api/appointments/${moving.id}`, body)).status]).toEqual([body, 200]);
    }
    expect(refusal(await move(moving.id, MONDAY, '14:00', '15:30'))).toEqual(BLOCKED);
    expect(refusal(await move(moving.id, MONDAY, '14:30', '15:00'))).toEqual(BLOCKED);
    expect((await move(moving.id, MONDAY, '14:30', '15:00', { fitIn: true })).body).toMatchObject({ fitIn: true });

    // Remarcar o encaixe para um horário livre tira a marca; a remarcação continua limpando a chegada.
    await db().update(appointments).set({ arrivedAt: new Date(), arrivedByUserId: professional.userId }).where(eq(appointments.id, moving.id));
    expect((await move(moving.id, MONDAY, '16:00', '17:00')).body).toMatchObject({ fitIn: false, arrivedAt: null });
    expect((await move(moving.id, MONDAY, '16:00', '16:30', { fitIn: true })).body).toMatchObject({ fitIn: false });
    // O próprio horário não conta contra si.
    expect((await move(busy.id, MONDAY, '09:00', '09:45', { fitIn: false })).status).toBe(409);
    expect((await move(moving.id, MONDAY, '16:00', '17:00')).status).toBe(200);
  });

  it('criar o bloqueio sobre agendamentos é permitido: lista os afetados e não cancela nada', async () => {
    const { own, admin, patientId, block, booked, member } = await setup('affected');
    const professional = await member();
    const inside = await booked(MONDAY, '12:00', '12:30', { professionalUserId: professional.userId });
    const unassigned = await booked(MONDAY, '12:30', '13:00');
    await booked(MONDAY, '13:00', '13:30');
    const cancelled = await booked(day(7), '12:00', '12:30');
    await call(admin, 'POST', `/api/appointments/${cancelled.id}/cancel`);

    const clinic = await block({ weekdays: [1] });
    expect(clinic.affectedAppointments.map((row: any) => row.id)).toEqual([inside.id, unassigned.id]);
    expect(clinic.affectedAppointments[0]).toEqual({
      id: inside.id, patientId, patientName: 'Marieta Vasconcelos', professionalUserId: professional.userId, professionalName: 'Integration professional',
      startsAt: at(MONDAY, '12:00'), endsAt: at(MONDAY, '12:30'),
    });
    const replaced = await call(admin, 'PUT', `/api/schedule-blocks/${clinic.block.id}`, { title: 'Só de Paula', professionalUserId: professional.userId, startsOn: MONDAY, startMinute: 720, endMinute: 780 });
    expect([replaced.status, replaced.body.block.title, replaced.body.block.endsOn, replaced.body.affectedAppointments.map((row: any) => row.id)]).toEqual([200, 'Só de Paula', MONDAY, [inside.id]]);
    expect((await db().select().from(appointments).where(eq(appointments.tenantId, own.tenantId))).map((row) => [row.status, row.fitIn]).filter(([status]) => status !== 'cancelled'))
      .toEqual([['planned', false], ['planned', false], ['planned', false]]);
  });

  it('agendamentos sobrepostos que já existiam continuam abrindo e podendo ser concluídos', async () => {
    const { own, admin, block, patientId, procedureId } = await setup('legacy');
    // Como os de antes da 2.1: gravados sobrepostos e sem a marca.
    const startsAt = new Date(Date.now() - 3_600_000), endsAt = new Date(Date.now() - 1_800_000);
    const ids = [crypto.randomUUID(), crypto.randomUUID()];
    for (const id of ids) {
      await db().insert(appointments).values({ id, tenantId: own.tenantId, patientId, startsAt, endsAt });
      await db().insert(appointmentItems).values({ tenantId: own.tenantId, appointmentId: id, procedureId, procedureName: 'Peeling sigiloso', minutesEach: 30 });
    }
    await block({ startsOn: civilDateOf(startsAt), startMinute: 0, endMinute: 1440 });
    const listed = await call(admin, 'GET', `/api/appointments?from=${new Date(startsAt.getTime() - 1000).toISOString()}&to=${endsAt.toISOString()}`);
    expect(listed.body.map((row: any) => row.id).sort()).toEqual([...ids].sort());
    expect((await call(admin, 'POST', `/api/appointments/${ids[0]}/confirm`)).status).toBe(200);
    expect((await call(admin, 'POST', `/api/appointments/${ids[1]}/no-show`, { reason: 'não veio' })).status).toBe(200);
    expect((await stored(ids[0]!)).status).toBe('confirmed');
  });

  it('a recepção bloqueia e edita; o painel e a recepção mostram o encaixe', async () => {
    const { own, booked } = await setup('desk');
    // Outra pessoa na equipe exige o plano com acessos separados.
    await grantIntegrationPlan(own.tenantId, 'standard');
    const reception = await addIntegrationMember(app, own.tenantId, 'reception');
    const today = civilDateOf(new Date());
    await booked(today, '00:00', '00:30');
    const squeezed = await booked(today, '00:00', '00:30', { fitIn: true });
    const queue = await call(reception.headers, 'GET', '/api/reception/today');
    expect(queue.body.appointments.find((row: any) => row.id === squeezed.id)).toMatchObject({ fitIn: true });
    const panel = await call(reception.headers, 'GET', '/api/dashboard/today');
    expect(panel.body.agenda.find((row: any) => row.appointmentId === squeezed.id)).toMatchObject({ fitIn: true });

    const created = await call(reception.headers, 'POST', '/api/schedule-blocks', { title: 'Reunião', startsOn: MONDAY, startMinute: 480, endMinute: 540 });
    expect(created.status).toBe(201);
    expect((await call(reception.headers, 'DELETE', `/api/schedule-blocks/${created.body.block.id}`)).body).toEqual({ deleted: true });
    expect((await call(reception.headers, 'GET', `/api/schedule-blocks?from=${MONDAY}&to=${MONDAY}`)).body).toEqual([]);
  });

  it('valida o período e o corpo, e não alcança o bloqueio de outra clínica', async () => {
    const { admin, block } = await setup('guard');
    const other = await setup('guard-other');
    const { block: own } = await block({});
    const range = (from: string, to: string) => call(admin, 'GET', `/api/schedule-blocks?from=${from}&to=${to}`);
    expect((await range(MONDAY, day(61))).status).toBe(200);
    expect(refusal(await range(MONDAY, day(62)))).toEqual([400, 'PERIOD_INVALID']);
    expect(refusal(await range(day(1), MONDAY))).toEqual([400, 'PERIOD_INVALID']);
    expect(refusal(await call(admin, 'GET', '/api/schedule-blocks'))).toEqual([400, 'DATE_INVALID']);
    const bad = await call(admin, 'POST', '/api/schedule-blocks', { title: '', startsOn: MONDAY, startMinute: 10, endMinute: 5 });
    expect([refusal(bad), Object.keys(bad.body.fields)]).toEqual([[400, 'SCHEDULE_BLOCK_INVALID'], ['title', 'endMinute']]);
    const body = { title: 'Invasão', startsOn: MONDAY, startMinute: 0, endMinute: 60 };
    expect(refusal(await call(admin, 'POST', '/api/schedule-blocks', { ...body, professionalUserId: 'ninguem' }))).toEqual([400, 'PROFESSIONAL_UNAVAILABLE']);
    for (const id of [own.id, crypto.randomUUID(), 'nao-e-uuid']) {
      expect((await call(other.admin, 'PUT', `/api/schedule-blocks/${id}`, body)).status).toBe(404);
      expect((await call(other.admin, 'DELETE', `/api/schedule-blocks/${id}`)).status).toBe(404);
    }
    expect((await call(other.admin, 'GET', `/api/schedule-blocks?from=${MONDAY}&to=${MONDAY}`)).body).toEqual([]);
    await other.booked(MONDAY, '12:00', '12:30');
  });

  it('o bloqueio de quem saiu da equipe continua valendo e pode ser ajustado; a pessoa não é apagada', async () => {
    const { own, admin, block, book, booked, member } = await setup('gone');
    const professional = await member();
    const before = await booked(day(1), '12:00', '12:30', { professionalUserId: professional.userId });
    const { block: created } = await block({ title: 'Férias', professionalUserId: professional.userId });
    expect((await membersWithHistory(db(), own.tenantId, [professional.userId])).has(professional.userId)).toBe(true);
    expect((await call(admin, 'PATCH', `/api/team/members/${professional.userId}`, { active: false })).status).toBe(200);

    const listed = await call(admin, 'GET', `/api/schedule-blocks?from=${MONDAY}&to=${MONDAY}`);
    expect(listed.body.map((row: any) => [row.title, row.professionalName])).toEqual([['Férias', 'Integration professional']]);
    // Continua na agenda dele: remarcar um agendamento antigo para cima do bloqueio avisa.
    expect(refusal(await call(admin, 'PATCH', `/api/appointments/${before.id}`, { startsAt: at(MONDAY, '12:00'), endsAt: at(MONDAY, '12:30') }))).toEqual(BLOCKED);
    expect((await book(MONDAY, '12:00', '12:30')).status).toBe(201);
    const kept = { title: 'Férias', professionalUserId: professional.userId, startsOn: MONDAY, startMinute: 600, endMinute: 660 };
    expect((await call(admin, 'PUT', `/api/schedule-blocks/${created.id}`, kept)).status).toBe(200);
    expect((await call(admin, 'DELETE', `/api/schedule-blocks/${created.id}`)).status).toBe(200);
  });

  it('criar, remarcar, cancelar, registrar chegada e concluir ao mesmo tempo não trava o banco', async () => {
    const { admin, book, booked } = await setup('locks');
    const today = civilDateOf(new Date());
    for (let round = 0; round < 4; round++) {
      const [moving, cancelling, arriving] = [
        await booked(day(round), '08:00', '08:30'), await booked(day(round), '09:00', '09:30'), await booked(today, `0${round}:00`, `0${round}:30`),
      ];
      const results = await Promise.all([
        book(day(round), '10:00', '10:30'),
        call(admin, 'PATCH', `/api/appointments/${moving.id}`, { startsAt: at(day(round), '11:00'), endsAt: at(day(round), '11:30') }),
        call(admin, 'POST', `/api/appointments/${cancelling.id}/cancel`),
        call(admin, 'POST', `/api/appointments/${arriving.id}/arrival`),
        call(admin, 'POST', `/api/appointments/${arriving.id}/confirm`),
        call(admin, 'POST', '/api/schedule-blocks', { title: 'Pausa', startsOn: day(round), startMinute: 900, endMinute: 960 }),
      ]);
      // A chegada perde a corrida para a conclusão sem erro de servidor.
      expect(results.filter((response) => response.status >= 500)).toEqual([]);
      expect([results[0]!.status, results[1]!.status, results[2]!.status, results[4]!.status, results[5]!.status]).toEqual([201, 200, 200, 200, 201]);
    }
  }, 30_000);
});
