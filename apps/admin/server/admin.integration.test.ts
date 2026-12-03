import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { and, eq, inArray } from 'drizzle-orm';
import {
  authSessions, authUsers, clinicSubscriptions, getDatabase, platformAdminAuditLog, platformAdmins, saasPlanRequests, saasPlans,
  saasSubscriptionEvents, tenants, userTenantMemberships,
} from '@clinicare/db';
import { createSaasPlanRequest, getSaasSubscription } from '@clinicare/api/src/saas-plans';
import { createPlatformAdmin, setPlatformAdminActive, setPlatformAdminPassword } from './accounts';
import { createAdminApp } from './app';

// Mesma trava dos testes da API: só roda contra PostgreSQL local.
// Esta suíte altera o catálogo compartilhado (preço e disponibilidade) e o restaura no fim:
// não rode em paralelo com a suíte de integração da API no mesmo banco.
const integration = (() => {
  const raw = process.env.DATABASE_URL;
  if (!raw) return describe.skip;
  if (!['localhost', '127.0.0.1', '::1', 'postgres'].includes(new URL(raw).hostname)) throw new Error('Integration tests require a local PostgreSQL DATABASE_URL.');
  return describe;
})();

const ORIGIN = { origin: 'http://127.0.0.1:3100', host: '127.0.0.1:3100', 'content-type': 'application/json' };

integration('platform admin panel', () => {
  const suffix = crypto.randomUUID();
  const email = `platform-${suffix}@example.test`;
  const password = `integration-${suffix}`;
  const tenantId = crypto.randomUUID();
  const otherTenantId = crypto.randomUUID();
  const userId = `admin-panel-user-${suffix}`;
  const app = createAdminApp({ secureCookie: false });
  let adminId = '';
  let cookie = '';
  let originalCatalog: { id: string; priceCents: number | null; billingInterval: string | null; available: boolean }[] = [];

  const call = (path: string, init: { method?: string; body?: unknown; cookie?: string | null } = {}) => app.request(path, {
    method: init.method ?? 'GET',
    headers: { ...ORIGIN, ...(init.cookie === null ? {} : { cookie: init.cookie ?? cookie }) },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const login = async (secret = password) => {
    const response = await app.request('/api/session', { method: 'POST', headers: ORIGIN, body: JSON.stringify({ email, password: secret }) });
    return { response, cookie: response.headers.get('set-cookie')?.split(';', 1)[0] ?? '' };
  };

  beforeAll(async () => {
    const db = getDatabase();
    originalCatalog = await db.select({ id: saasPlans.id, priceCents: saasPlans.priceCents, billingInterval: saasPlans.billingInterval, available: saasPlans.available }).from(saasPlans);
    adminId = (await createPlatformAdmin({ name: 'Integration Operator', email: ` ${email.toUpperCase()} `, password })).id;
    await db.insert(tenants).values([{ id: tenantId, name: `Admin panel clinic ${suffix}` }, { id: otherTenantId, name: `Admin panel other ${suffix}` }]);
    await db.insert(authUsers).values({ id: userId, name: 'Clinic Owner', email: `owner-${suffix}@example.test`, emailVerified: true });
    await db.insert(userTenantMemberships).values({ userId, tenantId, role: 'admin' });
    cookie = (await login()).cookie;
  });

  afterAll(async () => {
    const db = getDatabase();
    const ids = [tenantId, otherTenantId];
    for (const plan of originalCatalog) await db.update(saasPlans).set({ priceCents: plan.priceCents, billingInterval: plan.billingInterval, available: plan.available }).where(eq(saasPlans.id, plan.id));
    await db.delete(saasPlanRequests).where(inArray(saasPlanRequests.tenantId, ids));
    await db.delete(saasSubscriptionEvents).where(inArray(saasSubscriptionEvents.tenantId, ids));
    await db.delete(clinicSubscriptions).where(inArray(clinicSubscriptions.tenantId, ids));
    await db.delete(userTenantMemberships).where(inArray(userTenantMemberships.tenantId, ids));
    await db.delete(authSessions).where(eq(authSessions.userId, userId));
    await db.delete(authUsers).where(eq(authUsers.id, userId));
    await db.delete(platformAdminAuditLog).where(eq(platformAdminAuditLog.adminId, adminId));
    await db.delete(tenants).where(inArray(tenants.id, ids));
    await db.delete(platformAdmins).where(eq(platformAdmins.id, adminId));
  });

  it('authenticates with its own account and an http-only strict cookie', async () => {
    const { response } = await login();
    expect(response.status).toBe(200);
    const setCookie = response.headers.get('set-cookie') ?? '';
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('SameSite=Strict');
    expect(await response.json()).toEqual({ admin: { id: adminId, name: 'Integration Operator', email } });
    expect((await login('wrong-password-123')).response.status).toBe(401);
  });

  it('denies every management route without a valid platform session', async () => {
    for (const [path, method] of [['/api/clinics', 'GET'], [`/api/clinics/${tenantId}`, 'GET'], [`/api/clinics/${tenantId}/subscription`, 'POST'], [`/api/clinics/${tenantId}/active`, 'POST'], ['/api/requests', 'GET'], ['/api/plans', 'GET'], ['/api/plans/standard', 'PUT']] as const) {
      expect((await call(path, { method, cookie: null, body: method === 'GET' ? undefined : {} })).status).toBe(401);
      expect((await call(path, { method, cookie: 'clinicare_admin_session=forged-token', body: method === 'GET' ? undefined : {} })).status).toBe(401);
    }
  });

  it('lists clinics with commercial state and no clinical data', async () => {
    const clinics = await (await call('/api/clinics')).json() as { id: string; effectivePlan: string; subscription: unknown; administrators: { name: string; email: string }[] }[];
    const clinic = clinics.find((entry) => entry.id === tenantId)!;
    expect(clinic).toMatchObject({ effectivePlan: 'free', subscription: null, active: true });
    expect(clinic.administrators).toEqual([{ name: 'Clinic Owner', email: `owner-${suffix}@example.test` }]);
    // O contrato é fechado: campo novo na listagem ou no detalhe precisa passar por este teste.
    expect(Object.keys(clinic).sort()).toEqual(['active', 'administrators', 'createdAt', 'effectivePlan', 'id', 'name', 'pendingRequest', 'subscription']);
    const detail = await (await call(`/api/clinics/${tenantId}`)).json() as Record<string, unknown>;
    expect(Object.keys(detail).sort()).toEqual(['active', 'address', 'administrators', 'cnpj', 'createdAt', 'effectivePlan', 'events', 'id', 'name', 'phone', 'requests', 'subscription']);
    expect((await call('/api/clinics/not-a-uuid')).status).toBe(404);
    expect((await call(`/api/clinics/${crypto.randomUUID()}`)).status).toBe(404);
  });

  it('activates, pauses, resumes and cancels a plan, auditing the platform admin', async () => {
    const change = (body: unknown) => call(`/api/clinics/${tenantId}/subscription`, { method: 'POST', body });
    expect((await change({ planId: 'standard', status: 'paused' })).status).toBe(409);
    expect((await change({ planId: 'free', status: 'active' })).status).toBe(400);
    expect((await change({ planId: 'standard', status: 'expired' })).status).toBe(400);

    expect(await (await change({ planId: 'standard', status: 'active' })).json()).toMatchObject({ effectivePlan: 'standard', subscription: { planId: 'standard', status: 'active' } });
    expect((await change({ planId: 'standard', status: 'active' })).status).toBe(409);
    expect(await (await change({ planId: 'pro', status: 'active' })).json()).toMatchObject({ effectivePlan: 'pro' });
    expect(await (await change({ status: 'paused' })).json()).toMatchObject({ effectivePlan: 'free', subscription: { planId: 'pro', status: 'paused' } });
    expect(await (await change({ planId: 'pro', status: 'active' })).json()).toMatchObject({ effectivePlan: 'pro' });
    expect((await change({ status: 'paused' })).status).toBe(200);
    expect((await change({ status: 'paused' })).status).toBe(409);
    expect((await change({ planId: 'pro', status: 'active' })).status).toBe(200);
    const cancelled = await (await change({ status: 'inactive' })).json() as { effectivePlan: string; subscription: { status: string; endedAt: string | null }; events: { actorName: string; actorKind: string; toStatus: string }[] };
    expect(cancelled).toMatchObject({ effectivePlan: 'free', subscription: { planId: 'pro', status: 'inactive' } });
    expect(cancelled.subscription.endedAt).toBeTruthy();
    expect(cancelled.events).toHaveLength(7);
    expect(cancelled.events.every((event) => event.actorName === 'Integration Operator' && event.actorKind === 'platform')).toBe(true);

    const audit = await getDatabase().select().from(saasSubscriptionEvents).where(eq(saasSubscriptionEvents.tenantId, tenantId));
    expect(audit.every((event) => event.actorPlatformAdminId === adminId && event.actorUserId === null)).toBe(true);
    expect(await getSaasSubscription(otherTenantId)).toMatchObject({ effectivePlan: 'free', subscription: null });
  });

  it('keeps pause, resume and cancel working for a plan withdrawn from the catalog', async () => {
    const db = getDatabase();
    const change = (body: unknown) => call(`/api/clinics/${otherTenantId}/subscription`, { method: 'POST', body });
    expect((await change({ planId: 'standard', status: 'active' })).status).toBe(200);
    await db.update(saasPlans).set({ available: false }).where(eq(saasPlans.id, 'standard'));
    try {
      expect(await (await change({ status: 'paused' })).json()).toMatchObject({ effectivePlan: 'free', subscription: { planId: 'standard', status: 'paused' } });
      expect(await (await change({ planId: 'standard', status: 'active' })).json()).toMatchObject({ effectivePlan: 'standard' });
      // Concessão nova de um plano fora do catálogo continua recusada.
      const refused = await call(`/api/clinics/${tenantId}/subscription`, { method: 'POST', body: { planId: 'standard', status: 'active' } });
      expect(refused.status).toBe(400);
      expect(await refused.json()).toEqual({ error: 'Plano indisponível para concessão comercial.' });
      expect(await (await change({ status: 'inactive' })).json()).toMatchObject({ effectivePlan: 'free', subscription: { status: 'inactive' } });
    } finally {
      await db.update(saasPlans).set({ available: true }).where(eq(saasPlans.id, 'standard'));
    }
  });

  it('serialises concurrent commercial changes on the same clinic', async () => {
    const change = (body: unknown) => call(`/api/clinics/${otherTenantId}/subscription`, { method: 'POST', body });
    const statuses = (await Promise.all([change({ planId: 'pro', status: 'active' }), change({ planId: 'pro', status: 'active' })])).map((response) => response.status).sort();
    expect(statuses).toEqual([200, 409]);
    const open = await getDatabase().select().from(clinicSubscriptions).where(eq(clinicSubscriptions.tenantId, otherTenantId));
    expect(open.filter((row) => row.endedAt === null)).toHaveLength(1);
    const raced = (await Promise.all([change({ status: 'inactive' }), change({ status: 'paused' })])).map((response) => response.status).sort();
    // Pausa antes do cancelamento: as duas valem. Cancelamento antes: a pausa é recusada. Nunca sobra vínculo pago.
    expect([[200, 200], [200, 409]]).toContainEqual(raced);
    expect(await getSaasSubscription(otherTenantId)).toMatchObject({ effectivePlan: 'free', subscription: { status: 'inactive' } });
    const remaining = await getDatabase().select().from(clinicSubscriptions).where(eq(clinicSubscriptions.tenantId, otherTenantId));
    expect(remaining.filter((row) => row.endedAt === null)).toHaveLength(0);
  });

  it('approving a request applies the plan; rejecting leaves access untouched', async () => {
    const rejected = await createSaasPlanRequest({ tenantId, userId, planId: 'standard' });
    expect((await call(`/api/requests/${rejected.id}/resolve`, { method: 'POST', body: { decision: 'maybe' } })).status).toBe(400);
    expect((await call(`/api/requests/${rejected.id}/resolve`, { method: 'POST', body: { decision: 'reject', note: '  sem contato  ' } })).status).toBe(200);
    expect(await getSaasSubscription(tenantId)).toMatchObject({ effectivePlan: 'free', pendingRequest: null });
    expect((await call(`/api/requests/${rejected.id}/resolve`, { method: 'POST', body: { decision: 'approve' } })).status).toBe(409);

    const approved = await createSaasPlanRequest({ tenantId, userId, planId: 'standard' });
    const pending = await (await call('/api/requests?status=pending')).json() as { id: string; clinicName: string; requestedByEmail: string }[];
    expect(pending.find((entry) => entry.id === approved.id)).toMatchObject({ requestedByEmail: `owner-${suffix}@example.test` });
    expect((await call(`/api/requests/${approved.id}/resolve`, { method: 'POST', body: { decision: 'approve' } })).status).toBe(200);
    expect(await getSaasSubscription(tenantId)).toMatchObject({ effectivePlan: 'standard', subscription: { status: 'active' }, pendingRequest: null });

    const backToFree = await createSaasPlanRequest({ tenantId, userId, planId: 'free' });
    expect((await call(`/api/requests/${backToFree.id}/resolve`, { method: 'POST', body: { decision: 'approve' } })).status).toBe(200);
    expect(await getSaasSubscription(tenantId)).toMatchObject({ effectivePlan: 'free', subscription: { planId: 'standard', status: 'inactive' } });

    const rows = await getDatabase().select().from(saasPlanRequests).where(eq(saasPlanRequests.tenantId, tenantId));
    expect(rows.find((row) => row.id === rejected.id)).toMatchObject({ status: 'rejected', resolutionNote: 'sem contato', resolvedByAdminId: adminId });
    expect((await call('/api/requests?status=bogus')).status).toBe(400);
    expect((await call(`/api/requests/${crypto.randomUUID()}/resolve`, { method: 'POST', body: { decision: 'approve' } })).status).toBe(404);
  });

  it('blocks and unblocks a clinic, dropping its open sessions', async () => {
    const db = getDatabase();
    await db.insert(authSessions).values({ id: `session-${suffix}`, userId, token: `token-${suffix}`, expiresAt: new Date(Date.now() + 60_000), createdAt: new Date(), updatedAt: new Date() });
    expect(await (await call(`/api/clinics/${tenantId}/active`, { method: 'POST', body: { active: false } })).json()).toMatchObject({ active: false });
    expect(await db.select().from(authSessions).where(eq(authSessions.userId, userId))).toHaveLength(0);
    expect((await call(`/api/clinics/${tenantId}/active`, { method: 'POST', body: { active: 'yes' } })).status).toBe(400);
    expect(await (await call(`/api/clinics/${tenantId}/active`, { method: 'POST', body: { active: true } })).json()).toMatchObject({ active: true });
    // Repetir o estado atual não gera auditoria; bloquear e desbloquear ficam registrados com o ator.
    expect((await call(`/api/clinics/${tenantId}/active`, { method: 'POST', body: { active: true } })).status).toBe(200);
    const audit = await db.select().from(platformAdminAuditLog).where(eq(platformAdminAuditLog.tenantId, tenantId)).orderBy(platformAdminAuditLog.occurredAt);
    expect(audit.map((entry) => [entry.action, entry.adminId])).toEqual([['clinic.block', adminId], ['clinic.unblock', adminId]]);
  });

  it('edits catalog price and availability with paired validation', async () => {
    const put = (id: string, body: unknown) => call(`/api/plans/${id}`, { method: 'PUT', body });
    expect((await put('standard', { priceCents: 14990, billingInterval: null, available: true })).status).toBe(400);
    expect((await put('standard', { priceCents: -1, billingInterval: 'month', available: true })).status).toBe(400);
    expect((await put('standard', { priceCents: 14990, billingInterval: 'week', available: true })).status).toBe(400);
    expect((await put('free', { priceCents: null, billingInterval: null, available: false })).status).toBe(400);
    expect((await put('enterprise', { priceCents: null, billingInterval: null, available: true })).status).toBe(404);
    const updated = await (await put('standard', { priceCents: 14990, billingInterval: 'month', available: true })).json() as { id: string; priceCents: number | null }[];
    expect(updated.find((plan) => plan.id === 'standard')).toMatchObject({ priceCents: 14990, billingInterval: 'month', available: true });
    // Salvar de novo sem mudar nada não gera segundo registro.
    expect((await put('standard', { priceCents: 14990, billingInterval: 'month', available: true })).status).toBe(200);
    const entries = await getDatabase().select().from(platformAdminAuditLog).where(and(eq(platformAdminAuditLog.planId, 'standard'), eq(platformAdminAuditLog.adminId, adminId)));
    expect(entries).toHaveLength(1);
    const [entry] = entries;
    expect(entry).toMatchObject({ action: 'plan.catalog_update', adminId, detail: { after: { priceCents: 14990, billingInterval: 'month', available: true } } });
  });

  it('ends the session on logout, password change and deactivation', async () => {
    const first = (await login()).cookie;
    expect((await call('/api/session', { cookie: first })).status).toBe(200);
    expect((await call('/api/session', { method: 'DELETE', cookie: first })).status).toBe(200);
    expect((await call('/api/clinics', { cookie: first })).status).toBe(401);

    const second = (await login()).cookie;
    await setPlatformAdminPassword(email, `${password}-rotated`);
    expect((await call('/api/clinics', { cookie: second })).status).toBe(401);
    expect((await login()).response.status).toBe(401);

    const third = (await login(`${password}-rotated`)).cookie;
    await setPlatformAdminActive(email, false);
    expect((await call('/api/clinics', { cookie: third })).status).toBe(401);
    expect((await login(`${password}-rotated`)).response.status).toBe(401);
  });

  it('refuses weak passwords and duplicate accounts', async () => {
    await expect(createPlatformAdmin({ name: 'X', email: `weak-${suffix}@example.test`, password: 'short' })).rejects.toThrow('pelo menos 12');
    await expect(createPlatformAdmin({ name: 'X', email, password })).rejects.toThrow('Já existe');
  });
});
