import { afterAll, beforeAll, expect, it } from 'bun:test';
import { and, eq, inArray } from 'drizzle-orm';
import { buildPixPayload } from '@clinicare/config/pix';
import {
  clinicAuditLog, clinicPixSettings, closeDatabase, comboItems, combos, followupItems, followups, followupSnapshots, getDatabase,
  migrateDatabase, patients, payments, procedures,
} from '@clinicare/db';
import { app } from './app';
import {
  addIntegrationMember, assertSafeIntegrationDatabase, cleanupIntegrationClinics, grantIntegrationPlan, integration,
  provisionIntegrationClinic, type IntegrationClinic,
} from './integration-support';

type Headers_ = Record<string, string>;

const tenantIds: string[] = [];
const KEY = '123e4567-e12b-12d1-a456-426655440000';
const SETTINGS = { keyType: 'random', key: ` ${KEY.toUpperCase()} `, merchantName: 'Clínica Aurora de Estética Avançada', merchantCity: 'São José dos Campos' };

async function call(headers: Headers_, method: string, path: string, body?: unknown) {
  const response = await app.request(path, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await response.text();
  return { status: response.status, body: text.startsWith('{') || text.startsWith('[') ? JSON.parse(text) : null, cache: response.headers.get('cache-control') };
}

async function clinic(label: string, plan: 'standard' | 'pro' | null = 'standard') {
  const created = await provisionIntegrationClinic(app, `pix-${label}`);
  tenantIds.push(created.tenantId);
  if (plan) await grantIntegrationPlan(created.tenantId, plan);
  return created;
}

/** Acompanhamento de combo de R$ 100,00 de um paciente chamado Zulmira. */
async function followupFor(admin: IntegrationClinic) {
  const procedureId = crypto.randomUUID(), comboId = crypto.randomUUID();
  await getDatabase().insert(procedures).values({ id: procedureId, tenantId: admin.tenantId, name: `Procedimento ${procedureId}`, durationMinutes: 30, priceCents: 10_000, sessionSchema: { type: 'object', properties: {} } });
  await getDatabase().insert(combos).values({ id: comboId, tenantId: admin.tenantId, name: `Combo ${comboId}`, priceCents: 10_000 });
  await getDatabase().insert(comboItems).values({ tenantId: admin.tenantId, comboId, procedureId, sessions: 1 });
  const patient = await call(admin.headers(), 'POST', '/api/patients', { fullName: 'Zulmira Quintanilha' });
  const followup = await call(admin.headers(), 'POST', '/api/followups', { patientId: patient.body.id, offerType: 'combo', offerId: comboId });
  expect(followup.status).toBe(201);
  return followup.body.id as string;
}

const charge = (headers: Headers_, followupId: string, amountCents: unknown) => call(headers, 'POST', '/api/payments/pix-charge', { followupId, amountCents });
const pay = (headers: Headers_, followupId: string, amountCents: number) =>
  call(headers, 'POST', '/api/payments', { followupId, amountCents, method: 'pix', idempotencyKey: crypto.randomUUID() });

integration('cobrança por Pix com PostgreSQL', () => {
  let main: IntegrationClinic;
  let other: IntegrationClinic;
  let free: IntegrationClinic;
  let reception: Awaited<ReturnType<typeof addIntegrationMember>>;
  let professional: Awaited<ReturnType<typeof addIntegrationMember>>;

  beforeAll(async () => {
    assertSafeIntegrationDatabase();
    await migrateDatabase();
    main = await clinic('main');
    other = await clinic('other');
    free = await clinic('free', null);
    reception = await addIntegrationMember(app, main.tenantId, 'reception');
    professional = await addIntegrationMember(app, main.tenantId, 'professional');
  });

  afterAll(async () => {
    for (const table of [payments, followupSnapshots, followupItems, followups, comboItems, combos, procedures, patients]) {
      await getDatabase().delete(table).where(inArray(table.tenantId, tenantIds));
    }
    await cleanupIntegrationClinics(tenantIds);
    await closeDatabase();
  });

  it('cobra só com a chave configurada e mostra o que sairá no código', async () => {
    const followupId = await followupFor(main);
    expect((await call(main.headers(), 'GET', '/api/clinic/pix-settings')).body).toEqual({ configured: false });
    expect(await charge(main.headers(), followupId, 100)).toMatchObject({ status: 409, body: { code: 'PIX_NOT_CONFIGURED' } });

    for (const [change, code] of [
      [{ keyType: 'telefone' }, 'PIX_KEY_TYPE_INVALID'], [{ keyType: 'cpf' }, 'PIX_KEY_INVALID'], [{ key: 'x' }, 'PIX_KEY_INVALID'],
      [{ merchantName: '  ' }, 'PIX_MERCHANT_NAME_INVALID'], [{ merchantCity: '' }, 'PIX_MERCHANT_CITY_INVALID'],
    ] as const) {
      expect(await call(main.headers(), 'PUT', '/api/clinic/pix-settings', { ...SETTINGS, ...change })).toMatchObject({ status: 400, body: { code } });
    }
    for (const headers of [reception.headers, professional.headers]) {
      expect(await call(headers, 'PUT', '/api/clinic/pix-settings', SETTINGS)).toMatchObject({ status: 403, body: { code: 'CLINIC_PERMISSION_REQUIRED' } });
      expect(await call(headers, 'DELETE', '/api/clinic/pix-settings')).toMatchObject({ status: 403 });
    }

    const saved = await call(main.headers(), 'PUT', '/api/clinic/pix-settings', SETTINGS);
    expect(saved).toMatchObject({
      status: 200, cache: 'no-store',
      body: {
        configured: true, keyType: 'random', key: KEY, merchantName: SETTINGS.merchantName, merchantCity: SETTINGS.merchantCity,
        qrMerchantName: 'Clinica Aurora de Estetic', qrMerchantCity: 'Sao Jose dos Ca',
        testPayload: buildPixPayload({ key: KEY, merchantName: SETTINGS.merchantName, merchantCity: SETTINGS.merchantCity }),
      },
    });
    expect((await call(main.headers(), 'GET', '/api/clinic/pix-settings')).body).toEqual(saved.body);
    // Quem cobra, mas não gerencia, só sabe que está configurado.
    expect((await call(reception.headers, 'GET', '/api/clinic/pix-settings')).body).toEqual({ configured: true });
    expect((await call(professional.headers, 'GET', '/api/clinic/pix-settings')).status).toBe(403);
    expect((await call(other.headers(), 'GET', '/api/clinic/pix-settings')).body).toEqual({ configured: false });

    const [row] = await getDatabase().select().from(clinicPixSettings).where(eq(clinicPixSettings.tenantId, main.tenantId));
    expect(JSON.stringify(row)).not.toContain(KEY);
    const audit = await getDatabase().select().from(clinicAuditLog)
      .where(and(eq(clinicAuditLog.tenantId, main.tenantId), eq(clinicAuditLog.action, 'clinic.pix.update')));
    expect(audit).toHaveLength(1);
    expect(audit[0]!.detail).toEqual({ keyType: 'random' });
    expect(audit[0]!.actorUserId).toBeTruthy();
  });

  it('confere saldo, clínica e estado como o pagamento, sem gravar nada', async () => {
    const followupId = await followupFor(main);
    for (const amount of [0, -1, 1.5, '100', undefined]) expect((await charge(main.headers(), followupId, amount)).status).toBe(400);

    const created = await charge(reception.headers, followupId, 4_000);
    expect(created).toMatchObject({ status: 200, cache: 'no-store', body: { amountCents: 4_000, merchantName: 'Clinica Aurora de Estetic' } });
    expect(Object.keys(created.body).sort()).toEqual(['amountCents', 'merchantName', 'payload']);
    expect(created.body.payload).toBe(buildPixPayload({ key: KEY, merchantName: SETTINGS.merchantName, merchantCity: SETTINGS.merchantCity, amountCents: 4_000 }));
    expect(created.body.payload).not.toContain('Zulmira');
    expect(await getDatabase().select().from(payments).where(eq(payments.followupId, followupId))).toHaveLength(0);

    const excess = await charge(main.headers(), followupId, 10_001);
    expect(excess.status).toBe(409);
    expect(excess.body.error).toBe((await pay(main.headers(), followupId, 10_001)).body.error);
    expect((await charge(professional.headers, followupId, 100)).status).toBe(403);

    expect((await pay(reception.headers, followupId, 6_000)).status).toBe(201);
    expect((await charge(main.headers(), followupId, 4_001)).status).toBe(409);
    expect((await charge(main.headers(), followupId, 4_000)).status).toBe(200);
    expect((await pay(main.headers(), followupId, 4_000)).status).toBe(201);
    expect((await charge(main.headers(), followupId, 1)).body.error).toBe('Acompanhamento não possui saldo disponível.');

    const cancelled = await followupFor(main);
    expect((await call(main.headers(), 'POST', `/api/followups/${cancelled}/cancel`, { reason: 'desistiu' })).status).toBe(200);
    expect((await charge(main.headers(), cancelled, 100)).body.error).toBe('Acompanhamento cancelado não aceita pagamentos.');
  });

  it('não cobra acompanhamento de outra clínica nem sem o recurso no plano', async () => {
    const followupId = await followupFor(main);
    expect((await call(other.headers(), 'PUT', '/api/clinic/pix-settings', SETTINGS)).status).toBe(200);
    expect((await charge(other.headers(), followupId, 100)).status).toBe(404);
    expect(await charge(free.headers(), followupId, 100)).toMatchObject({ status: 403, body: { code: 'SAAS_CAPABILITY_REQUIRED' } });
  });

  it('remove a configuração e registra quem removeu', async () => {
    expect((await call(other.headers(), 'DELETE', '/api/clinic/pix-settings')).body).toEqual({ configured: false });
    expect((await call(other.headers(), 'DELETE', '/api/clinic/pix-settings')).status).toBe(200);
    const audit = await getDatabase().select().from(clinicAuditLog)
      .where(and(eq(clinicAuditLog.tenantId, other.tenantId), eq(clinicAuditLog.action, 'clinic.pix.remove')));
    expect(audit).toHaveLength(1);
    expect((await call(main.headers(), 'GET', '/api/clinic/pix-settings')).body.configured).toBe(true);
  });
});
