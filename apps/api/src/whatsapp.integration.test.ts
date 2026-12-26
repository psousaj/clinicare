import { afterAll, beforeAll, beforeEach, expect, it, spyOn } from 'bun:test';
import { and, eq, inArray } from 'drizzle-orm';
import {
  appointmentConfirmations, appointmentItems, appointments, clinicAuditLog, clinicClosures, clinicWhatsapp, closeDatabase, getDatabase, migrateDatabase,
  patients, platformAdmins, procedures, tenants, whatsappDeliveries,
} from '@clinicare/db';
import { app } from './app';
import { createConfirmationLink, listTomorrowConfirmations } from './appointment-confirmations';
import { closeClinic } from './clinic-closure';
import { eraseClinic } from './clinic-erase';
import { newOperator, seedWhatsapp } from './clinic-fixtures';
import {
  addIntegrationMember, assertSafeIntegrationDatabase, cleanupIntegrationClinics, grantIntegrationPlan, integration,
  provisionIntegrationClinic, type IntegrationClinic,
} from './integration-support';
import { logger } from './logger';
import { CONNECT_SETTLE } from './whatsapp';
import { createWhatsappSender, MAX_PER_CLINIC } from './whatsapp-round';
import { WUZAPI_TIMEOUTS } from './wuzapi';

const ADMIN_TOKEN = 'admin-token-de-teste';
const QR = 'data:image/png;base64,iVBORw0KGgo=';

type Outcome = 'ok' | 'refused' | 'slow' | 'maybe';
type Instance = { id: string; token: string; name: string; connected: boolean; loggedIn: boolean; passkeyPending: boolean; qr: boolean };

/** WuzAPI de mentira, por HTTP, com as respostas do 1.1.2. */
const fake = {
  instances: new Map<string, Instance>(),
  created: [] as Array<Record<string, unknown>>,
  deleted: [] as string[],
  sent: [] as Array<{ instance: string; phone: string; body: string }>,
  down: false,
  /** Como os envios terminam; `outcomes` vale antes, um por envio. */
  send: 'ok' as Outcome,
  outcomes: [] as Outcome[],
  /** Números consultados, como chegaram, e o que o WhatsApp responde. */
  checks: [] as string[][],
  checkFails: false,
  answer: (forms: string[]): string | null => `${forms[0]!.slice(1)}@s.whatsapp.net`,
  reset() {
    this.instances.clear();
    this.created = [];
    this.deleted = [];
    this.sent = [];
    this.down = false;
    this.send = 'ok';
    this.outcomes = [];
    this.checks = [];
    this.checkFails = false;
    this.answer = (forms) => `${forms[0]!.slice(1)}@s.whatsapp.net`;
  },
  of(tenantId: string) {
    return [...this.instances.values()].find((instance) => instance.name === `clinicare-${tenantId}`)!;
  },
};

const reply = (data: unknown, status = 200) => Response.json({ code: status, data, success: status < 300 }, { status });
const refuse = (status: number, error: string) => Response.json({ code: status, error, success: false }, { status });

async function handle(request: Request) {
  const { pathname } = new URL(request.url);
  if (fake.down) return refuse(503, 'fora do ar');
  if (pathname.startsWith('/admin/')) {
    if (request.headers.get('authorization') !== ADMIN_TOKEN) return refuse(401, 'unauthorized');
    if (request.method === 'POST' && pathname === '/admin/users') {
      const body = await request.json() as { name: string; token: string };
      const id = crypto.randomUUID().replaceAll('-', '');
      fake.created.push(body);
      fake.instances.set(id, { id, token: body.token, name: body.name, connected: false, loggedIn: false, passkeyPending: false, qr: true });
      return reply({ id }, 201);
    }
    const id = pathname.match(/^\/admin\/users\/([^/]+)\/full$/)?.[1];
    if (request.method !== 'DELETE' || !id || !fake.instances.delete(id)) return refuse(404, 'user not found');
    fake.deleted.push(id);
    return reply({});
  }
  const instance = [...fake.instances.values()].find((row) => row.token === request.headers.get('token'));
  if (!instance) return refuse(401, 'unauthorized');
  if (pathname === '/session/connect') {
    if (instance.connected) return refuse(500, 'already connected');
    instance.connected = true;
    return reply({});
  }
  if (pathname === '/session/status') {
    const { connected, loggedIn, passkeyPending } = instance;
    return reply({ connected, loggedIn, passkeyPending, jid: loggedIn ? '558599990000:12@s.whatsapp.net' : '', token: instance.token });
  }
  if (pathname === '/session/qr') return reply({ QRCode: instance.qr ? QR : '' });
  if (pathname === '/session/logout') {
    if (!instance.loggedIn) return refuse(500, 'could not disconnect as it was not connected');
    instance.connected = instance.loggedIn = false;
    return reply({});
  }
  if (pathname === '/user/check') {
    const { Phone } = await request.json() as { Phone: string[] };
    fake.checks.push(Phone);
    if (fake.checkFails) return refuse(500, 'failed to check if users are on WhatsApp: info query returned status 400');
    const jid = fake.answer(Phone);
    // Como o 1.1.2: número sem conta não vem na lista.
    return reply({ Users: jid ? [{ Query: Phone[0], IsInWhatsapp: true, JID: jid, VerifiedName: '' }] : null });
  }
  if (pathname === '/chat/send/text') {
    const { Phone, Body } = await request.json() as { Phone: string; Body: string };
    const outcome = fake.outcomes.shift() ?? fake.send;
    if (outcome === 'refused') return refuse(500, 'failed to send message: server returned error 479');
    // O WuzAPI desistiu de esperar o WhatsApp: a mensagem pode ter saído.
    if (outcome === 'maybe') return refuse(500, 'error sending message: message send timed out');
    // Responde tarde demais e não entra em `sent`, que já pode ser o do teste seguinte.
    if (outcome === 'slow') {
      await Bun.sleep(600);
      return reply({ Details: 'Sent' });
    }
    fake.sent.push({ instance: instance.id, phone: Phone, body: Body });
    return reply({ Details: 'Sent' });
  }
  return refuse(404, 'not found');
}

const tenantIds: string[] = [];
const logged: unknown[][] = [];
const responses: string[] = [];
const previous = { ...process.env };
const previousSettle = { ...CONNECT_SETTLE };
const previousTimeouts = { ...WUZAPI_TIMEOUTS };
let server: ReturnType<typeof Bun.serve>;

async function call(headers: Record<string, string> | null, method: string, path: string, body?: unknown) {
  const response = await app.request(path, {
    method, headers: { 'content-type': 'application/json', ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  responses.push(text);
  return { status: response.status, body: text.startsWith('{') || text.startsWith('[') ? JSON.parse(text) : null, cache: response.headers.get('cache-control') };
}

const at = (date: string, time: string) => new Date(`${date}T${time}:00-03:00`);
// 2031-05-07 é uma quarta; 09, sexta; 10, sábado; 11, domingo.
const WEDNESDAY = at('2031-05-07', '10:00');

async function clinic(label: string, plan: 'standard' | 'pro' = 'pro') {
  const created = await provisionIntegrationClinic(app, `whatsapp-${label}`);
  tenantIds.push(created.tenantId);
  await grantIntegrationPlan(created.tenantId, plan);
  return created;
}

/** Conecta pela rota e lê o QR no WuzAPI de mentira. */
async function connected(label: string) {
  const admin = await clinic(label);
  expect((await call(admin.headers(), 'POST', '/api/whatsapp/connect')).status).toBe(200);
  fake.of(admin.tenantId).loggedIn = true;
  expect((await call(admin.headers(), 'GET', '/api/whatsapp')).body.state).toBe('connected');
  return admin;
}

async function appointmentFor(admin: IntegrationClinic, startsAt: Date, phone: string | null = `859${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`) {
  const procedureId = crypto.randomUUID();
  await getDatabase().insert(procedures).values({ id: procedureId, tenantId: admin.tenantId, name: 'Peeling sigiloso', durationMinutes: 30, priceCents: 1000, sessionSchema: { type: 'object', properties: {} } });
  const patient = await call(admin.headers(), 'POST', '/api/patients', { fullName: '  Marieta Vasconcelos Prado', ...(phone ? { phone } : {}) });
  expect(patient.status).toBe(201);
  const created = await call(admin.headers(), 'POST', '/api/appointments', {
    patientId: patient.body.id, startsAt: startsAt.toISOString(), endsAt: new Date(startsAt.getTime() + 3_600_000).toISOString(), items: [{ procedureId }], fitIn: true,
  });
  expect(created.status).toBe(201);
  return { id: created.body.id as string, patientId: patient.body.id as string, phone, startsAt };
}

async function round(now: Date, extra: Parameters<typeof createWhatsappSender>[0] = {}) {
  const sender = createWhatsappSender({ now: () => now, gapMs: () => 0, sleep: async () => {}, ...extra });
  await (await sender.tick()).done;
}

/** Um relógio que anda: a ordem dos envios gravados precisa ser a das tentativas. */
const ticking = (start: Date) => {
  let elapsed = 0;
  return () => new Date(start.getTime() + (elapsed += 1));
};

const rowOf = async (tenantId: string) => (await getDatabase().select().from(clinicWhatsapp).where(eq(clinicWhatsapp.tenantId, tenantId)))[0];
const deliveriesOf = (tenantId: string) => getDatabase().select().from(whatsappDeliveries).where(eq(whatsappDeliveries.tenantId, tenantId));
const linksOf = (appointmentId: string) => getDatabase().select().from(appointmentConfirmations).where(eq(appointmentConfirmations.appointmentId, appointmentId));
const listedAt = (admin: IntegrationClinic, now: Date) => listTomorrowConfirmations(admin.tenantId, now);

integration('WhatsApp automático com PostgreSQL', () => {
  beforeAll(async () => {
    assertSafeIntegrationDatabase();
    process.env.CLINIC_TIME_ZONE = 'America/Sao_Paulo';
    server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: handle });
    Object.assign(CONNECT_SETTLE, { attempts: 2, delayMs: 1 });
    for (const level of ['info', 'warn', 'error'] as const) {
      spyOn(logger, level).mockImplementation(((...args: unknown[]) => { logged.push(args); return logger; }) as never);
    }
    await migrateDatabase();
  });

  beforeEach(async () => {
    fake.reset();
    Object.assign(WUZAPI_TIMEOUTS, previousTimeouts);
    process.env.WHATSAPP_API_URL = `http://127.0.0.1:${server.port}`;
    process.env.WHATSAPP_ADMIN_TOKEN = ADMIN_TOKEN;
    // A rodada vale para todas as clínicas: as dos testes anteriores saem de cena.
    if (tenantIds.length) await getDatabase().delete(clinicWhatsapp).where(inArray(clinicWhatsapp.tenantId, tenantIds));
  });

  afterAll(async () => {
    for (const key of ['CLINIC_TIME_ZONE', 'WHATSAPP_API_URL', 'WHATSAPP_ADMIN_TOKEN'] as const) {
      if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key];
    }
    Object.assign(CONNECT_SETTLE, previousSettle);
    Object.assign(WUZAPI_TIMEOUTS, previousTimeouts);
    await server.stop(true);
    await getDatabase().delete(clinicClosures).where(inArray(clinicClosures.tenantId, tenantIds));
    for (const table of [whatsappDeliveries, appointmentConfirmations, appointmentItems, appointments, procedures, patients]) {
      await getDatabase().delete(table).where(inArray(table.tenantId, tenantIds));
    }
    await cleanupIntegrationClinics(tenantIds);
    await closeDatabase();
  });

  it('sem as variáveis, diz que não está configurado e não envia nada', async () => {
    delete process.env.WHATSAPP_ADMIN_TOKEN;
    const admin = await clinic('unconfigured');
    expect(await call(admin.headers(), 'GET', '/api/whatsapp')).toMatchObject({ status: 200, cache: 'no-store', body: { configured: false, state: 'disconnected', qrCode: null, phone: null, autoConfirm: true } });
    expect(await call(admin.headers(), 'POST', '/api/whatsapp/connect')).toMatchObject({ status: 503, body: { code: 'WHATSAPP_NOT_CONFIGURED' } });
    expect(await call(admin.headers(), 'DELETE', '/api/whatsapp')).toMatchObject({ status: 200, body: { state: 'disconnected' } });
    expect((await listedAt(admin, WEDNESDAY)).whatsappAuto).toEqual({ active: false, dropped: false });
    await round(WEDNESDAY);
    expect(fake.created).toHaveLength(0);
  });

  it('só quem gerencia a clínica acessa, e conectar e ligar são do Pró', async () => {
    const admin = await clinic('permissions');
    const routes = [['GET', '/api/whatsapp'], ['POST', '/api/whatsapp/connect'], ['PATCH', '/api/whatsapp'], ['DELETE', '/api/whatsapp']] as const;
    for (const role of ['reception', 'professional'] as const) {
      const member = await addIntegrationMember(app, admin.tenantId, role);
      for (const [method, path] of routes) expect((await call(member.headers, method, path)).status).toBe(403);
    }
    for (const [method, path] of routes) expect((await call(null, method, path)).status).toBe(401);

    const standard = await clinic('standard', 'standard');
    expect(await call(standard.headers(), 'POST', '/api/whatsapp/connect')).toMatchObject({ status: 403, body: { code: 'SAAS_CAPABILITY_REQUIRED' } });
    expect(await call(standard.headers(), 'PATCH', '/api/whatsapp', { autoConfirm: false })).toMatchObject({ status: 403, body: { code: 'SAAS_CAPABILITY_REQUIRED' } });
    expect((await call(standard.headers(), 'GET', '/api/whatsapp')).status).toBe(200);
    expect((await call(standard.headers(), 'DELETE', '/api/whatsapp')).status).toBe(200);
    expect(fake.created).toHaveLength(0);
    expect(await call(admin.headers(), 'PATCH', '/api/whatsapp', { autoConfirm: 'sim' })).toMatchObject({ status: 400 });
    expect(await call(admin.headers(), 'PATCH', '/api/whatsapp', { autoConfirm: false })).toMatchObject({ status: 409, body: { code: 'WHATSAPP_NOT_CONNECTED' } });
  });

  it('cria uma só instância com conexões simultâneas, sem histórico nem webhook, e guarda o token cifrado', async () => {
    const admin = await clinic('concurrency');
    const [first, second] = await Promise.all([call(admin.headers(), 'POST', '/api/whatsapp/connect'), call(admin.headers(), 'POST', '/api/whatsapp/connect')]);
    for (const result of [first, second]) expect(result).toMatchObject({ status: 200, cache: 'no-store', body: { configured: true, state: 'waiting_qr', qrCode: QR, phone: null, autoConfirm: true } });
    expect(fake.created).toHaveLength(1);
    expect(fake.created[0]).toMatchObject({ name: `clinicare-${admin.tenantId}`, webhook: '', events: '', history: 0 });
    const { token } = fake.of(admin.tenantId);
    const row = (await rowOf(admin.tenantId))!;
    expect(JSON.stringify(row)).not.toContain(token);

    fake.of(admin.tenantId).loggedIn = true;
    expect((await call(admin.headers(), 'POST', '/api/whatsapp/connect')).body).toMatchObject({ state: 'connected', qrCode: null, phone: '558599990000' });
    expect(fake.created).toHaveLength(1);
    expect((await rowOf(admin.tenantId))!.connectedAt).not.toBeNull();
    const audit = await getDatabase().select().from(clinicAuditLog).where(eq(clinicAuditLog.tenantId, admin.tenantId));
    expect(audit.map((entry) => entry.action)).toContain('clinic.whatsapp.connect');
    for (const secret of [token, ADMIN_TOKEN]) expect(JSON.stringify([audit, responses, logged])).not.toContain(secret);
  });

  it('traduz o que o WuzAPI informa', async () => {
    const admin = await clinic('states');
    await call(admin.headers(), 'POST', '/api/whatsapp/connect');
    const state = async () => (await call(admin.headers(), 'GET', '/api/whatsapp')).body;
    const instance = fake.of(admin.tenantId);
    instance.qr = false;
    expect(await state()).toMatchObject({ state: 'waiting_qr', qrCode: null });
    Object.assign(instance, { connected: false, passkeyPending: true, qr: true });
    expect(await state()).toMatchObject({ state: 'waiting_qr' });
    Object.assign(instance, { passkeyPending: false });
    // Nunca conectou: fora do ar é só desconectado.
    expect(await state()).toMatchObject({ state: 'disconnected' });
    Object.assign(instance, { connected: true, loggedIn: true });
    expect(await state()).toMatchObject({ state: 'connected', phone: '558599990000' });
    Object.assign(instance, { connected: false, loggedIn: false });
    expect(await state()).toMatchObject({ state: 'dropped', phone: null });
    expect((await rowOf(admin.tenantId))!.droppedAt).not.toBeNull();

    const before = await rowOf(admin.tenantId);
    fake.down = true;
    expect(await state()).toMatchObject({ state: 'unavailable', configured: true });
    expect(await call(admin.headers(), 'POST', '/api/whatsapp/connect')).toMatchObject({ status: 200, body: { state: 'unavailable' } });
    expect(await rowOf(admin.tenantId)).toEqual(before!);
    fake.down = false;

    // O WuzAPI esqueceu a instância: desconectado, e conectar cria outra.
    fake.instances.clear();
    expect(await state()).toMatchObject({ state: 'disconnected' });
    expect((await call(admin.headers(), 'POST', '/api/whatsapp/connect')).body).toMatchObject({ state: 'waiting_qr' });
    expect(fake.created).toHaveLength(2);
    expect(await rowOf(admin.tenantId)).toMatchObject({ connectedAt: null, droppedAt: null });
  });

  it('não mistura clínicas', async () => {
    const owner = await connected('owner'), neighbor = await clinic('neighbor');
    expect((await call(neighbor.headers(), 'GET', '/api/whatsapp')).body).toMatchObject({ state: 'disconnected', phone: null });
    expect((await call(neighbor.headers(), 'PATCH', '/api/whatsapp', { autoConfirm: false })).status).toBe(409);
    expect((await call(neighbor.headers(), 'DELETE', '/api/whatsapp')).status).toBe(200);
    expect(await rowOf(owner.tenantId)).toMatchObject({ autoConfirm: true });
    expect(fake.deleted).toHaveLength(0);
  });

  it('só apaga a conexão quando o WuzAPI confirma, mesmo sem o Pró', async () => {
    const admin = await connected('remove');
    const { id } = fake.of(admin.tenantId);
    await getDatabase().execute(`update clinic_subscriptions set plan_id = 'standard' where tenant_id = '${admin.tenantId}'`);
    fake.down = true;
    expect(await call(admin.headers(), 'DELETE', '/api/whatsapp')).toMatchObject({ status: 503, body: { code: 'WHATSAPP_UNAVAILABLE' } });
    expect(await rowOf(admin.tenantId)).toBeDefined();
    fake.down = false;
    expect(await call(admin.headers(), 'DELETE', '/api/whatsapp')).toMatchObject({ status: 200, body: { state: 'disconnected', phone: null } });
    expect(await rowOf(admin.tenantId)).toBeUndefined();
    expect(fake.deleted).toEqual([id]);
    const audit = await getDatabase().select().from(clinicAuditLog).where(eq(clinicAuditLog.tenantId, admin.tenantId));
    expect(audit.map((entry) => entry.action)).toContain('clinic.whatsapp.remove');
  });

  it('envia uma vez, com o texto da clínica, o link e o telefone', async () => {
    const admin = await connected('send');
    const appointment = await appointmentFor(admin, at('2031-05-08', '14:30'));
    expect((await listedAt(admin, WEDNESDAY))).toMatchObject({ whatsappAuto: { active: true, dropped: false }, appointments: [{ id: appointment.id, autoDelivery: null }] });
    logged.length = 0;

    // Dois processos ao mesmo tempo e uma rodada depois: um envio só.
    await Promise.all([round(WEDNESDAY), round(WEDNESDAY)]);
    await round(at('2031-05-07', '10:05'));
    expect(fake.sent).toHaveLength(1);
    const [message] = fake.sent;
    expect(message!.phone).toBe(`55${appointment.phone}@s.whatsapp.net`);
    const [clinicRow] = await getDatabase().select().from(tenants).where(eq(tenants.id, admin.tenantId));
    expect(message!.body).toStartWith(`Olá, Marieta! Aqui é da ${clinicRow!.name}.\nSeu horário está marcado para quinta, 8 de maio, às 14:30.\n`);
    const token = message!.body.match(/\/confirmar\/([A-Za-z0-9_-]{43})\n/)![1]!;
    expect((await call(null, 'GET', `/public/appointment-confirmations/${token}`)).status).toBe(200);

    expect(await deliveriesOf(admin.tenantId)).toMatchObject([{ appointmentId: appointment.id, startsAt: appointment.startsAt, status: 'sent', errorCode: null }]);
    expect((await listedAt(admin, WEDNESDAY)).appointments).toMatchObject([{ autoDelivery: 'sent', confirmation: { status: 'pending' } }]);
    const logs = JSON.stringify(logged);
    for (const secret of [fake.of(admin.tenantId).token, token, appointment.phone!, 'Marieta']) expect(logs).not.toContain(secret);

    // Remarcado: o envio anterior não vale para o horário novo.
    await getDatabase().update(appointments).set({ startsAt: at('2031-05-08', '16:00'), endsAt: at('2031-05-08', '17:00') }).where(eq(appointments.id, appointment.id));
    expect((await listedAt(admin, WEDNESDAY)).appointments).toMatchObject([{ autoDelivery: null }]);
    await round(WEDNESDAY);
    expect(fake.sent).toHaveLength(2);
  });

  it('respeita a janela, e no sábado envia também as de segunda', async () => {
    const admin = await connected('window');
    const saturday = await appointmentFor(admin, at('2031-05-10', '09:00'));
    const monday = await appointmentFor(admin, at('2031-05-12', '09:00'));
    for (const now of [at('2031-05-09', '08:59'), at('2031-05-09', '18:00'), at('2031-05-11', '10:00')]) await round(now);
    expect(fake.sent).toHaveLength(0);
    await round(at('2031-05-09', '09:00'));
    expect((await deliveriesOf(admin.tenantId)).map((row) => row.appointmentId)).toEqual([saturday.id]);
    await round(at('2031-05-10', '17:59'));
    expect((await deliveriesOf(admin.tenantId)).map((row) => row.appointmentId).sort()).toEqual([saturday.id, monday.id].sort());
    expect(fake.sent).toHaveLength(2);
  });

  it('não toca no link enviado à mão nem em quem não se qualifica', async () => {
    const admin = await connected('manual');
    const manual = await appointmentFor(admin, at('2031-05-08', '09:00'));
    const noPhone = await appointmentFor(admin, at('2031-05-08', '10:00'), null);
    const cancelled = await appointmentFor(admin, at('2031-05-08', '11:00'));
    await getDatabase().update(appointments).set({ status: 'cancelled' }).where(eq(appointments.id, cancelled.id));
    await createConfirmationLink(admin.tenantId, manual.id, WEDNESDAY);
    const before = await linksOf(manual.id);
    await round(WEDNESDAY);
    expect(fake.sent).toHaveLength(0);
    expect(await deliveriesOf(admin.tenantId)).toEqual([]);
    expect(await linksOf(manual.id)).toEqual(before);
    for (const id of [noPhone.id, cancelled.id]) expect(await linksOf(id)).toEqual([]);
  });

  it('não envia com a opção desligada, sem o Pró ou com a conexão perdida', async () => {
    const admin = await connected('off');
    await appointmentFor(admin, at('2031-05-08', '09:00'));
    expect((await call(admin.headers(), 'PATCH', '/api/whatsapp', { autoConfirm: false })).body).toMatchObject({ autoConfirm: false, state: 'connected' });
    expect((await listedAt(admin, WEDNESDAY)).whatsappAuto).toEqual({ active: false, dropped: false });
    await round(WEDNESDAY);
    await call(admin.headers(), 'PATCH', '/api/whatsapp', { autoConfirm: true });
    await getDatabase().execute(`update clinic_subscriptions set plan_id = 'standard' where tenant_id = '${admin.tenantId}'`);
    await round(WEDNESDAY);
    expect((await listedAt(admin, WEDNESDAY)).whatsappAuto).toEqual({ active: false, dropped: false });
    await getDatabase().execute(`update clinic_subscriptions set plan_id = 'pro' where tenant_id = '${admin.tenantId}'`);
    Object.assign(fake.of(admin.tenantId), { connected: false, loggedIn: false });
    await round(WEDNESDAY);
    expect(fake.sent).toHaveLength(0);
    expect((await listedAt(admin, WEDNESDAY)).whatsappAuto).toEqual({ active: false, dropped: true });
  });

  it('confere de novo antes de cada mensagem e espera entre elas', async () => {
    const admin = await connected('recheck');
    await appointmentFor(admin, at('2031-05-08', '09:00'));
    const second = await appointmentFor(admin, at('2031-05-08', '10:00'));
    const third = await appointmentFor(admin, at('2031-05-08', '11:00'));
    const gaps: number[] = [];
    await round(WEDNESDAY, {
      gapMs: () => 25_000,
      // Durante a espera, o segundo é cancelado e, depois, o envio automático é desligado.
      sleep: async (ms) => {
        gaps.push(ms);
        if (gaps.length === 1) await getDatabase().update(appointments).set({ status: 'cancelled' }).where(eq(appointments.id, second.id));
        else await getDatabase().update(clinicWhatsapp).set({ autoConfirm: false }).where(eq(clinicWhatsapp.tenantId, admin.tenantId));
      },
    });
    expect(gaps).toEqual([25_000, 25_000]);
    expect(fake.sent).toHaveLength(1);
    expect(await linksOf(second.id)).toEqual([]);
    expect(await linksOf(third.id)).toEqual([]);
  });

  it('marca a falha, revoga o link só quando é certa e não repete', async () => {
    const admin = await connected('failure');
    const refused = await appointmentFor(admin, at('2031-05-08', '09:00'));
    fake.send = 'refused';
    await round(WEDNESDAY);
    expect((await linksOf(refused.id))[0]!.revokedAt).not.toBeNull();
    expect((await listedAt(admin, WEDNESDAY)).appointments).toMatchObject([{ autoDelivery: 'failed', confirmation: { status: 'not_requested' } }]);

    const ambiguous = await appointmentFor(admin, at('2031-05-08', '10:00'));
    fake.send = 'slow';
    WUZAPI_TIMEOUTS.send = 100;
    await round(WEDNESDAY);
    expect((await linksOf(ambiguous.id))[0]!.revokedAt).toBeNull();
    expect((await deliveriesOf(admin.tenantId)).map((row) => [row.appointmentId, row.status, row.errorCode]).sort()).toEqual(
      [[refused.id, 'failed', 'rejected'], [ambiguous.id, 'failed', 'timeout']].sort(),
    );
    fake.send = 'ok';
    fake.sent = [];
    await round(WEDNESDAY);
    expect(fake.sent).toHaveLength(0);
  });

  it('não repete o envio que uma queda deixou pela metade', async () => {
    const admin = await connected('crash');
    const appointment = await appointmentFor(admin, at('2031-05-08', '09:00'));
    await getDatabase().insert(whatsappDeliveries).values({ tenantId: admin.tenantId, appointmentId: appointment.id, startsAt: appointment.startsAt, status: 'sending' });
    await round(WEDNESDAY);
    expect(fake.sent).toHaveLength(0);
    expect(await deliveriesOf(admin.tenantId)).toMatchObject([{ status: 'failed', errorCode: 'interrupted' }]);
  });

  it('trata o "timed out" do WuzAPI como dúvida: o link fica', async () => {
    const admin = await connected('maybe');
    const appointment = await appointmentFor(admin, at('2031-05-08', '09:00'));
    fake.send = 'maybe';
    await round(WEDNESDAY);
    expect(await deliveriesOf(admin.tenantId)).toMatchObject([{ status: 'failed', errorCode: 'timeout' }]);
    expect((await linksOf(appointment.id))[0]!.revokedAt).toBeNull();
  });

  it('para depois de três falhas certas seguidas, até o dia seguinte', async () => {
    const admin = await connected('breaker');
    const ids: string[] = [];
    for (let hour = 8; hour < 16; hour += 1) ids.push((await appointmentFor(admin, at('2031-05-08', `${String(hour).padStart(2, '0')}:00`))).id);
    // Uma dúvida zera a contagem; um número sem WhatsApp não conta nem zera.
    fake.outcomes = ['refused', 'refused', 'maybe', 'refused', 'refused', 'refused'];
    fake.answer = (forms) => fake.checks.length === 5 ? null : `${forms[0]!.slice(1)}@s.whatsapp.net`;
    const clock = ticking(WEDNESDAY);
    await round(WEDNESDAY, { now: clock });
    expect(fake.checks).toHaveLength(7);
    expect((await deliveriesOf(admin.tenantId)).map((row) => row.errorCode).sort()).toEqual(['no_whatsapp', 'rejected', 'rejected', 'rejected', 'rejected', 'rejected', 'timeout']);

    // A rodada seguinte, no mesmo dia, não tenta, e quem ficou de fora segue sem marca.
    await round(WEDNESDAY, { now: clock });
    expect(fake.checks).toHaveLength(7);
    expect(await linksOf(ids[7]!)).toEqual([]);
    expect((await deliveriesOf(admin.tenantId)).some((row) => row.appointmentId === ids[7])).toBe(false);

    // No dia seguinte volta a enviar.
    const friday = await appointmentFor(admin, at('2031-05-09', '09:00'));
    await round(at('2031-05-08', '10:00'));
    expect(fake.sent).toHaveLength(1);
    expect((await deliveriesOf(admin.tenantId)).find((row) => row.appointmentId === friday.id)).toMatchObject({ status: 'sent' });
  });

  it('não gera link nem mensagem para número sem WhatsApp', async () => {
    const admin = await connected('no-account');
    const without = [] as string[];
    for (const time of ['08:00', '09:00', '10:00']) without.push((await appointmentFor(admin, at('2031-05-08', time))).id);
    const reachable = await appointmentFor(admin, at('2031-05-08', '11:00'));
    fake.answer = (forms) => forms.includes(`+55${reachable.phone}`) ? `55${reachable.phone}@s.whatsapp.net` : null;
    await round(WEDNESDAY, { now: ticking(WEDNESDAY) });
    expect(fake.sent).toHaveLength(1);
    for (const id of without) expect(await linksOf(id)).toEqual([]);
    expect((await deliveriesOf(admin.tenantId)).filter((row) => row.errorCode === 'no_whatsapp').map((row) => [row.status, row.appointmentId]).sort())
      .toEqual(without.map((id) => ['failed', id]).sort());
    expect((await listedAt(admin, WEDNESDAY)).appointments[0]).toMatchObject({ autoDelivery: 'failed', confirmation: { status: 'not_requested' } });
    await round(WEDNESDAY);
    expect(fake.checks).toHaveLength(4);
  });

  it('envia para a forma do número que o WhatsApp reconhece', async () => {
    const admin = await connected('ninth');
    await appointmentFor(admin, at('2031-05-08', '09:00'), '85987654321');
    fake.answer = () => '558587654321@s.whatsapp.net';
    await round(WEDNESDAY);
    expect(fake.checks).toEqual([['+5585987654321', '+558587654321']]);
    await appointmentFor(admin, at('2031-05-08', '10:00'), '8532654321');
    fake.answer = () => '190000000000001@lid';
    await round(WEDNESDAY);
    // Fixo não tem outra forma.
    expect(fake.checks[1]).toEqual(['+558532654321']);
    expect(fake.sent.map((message) => message.phone)).toEqual(['558587654321@s.whatsapp.net', '190000000000001@lid']);
  });

  it('com a consulta do número falhando, não grava nem gasta o envio', async () => {
    const admin = await connected('check-down');
    const ids: string[] = [];
    for (const time of ['08:00', '09:00', '10:00', '11:00']) ids.push((await appointmentFor(admin, at('2031-05-08', time))).id);
    fake.checkFails = true;
    await round(WEDNESDAY);
    expect(fake.checks).toHaveLength(3);
    expect(fake.sent).toHaveLength(0);
    expect(await deliveriesOf(admin.tenantId)).toEqual([]);
    for (const id of ids) expect(await linksOf(id)).toEqual([]);
    fake.checkFails = false;
    await round(WEDNESDAY);
    expect(fake.sent).toHaveLength(4);
  });

  it('um erro do banco depois do envio não vira falha de envio', async () => {
    const admin = await connected('after-send');
    const appointment = await appointmentFor(admin, at('2031-05-08', '09:00'));
    await getDatabase().execute(`create function falha_ao_gravar_envio() returns trigger language plpgsql as $$ begin raise exception 'falha de teste'; end $$`);
    await getDatabase().execute(`create trigger falha_ao_gravar_envio before update on whatsapp_deliveries for each row
      when (new.tenant_id = '${admin.tenantId}' and new.status = 'sent') execute function falha_ao_gravar_envio()`);
    try {
      await round(WEDNESDAY);
    } finally {
      await getDatabase().execute('drop trigger falha_ao_gravar_envio on whatsapp_deliveries');
      await getDatabase().execute('drop function falha_ao_gravar_envio()');
    }
    expect(fake.sent).toHaveLength(1);
    expect(await deliveriesOf(admin.tenantId)).toMatchObject([{ status: 'sending', errorCode: null }]);
    expect((await linksOf(appointment.id))[0]!.revokedAt).toBeNull();
    await round(WEDNESDAY);
    expect(fake.sent).toHaveLength(1);
    expect(await deliveriesOf(admin.tenantId)).toMatchObject([{ status: 'failed', errorCode: 'interrupted' }]);
  });

  it('os envios saem junto com o agendamento, para a 2.2 ainda apagar pacientes', async () => {
    const admin = await connected('rollback');
    const [first] = await getDatabase().insert(patients).values({ tenantId: admin.tenantId, fullName: 'Sem telefone' }).returning({ id: patients.id });
    const startsAt = at('2031-05-08', '09:00');
    const [appointment] = await getDatabase().insert(appointments).values({ tenantId: admin.tenantId, patientId: first!.id, startsAt, endsAt: at('2031-05-08', '10:00'), status: 'planned' }).returning({ id: appointments.id });
    await getDatabase().insert(whatsappDeliveries).values({ tenantId: admin.tenantId, appointmentId: appointment!.id, startsAt, status: 'sent' });
    await getDatabase().delete(appointments).where(eq(appointments.id, appointment!.id));
    expect(await deliveriesOf(admin.tenantId)).toEqual([]);
    const { rows } = await getDatabase().execute(`select confdeltype from pg_constraint where conrelid = 'whatsapp_deliveries'::regclass and contype = 'f'`);
    expect(rows).toEqual([{ confdeltype: 'c' }, { confdeltype: 'c' }]);
  });

  it('a falha de uma clínica não impede as outras', async () => {
    const broken = await connected('broken'), healthy = await connected('healthy');
    await appointmentFor(healthy, at('2031-05-08', '09:00'));
    await getDatabase().update(clinicWhatsapp).set({ tokenCiphertext: 'lixo' }).where(eq(clinicWhatsapp.tenantId, broken.tenantId));
    await round(WEDNESDAY);
    expect(fake.sent).toHaveLength(1);
    expect(logged.some(([event, context]) => event === 'whatsapp.clinic_round_failed' && (context as { tenantId: string }).tenantId === broken.tenantId)).toBe(true);
  });

  it(`envia no máximo ${MAX_PER_CLINIC} por clínica em cada rodada`, async () => {
    const admin = await connected('limit');
    const first = await appointmentFor(admin, at('2031-05-08', '06:00'));
    await getDatabase().insert(appointments).values(Array.from({ length: MAX_PER_CLINIC }, (_, index) => {
      const startsAt = new Date(at('2031-05-08', '08:00').getTime() + index * 600_000);
      return { tenantId: admin.tenantId, patientId: first.patientId, startsAt, endsAt: new Date(startsAt.getTime() + 600_000), status: 'planned', fitIn: true };
    }));
    await round(WEDNESDAY);
    expect(fake.sent).toHaveLength(MAX_PER_CLINIC);
    await round(WEDNESDAY);
    expect(fake.sent).toHaveLength(MAX_PER_CLINIC + 1);
  }, 30_000);

  it('encerrar e apagar a clínica não deixam sessão viva', async () => {
    const operator = await newOperator();
    const admin = await connected('closure');
    const { id } = fake.of(admin.tenantId);
    const input = { tenantId: admin.tenantId, operator: operator.email };
    const longAgo = new Date(Date.now() - 100 * 86_400_000);

    fake.down = true;
    await expect(closeClinic({ ...input, request: 'pedido' }, longAgo)).rejects.toMatchObject({ code: 'WHATSAPP_UNAVAILABLE' });
    expect((await getDatabase().select().from(tenants).where(eq(tenants.id, admin.tenantId)))[0]!.active).toBe(true);
    expect(await getDatabase().select().from(clinicClosures).where(eq(clinicClosures.tenantId, admin.tenantId))).toEqual([]);
    fake.down = false;
    await closeClinic({ ...input, request: 'pedido' }, longAgo);
    expect(await rowOf(admin.tenantId)).toBeUndefined();
    expect(fake.deleted).toEqual([id]);

    // Uma linha que ainda exista na hora de apagar.
    await seedWhatsapp(admin.tenantId);
    const [clinicRow] = await getDatabase().select().from(tenants).where(eq(tenants.id, admin.tenantId));
    const erase = () => eraseClinic(input, async () => ({ clinicName: clinicRow!.name, word: 'APAGAR' }));
    fake.down = true;
    await expect(erase()).rejects.toMatchObject({ code: 'WHATSAPP_UNAVAILABLE' });
    expect(await rowOf(admin.tenantId)).toBeDefined();
    expect((await getDatabase().select().from(clinicClosures).where(and(eq(clinicClosures.tenantId, admin.tenantId))))[0]).toMatchObject({ eraseStartedAt: null, erasedAt: null });
    fake.down = false;
    await erase();
    expect(await getDatabase().select().from(tenants).where(eq(tenants.id, admin.tenantId))).toEqual([]);
    expect(await rowOf(admin.tenantId)).toBeUndefined();

    await getDatabase().delete(clinicClosures).where(eq(clinicClosures.tenantId, admin.tenantId));
    await getDatabase().delete(platformAdmins).where(eq(platformAdmins.id, operator.id));
    tenantIds.splice(tenantIds.indexOf(admin.tenantId), 1);
  }, 30_000);
});
