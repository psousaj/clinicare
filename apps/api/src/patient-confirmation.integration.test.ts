import { LEGAL_VERSION } from '@clinicare/config/legal';
import { afterAll, beforeAll, expect, it } from 'bun:test';
import { createHash } from 'node:crypto';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { DEFAULT_MESSAGE_TEMPLATES } from '@clinicare/config/whatsapp';
import {
  appointmentConfirmations, appointmentItems, appointments, attendances, clinicSubscriptions, closeDatabase, followupItems, followups, getDatabase,
  migrateDatabase, patients, procedures, tenants, userTenantMemberships, publicConsents,
} from '@clinicare/db';
import { app } from './app';
import { confirmationDay, confirmPresence, createConfirmationLink, listTomorrowConfirmations, readConfirmation, revokeAppointmentConfirmation } from './appointment-confirmations';
import { civilDateOf, nextCivilDate } from './civil-date';
import {
  addIntegrationMember, assertSafeIntegrationDatabase, cleanupIntegrationClinics, grantIntegrationPlan, integration,
  provisionIntegrationClinic, type IntegrationClinic,
} from './integration-support';

type Headers_ = Record<string, string>;

const tenantIds: string[] = [];
const previousTimeZone = process.env.CLINIC_TIME_ZONE;
let ipCounter = 0;
/** Cada chamada pública vem de um IP, para o limite por IP não interferir nos outros testes. */
const nextIp = () => `203.0.${Math.floor(++ipCounter / 250)}.${(ipCounter % 250) + 1}`;

async function call(headers: Headers_ | null, method: string, path: string, body?: unknown) {
  const response = await app.request(path, {
    method,
    headers: { 'content-type': 'application/json', 'x-forwarded-for': nextIp(), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  return { status: response.status, body: text.startsWith('{') || text.startsWith('[') ? JSON.parse(text) : null, cache: response.headers.get('cache-control') };
}

const at = (date: string, time: string) => new Date(`${date}T${time}:00-03:00`);
const tomorrow = () => nextCivilDate(civilDateOf(new Date()));

async function clinic(label: string, plan: 'standard' | 'pro' | null = 'standard') {
  const created = await provisionIntegrationClinic(app, `confirmation-${label}`);
  tenantIds.push(created.tenantId);
  if (plan) await grantIntegrationPlan(created.tenantId, plan);
  return created;
}

async function appointmentFor(admin: IntegrationClinic, startsAt: Date, extra: Record<string, unknown> = {}) {
  const procedureId = crypto.randomUUID();
  await getDatabase().insert(procedures).values({ id: procedureId, tenantId: admin.tenantId, name: 'Peeling sigiloso', durationMinutes: 30, priceCents: 1000, sessionSchema: { type: 'object', properties: {} } });
  const patient = await call(admin.headers(), 'POST', '/api/patients', { fullName: '  Marieta Vasconcelos Prado', phone: `859${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}` });
  expect(patient.status).toBe(201);
  const created = await call(admin.headers(), 'POST', '/api/appointments', {
    patientId: patient.body.id, startsAt: startsAt.toISOString(), endsAt: new Date(startsAt.getTime() + 3_600_000).toISOString(), items: [{ procedureId }], ...extra,
  });
  expect(created.status).toBe(201);
  return { id: created.body.id as string, patientId: patient.body.id as string, phone: patient.body.phone as string, procedureId };
}

const linkPath = (id: string) => `/api/appointments/${id}/confirmation-link`;
const publicPath = (token: string) => `/public/appointment-confirmations/${token}`;
async function newToken(admin: IntegrationClinic, appointmentId: string) {
  const created = await call(admin.headers(), 'POST', linkPath(appointmentId));
  expect(created).toMatchObject({ status: 201, cache: 'no-store' });
  return created.body.url.match(/\/confirmar\/([A-Za-z0-9_-]{43})$/)![1] as string;
}
const confirm = (token: string) => call(null, 'POST', `${publicPath(token)}/confirm`, { consent: true, consentVersion: LEGAL_VERSION });
const rows = (appointmentId: string) => getDatabase().select().from(appointmentConfirmations).where(eq(appointmentConfirmations.appointmentId, appointmentId));
const listed = async (admin: IntegrationClinic, appointmentId: string) =>
  (await call(admin.headers(), 'GET', `/api/appointments?from=${new Date(Date.now() - 86_400_000 * 2).toISOString()}&to=${new Date(Date.now() + 86_400_000 * 10).toISOString()}`))
    .body.find((row: any) => row.id === appointmentId);

/** Simula a passagem do tempo: o horário e o link gerado para ele ficam no passado. */
async function moveToPast(appointmentId: string) {
  const startsAt = new Date(Date.now() - 7_200_000);
  await getDatabase().update(appointments).set({ startsAt, endsAt: new Date(startsAt.getTime() + 3_600_000) }).where(eq(appointments.id, appointmentId));
  await getDatabase().update(appointmentConfirmations).set({ expiresAt: startsAt }).where(eq(appointmentConfirmations.appointmentId, appointmentId));
}

integration('mensagens e confirmação pelo paciente com PostgreSQL', () => {
  let main: IntegrationClinic;
  let other: IntegrationClinic;
  let free: IntegrationClinic;
  let reception: Awaited<ReturnType<typeof addIntegrationMember>>;
  let professional: Awaited<ReturnType<typeof addIntegrationMember>>;

  beforeAll(async () => {
    assertSafeIntegrationDatabase();
    process.env.CLINIC_TIME_ZONE = 'America/Sao_Paulo';
    await migrateDatabase();
    main = await clinic('main');
    other = await clinic('other');
    free = await clinic('free', null);
    reception = await addIntegrationMember(app, main.tenantId, 'reception');
    professional = await addIntegrationMember(app, main.tenantId, 'professional', 'Dra. Jurema');
  });

  afterAll(async () => {
    if (previousTimeZone === undefined) delete process.env.CLINIC_TIME_ZONE; else process.env.CLINIC_TIME_ZONE = previousTimeZone;
    for (const table of [publicConsents, appointmentConfirmations, attendances, appointmentItems, appointments, followupItems, followups, procedures, patients]) {
      await getDatabase().delete(table).where(inArray(table.tenantId, tenantIds));
    }
    await cleanupIntegrationClinics(tenantIds);
    await closeDatabase();
  });

  it('deixa quem usa a agenda ler os modelos e só a gestão mudar, com o padrão fora do plano', async () => {
    const path = '/api/message-templates';
    for (const headers of [main.headers(), reception.headers, professional.headers]) {
      const list = await call(headers, 'GET', path);
      expect(list).toMatchObject({ status: 200, body: { customizable: true, maxLength: 1000 } });
      expect(list.body.templates.map((row: any) => [row.kind, row.body, row.custom])).toEqual(Object.entries(DEFAULT_MESSAGE_TEMPLATES).map(([kind, body]) => [kind, body, false]));
    }
    const text = 'Oi {paciente}, confirme: {link}';
    for (const headers of [reception.headers, professional.headers]) {
      expect((await call(headers, 'PUT', `${path}/confirmation`, { body: text })).status).toBe(403);
      expect((await call(headers, 'DELETE', `${path}/confirmation`)).status).toBe(403);
    }
    expect(await call(main.headers(), 'PUT', `${path}/confirmation`, { body: 'Oi {cpf} {link}' })).toMatchObject({ status: 400, body: { code: 'MESSAGE_TEMPLATE_VARIABLE_UNKNOWN' } });
    expect(await call(main.headers(), 'PUT', `${path}/confirmation`, { body: 'Oi {paciente}' })).toMatchObject({ status: 400, body: { code: 'MESSAGE_TEMPLATE_VARIABLE_REQUIRED' } });
    expect(await call(main.headers(), 'PUT', `${path}/confirmation`, { body: `{link}${'a'.repeat(1000)}` })).toMatchObject({ status: 400, body: { code: 'MESSAGE_TEMPLATE_TOO_LONG' } });
    expect(await call(main.headers(), 'PUT', `${path}/outro`, { body: text })).toMatchObject({ status: 404, body: { code: 'MESSAGE_TEMPLATE_KIND_INVALID' } });
    expect(await call(main.headers(), 'PUT', `${path}/confirmation`, { body: text })).toMatchObject({ status: 200, body: { kind: 'confirmation', body: text, custom: true } });
    const stored = async (admin: IntegrationClinic) => (await call(admin.headers(), 'GET', path)).body.templates[0];
    expect(await stored(main)).toMatchObject({ body: text, custom: true });
    expect(await stored(other)).toMatchObject({ custom: false });

    // Sem o recurso vale o padrão; o texto volta com o plano.
    await getDatabase().update(clinicSubscriptions).set({ status: 'paused' }).where(eq(clinicSubscriptions.tenantId, main.tenantId));
    expect(await stored(main)).toMatchObject({ body: DEFAULT_MESSAGE_TEMPLATES.confirmation, custom: false });
    expect(await call(main.headers(), 'PUT', `${path}/confirmation`, { body: text })).toMatchObject({ status: 403, body: { code: 'SAAS_CAPABILITY_REQUIRED' } });
    await getDatabase().update(clinicSubscriptions).set({ status: 'active' }).where(eq(clinicSubscriptions.tenantId, main.tenantId));
    expect(await stored(main)).toMatchObject({ body: text, custom: true });
    expect(await call(main.headers(), 'DELETE', `${path}/confirmation`)).toMatchObject({ status: 200, body: { custom: false, body: DEFAULT_MESSAGE_TEMPLATES.confirmation } });
  });

  it('corta pelo dia civil da clínica, dos dois lados da meia-noite', async () => {
    const admin = await clinic('midnight');
    const lateToday = await appointmentFor(admin, at('2031-05-09', '23:59'));
    const early = await appointmentFor(admin, at('2031-05-10', '00:05'), { fitIn: true });
    const late = await appointmentFor(admin, at('2031-05-10', '23:30'));
    const dayAfter = await appointmentFor(admin, at('2031-05-11', '00:00'), { fitIn: true });
    const ids = async (now: Date) => (await listTomorrowConfirmations(admin.tenantId, now)).appointments.map((row) => row.id);

    // 23:55 do dia 9 é dia 10 em UTC: o que vale é o dia da clínica.
    expect(await listTomorrowConfirmations(admin.tenantId, at('2031-05-09', '23:55'))).toMatchObject({ date: '2031-05-10', timeZone: 'America/Sao_Paulo' });
    expect(await ids(at('2031-05-09', '23:55'))).toEqual([early.id, late.id]);
    expect(await ids(at('2031-05-09', '00:00'))).toEqual([early.id, late.id]);
    expect(await ids(at('2031-05-10', '00:00'))).toEqual([dayAfter.id]);
    expect(await ids(at('2031-05-08', '23:59'))).toEqual([lateToday.id]);

    expect((await createConfirmationLink(admin.tenantId, early.id, at('2031-05-09', '23:59'))).expiresAt).toEqual(at('2031-05-10', '00:05'));
    for (const [id, now] of [[early.id, at('2031-05-10', '00:01')], [early.id, at('2031-05-08', '23:59')], [dayAfter.id, at('2031-05-09', '23:59')]] as const) {
      await expect(createConfirmationLink(admin.tenantId, id, now)).rejects.toMatchObject({ status: 409, code: 'APPOINTMENT_NOT_IN_CONFIRMATION_DAY' });
    }
  });

  // 09/05/2031 é uma sexta-feira.
  const friday = () => at('2031-05-09', '18:00');
  const listedIds = async (admin: IntegrationClinic, now: Date) => (await listTomorrowConfirmations(admin.tenantId, now)).appointments.map((row) => row.id);
  const refused = (admin: IntegrationClinic, id: string, now: Date) =>
    expect(createConfirmationLink(admin.tenantId, id, now)).rejects.toMatchObject({ status: 409, code: 'APPOINTMENT_NOT_IN_CONFIRMATION_DAY' });

  it('passa ao próximo dia com agenda quando não há ninguém a confirmar amanhã, sem olhar outras clínicas', async () => {
    const admin = await clinic('weekend');
    const neighbour = await clinic('weekend-neighbour');
    const monday = await appointmentFor(admin, at('2031-05-12', '09:00'));
    const tuesday = await appointmentFor(admin, at('2031-05-13', '09:00'));
    const theirs = await appointmentFor(neighbour, at('2031-05-10', '09:00'));

    // Sábado e domingo vazios: na sexta se confirma a segunda, apesar do sábado da outra clínica.
    expect(await confirmationDay(admin.tenantId, friday())).toEqual({ date: '2031-05-12', isTomorrow: false });
    expect(await confirmationDay(neighbour.tenantId, friday())).toEqual({ date: '2031-05-10', isTomorrow: true });
    expect(await listTomorrowConfirmations(admin.tenantId, friday())).toMatchObject({ date: '2031-05-12', isTomorrow: false });
    expect(await listedIds(admin, friday())).toEqual([monday.id]);
    await refused(admin, tuesday.id, friday());
    await expect(createConfirmationLink(admin.tenantId, theirs.id, friday())).rejects.toMatchObject({ status: 404, code: 'APPOINTMENT_NOT_FOUND' });
    const token = (await createConfirmationLink(admin.tenantId, monday.id, friday())).url.split('/confirmar/')[1]!;

    // Alguém marcado para o sábado passa a ter prioridade, e o link da segunda continua valendo.
    const saturday = await appointmentFor(admin, at('2031-05-10', '09:00'));
    expect(await confirmationDay(admin.tenantId, friday())).toEqual({ date: '2031-05-10', isTomorrow: true });
    expect(await listedIds(admin, friday())).toEqual([saturday.id]);
    await refused(admin, monday.id, friday());
    expect(await readConfirmation(token, friday())).toMatchObject({ date: '2031-05-12', confirmed: false });
    expect(await confirmPresence(token, LEGAL_VERSION, friday())).toMatchObject({ confirmed: true });

    // Cancelados, faltas, realizados, excluídos e pacientes desativados não seguram o dia.
    for (const change of [{ status: 'cancelled' }, { status: 'no_show', noShowReason: 'não veio' }, { status: 'confirmed' }, { deletedAt: new Date() }]) {
      await getDatabase().update(appointments).set({ status: 'planned', deletedAt: null, noShowReason: null, ...change }).where(eq(appointments.id, saturday.id));
      expect([change, (await confirmationDay(admin.tenantId, friday())).date]).toEqual([change, '2031-05-12']);
    }
    await getDatabase().update(appointments).set({ status: 'rescheduled', deletedAt: null, noShowReason: null }).where(eq(appointments.id, saturday.id));
    expect((await confirmationDay(admin.tenantId, friday())).date).toBe('2031-05-10');
    await getDatabase().update(patients).set({ deletedAt: new Date() }).where(eq(patients.id, saturday.patientId));
    expect((await confirmationDay(admin.tenantId, friday())).date).toBe('2031-05-12');
    await expect(createConfirmationLink(admin.tenantId, saturday.id, friday())).rejects.toMatchObject({ status: 409, code: 'APPOINTMENT_NOT_CONFIRMABLE' });
  });

  it('procura só até sete dias civis à frente', async () => {
    const admin = await clinic('horizon');
    const last = await appointmentFor(admin, at('2031-05-16', '23:59'));
    const beyond = await appointmentFor(admin, at('2031-05-17', '00:00'), { fitIn: true });

    expect(await confirmationDay(admin.tenantId, at('2031-05-09', '00:00'))).toEqual({ date: '2031-05-16', isTomorrow: false });
    expect(await listedIds(admin, at('2031-05-09', '00:00'))).toEqual([last.id]);
    // Um minuto antes, o dia 16 está a oito dias: não há nada, e o dia volta a ser amanhã.
    expect(await listTomorrowConfirmations(admin.tenantId, at('2031-05-08', '23:59'))).toMatchObject({ date: '2031-05-09', isTomorrow: true, appointments: [] });
    for (const id of [last.id, beyond.id]) await refused(admin, id, at('2031-05-08', '23:59'));
  });

  it('muda de dia na meia-noite da clínica', async () => {
    const admin = await clinic('weekend-midnight');
    const saturday = await appointmentFor(admin, at('2031-05-10', '08:00'));
    // Domingo 23:30 já é segunda em UTC.
    const sunday = await appointmentFor(admin, at('2031-05-11', '23:30'));

    expect(await confirmationDay(admin.tenantId, at('2031-05-09', '23:59'))).toEqual({ date: '2031-05-10', isTomorrow: true });
    expect(await listedIds(admin, at('2031-05-09', '23:59'))).toEqual([saturday.id]);
    await refused(admin, sunday.id, at('2031-05-09', '23:59'));
    // Já é sábado: o horário de hoje não conta e amanhã é domingo.
    expect(await confirmationDay(admin.tenantId, at('2031-05-10', '00:00'))).toEqual({ date: '2031-05-11', isTomorrow: true });
    expect(await listedIds(admin, at('2031-05-10', '00:00'))).toEqual([sunday.id]);
    await refused(admin, saturday.id, at('2031-05-10', '00:00'));
  });

  it('entrega o dia escolhido pela rota e gera o link dele', async () => {
    const admin = await clinic('route-day');
    const inThreeDays = nextCivilDate(nextCivilDate(tomorrow()));
    const target = await appointmentFor(admin, at(inThreeDays, '10:00'));
    const later = await appointmentFor(admin, at(nextCivilDate(inThreeDays), '10:00'));

    const list = await call(admin.headers(), 'GET', '/api/appointments/tomorrow-confirmations');
    expect(list).toMatchObject({ status: 200, body: { date: inThreeDays, isTomorrow: false } });
    expect(list.body.appointments.map((row: any) => row.id)).toEqual([target.id]);
    expect(await call(admin.headers(), 'POST', linkPath(later.id))).toMatchObject({ status: 409, body: { code: 'APPOINTMENT_NOT_IN_CONFIRMATION_DAY' } });
    const token = await newToken(admin, target.id);
    expect((await confirm(token)).status).toBe(200);
  });

  it('lista amanhã com telefone e situação, e gera o link só para quem pode', async () => {
    const target = await appointmentFor(main, at(tomorrow(), '10:00'), { professionalUserId: professional.userId, notes: 'queixa sigilosa' });
    const cancelled = await appointmentFor(main, at(tomorrow(), '11:00'));
    expect((await call(main.headers(), 'POST', `/api/appointments/${cancelled.id}/cancel`)).status).toBe(200);
    const today = await appointmentFor(main, new Date(Date.now() + 60_000));

    for (const headers of [reception.headers, professional.headers]) {
      const list = await call(headers, 'GET', '/api/appointments/tomorrow-confirmations');
      expect(list).toMatchObject({ status: 200, cache: 'no-store', body: { date: tomorrow(), isTomorrow: true } });
      const ids = list.body.appointments.map((row: any) => row.id);
      expect(ids).toContain(target.id);
      expect(ids).not.toContain(cancelled.id);
      expect(ids).not.toContain(today.id);
      expect(list.body.appointments.find((row: any) => row.id === target.id)).toMatchObject({
        patientName: 'Marieta Vasconcelos Prado', patientPhone: target.phone, professionalName: 'Dra. Jurema', status: 'planned',
        patientConfirmedAt: null, confirmation: { status: 'not_requested', linkCreatedAt: null },
      });
      expect(JSON.stringify(list.body)).not.toContain('queixa sigilosa');
    }
    expect((await call(other.headers(), 'GET', '/api/appointments/tomorrow-confirmations')).body.appointments).toEqual([]);

    expect(await call(other.headers(), 'POST', linkPath(target.id))).toMatchObject({ status: 404, body: { code: 'APPOINTMENT_NOT_FOUND' } });
    expect(await call(free.headers(), 'POST', linkPath(target.id))).toMatchObject({ status: 403, body: { code: 'SAAS_CAPABILITY_REQUIRED' } });
    expect(await call(main.headers(), 'POST', linkPath(cancelled.id))).toMatchObject({ status: 409, body: { code: 'APPOINTMENT_NOT_CONFIRMABLE' } });
    expect((await call(main.headers(), 'POST', linkPath('nada'))).status).toBe(404);
    const created = await call(reception.headers, 'POST', linkPath(target.id));
    expect(created).toMatchObject({ status: 201, body: { confirmedAt: null, expiresAt: at(tomorrow(), '10:00').toISOString() } });
    const token = created.body.url.split('/confirmar/')[1];
    const [row] = await rows(target.id);
    expect(row!.tokenHash).toBe(createHash('sha256').update(token).digest('hex'));
    expect(JSON.stringify(row)).not.toContain(token);
    expect((await call(main.headers(), 'GET', '/api/appointments/tomorrow-confirmations')).body.appointments.find((item: any) => item.id === target.id))
      .toMatchObject({ confirmation: { status: 'pending' } });
  });

  it('mostra o mínimo, não confirma ao abrir e confirma uma única vez', async () => {
    const target = await appointmentFor(main, at(tomorrow(), '14:30'));
    const token = await newToken(main, target.id);

    const seen = await call(null, 'GET', publicPath(token));
    expect(seen).toMatchObject({ status: 200, cache: 'no-store' });
    expect(seen.body).toEqual({
      clinicName: expect.any(String), logoUrl: null, patientFirstName: 'Marieta', confirmed: false,
      startsAt: at(tomorrow(), '14:30').toISOString(), date: tomorrow(), time: '14:30', timeZone: 'America/Sao_Paulo',
      privacyPath: `/privacidade?clinica=${main.tenantId}`,
    });
    await app.request(publicPath(token), { method: 'HEAD', headers: { 'x-forwarded-for': nextIp() } });
    expect((await call(null, 'GET', `${publicPath(token)}/confirm`)).status).toBe(404);
    expect((await rows(target.id))[0]!.confirmedAt).toBeNull();

    const first = await confirm(token);
    expect(first).toMatchObject({ status: 200, cache: 'no-store', body: { confirmed: true } });
    expect((await confirm(token)).body).toEqual(first.body);
    expect((await call(null, 'GET', publicPath(token))).body.confirmed).toBe(true);
    // É um dado próprio: o status continua o mesmo.
    expect(await listed(main, target.id)).toMatchObject({ status: 'planned', patientConfirmedAt: first.body.confirmedAt });

    // Trocar o link invalida o anterior sem desfazer a confirmação do mesmo horário.
    const second = await newToken(main, target.id);
    expect(await rows(target.id)).toHaveLength(1);
    expect((await call(null, 'GET', publicPath(token))).status).toBe(404);
    expect((await call(null, 'GET', publicPath(second))).body.confirmed).toBe(true);

    // Trocar só o profissional mantém link e confirmação.
    expect(await call(main.headers(), 'PATCH', `/api/appointments/${target.id}`, { professionalUserId: professional.userId }))
      .toMatchObject({ status: 200, body: { patientConfirmedAt: first.body.confirmedAt } });
    expect((await call(null, 'GET', publicPath(second))).status).toBe(200);
  });

  it('invalida link e confirmação ao remarcar, cancelar, faltar ou excluir', async () => {
    const changes: Array<[string, (id: string) => Promise<{ status: number; body: any }>]> = [
      ['remarcar', (id) => call(main.headers(), 'PATCH', `/api/appointments/${id}`, { startsAt: at(tomorrow(), '16:00').toISOString(), endsAt: at(tomorrow(), '17:00').toISOString(), status: 'rescheduled' })],
      ['cancelar', (id) => call(main.headers(), 'POST', `/api/appointments/${id}/cancel`)],
      ['excluir', (id) => call(main.headers(), 'DELETE', `/api/appointments/${id}`)],
      ['faltar', async (id) => {
        await moveToPast(id);
        return call(main.headers(), 'POST', `/api/appointments/${id}/no-show`, { reason: 'não veio' });
      }],
    ];
    for (const [label, change] of changes) {
      const target = await appointmentFor(main, at(tomorrow(), '15:00'));
      const token = await newToken(main, target.id);
      expect((await confirm(token)).status).toBe(200);
      const changed = await change(target.id);
      expect([label, changed.status, changed.body.patientConfirmedAt]).toEqual([label, 200, null]);
      expect([label, (await rows(target.id))[0]!.revokedAt !== null]).toEqual([label, true]);
      expect((await call(null, 'GET', publicPath(token))).status).toBe(404);
      expect((await confirm(token)).status).toBe(404);
    }
  });

  it('responde igual para token inexistente, vencido, revogado, de clínica inativa ou sem o recurso', async () => {
    const unknown = await call(null, 'GET', publicPath('A'.repeat(43)));
    expect(unknown).toEqual({ status: 404, cache: 'no-store', body: { error: 'Link inválido ou expirado.', code: 'CONFIRMATION_LINK_INVALID' } });
    const same = async (token: string) => {
      expect(await call(null, 'GET', publicPath(token))).toEqual(unknown);
      expect(await confirm(token)).toEqual(unknown);
      expect((await call(null, 'GET', `${publicPath(token)}/logo`)).body).toEqual(unknown.body);
    };
    await same('curto');

    const expired = await appointmentFor(main, at(tomorrow(), '09:00'));
    const expiredToken = await newToken(main, expired.id);
    await moveToPast(expired.id);
    await same(expiredToken);

    const admin = await clinic('inactive');
    const target = await appointmentFor(admin, at(tomorrow(), '09:00'));
    const token = await newToken(admin, target.id);
    await getDatabase().update(tenants).set({ active: false }).where(eq(tenants.id, admin.tenantId));
    await same(token);
    await getDatabase().update(tenants).set({ active: true }).where(eq(tenants.id, admin.tenantId));
    expect((await call(null, 'GET', publicPath(token))).status).toBe(200);
    await getDatabase().update(clinicSubscriptions).set({ status: 'paused' }).where(eq(clinicSubscriptions.tenantId, admin.tenantId));
    await same(token);
    expect((await rows(target.id))[0]!.confirmedAt).toBeNull();
  });

  it('não vale para o horário novo quando a remarcação chega antes da confirmação', async () => {
    const target = await appointmentFor(main, at(tomorrow(), '13:00'));
    const token = await newToken(main, target.id);
    let pending: Promise<unknown> | undefined;
    await getDatabase().transaction(async (tx) => {
      await tx.execute(sql`select id from appointments where id = ${target.id} for update`);
      pending = confirmPresence(token, LEGAL_VERSION).then(() => 'confirmou', (error: { code?: string }) => error.code);
      // Só prossegue com a confirmação parada na trava (consultado fora da transação, que congela as estatísticas).
      let blocked = false;
      for (const deadline = Date.now() + 4_000; !blocked && Date.now() < deadline;) {
        blocked = (await getDatabase().execute(sql`select 1 from pg_stat_activity where wait_event_type = 'Lock' and query like 'select id from appointments%'`)).rows.length > 0;
      }
      expect(blocked).toBe(true);
      await revokeAppointmentConfirmation(tx, main.tenantId, target.id);
      await tx.update(appointments).set({ startsAt: at(tomorrow(), '18:00'), endsAt: at(tomorrow(), '19:00') }).where(eq(appointments.id, target.id));
    });
    expect(await pending).toBe('CONFIRMATION_LINK_INVALID');
    expect((await rows(target.id)).map((row) => row.confirmedAt)).toEqual([null]);
  });

  it('nunca deixa confirmação no horário novo com confirmar e remarcar ao mesmo tempo', async () => {
    for (let round = 0; round < 5; round++) {
      const target = await appointmentFor(main, at(tomorrow(), '08:00'));
      const token = await newToken(main, target.id);
      const [confirmed, moved] = await Promise.all([
        confirm(token),
        // Um horário por volta, para a remarcação não cair sobre a da volta anterior.
        call(main.headers(), 'PATCH', `/api/appointments/${target.id}`, { startsAt: at(tomorrow(), `${19 + round}:00`).toISOString(), endsAt: at(tomorrow(), `${19 + round}:30`).toISOString() }),
      ]);
      expect([200, 404]).toContain(confirmed.status);
      expect(moved.status).toBe(200);
      expect((await listed(main, target.id)).patientConfirmedAt).toBeNull();
      expect(await getDatabase().select().from(appointmentConfirmations)
        .where(and(eq(appointmentConfirmations.appointmentId, target.id), sql`${appointmentConfirmations.revokedAt} is null`))).toHaveLength(0);
    }
  });

  it('limita as tentativas por IP nas rotas públicas', async () => {
    const headers = { 'x-forwarded-for': '198.18.0.1' };
    for (let attempt = 0; attempt < 60; attempt++) expect((await call(headers, 'GET', publicPath('curto'))).status).toBe(404);
    expect(await call(headers, 'GET', publicPath('curto'))).toMatchObject({ status: 429, cache: 'no-store', body: { code: 'RATE_LIMITED' } });
    expect((await call(null, 'GET', publicPath('curto'))).status).toBe(404);
  });

  it('mostra quem atende e quem atendeu mesmo depois de desativada a pessoa', async () => {
    const former = await addIntegrationMember(app, main.tenantId, 'professional', 'Dr. Evaristo');
    const target = await appointmentFor(main, at(tomorrow(), '12:00'), { professionalUserId: former.userId });
    const done = await appointmentFor(main, at(tomorrow(), '13:00'), { professionalUserId: former.userId });
    expect((await call(main.headers(), 'POST', `/api/appointments/${done.id}/confirm`, {})).body).toMatchObject({ professionalName: 'Dr. Evaristo' });
    await getDatabase().update(userTenantMemberships).set({ active: false }).where(eq(userTenantMemberships.userId, former.userId));

    expect(await listed(main, target.id)).toMatchObject({ professionalUserId: former.userId, professionalName: 'Dr. Evaristo' });
    const attendance = (await call(main.headers(), 'GET', '/api/attendances')).body.find((row: any) => row.appointmentId === done.id);
    expect(attendance).toMatchObject({ performedByUserId: former.userId, performedByName: 'Dr. Evaristo' });
    expect((await call(main.headers(), 'GET', `/api/attendances/${attendance.id}`)).body.performedByName).toBe('Dr. Evaristo');
    const history = (await call(main.headers(), 'GET', `/api/patients/${done.patientId}/history`)).body.events;
    expect(history.find((event: any) => event.type === 'attendance').details.performedByName).toBe('Dr. Evaristo');
    expect(history.find((event: any) => event.type === 'appointment').details.professionalName).toBe('Dr. Evaristo');
  });
});
