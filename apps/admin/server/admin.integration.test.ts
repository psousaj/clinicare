import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { and, eq, inArray } from 'drizzle-orm';
import {
  authAccounts, authSessions, authUsers, clinicClosures, clinicEntitlements, clinicStorageUsage, clinicSubscriptions, getDatabase, platformAdminAuditLog, platformAdmins, saasPlanFeatures,
  saasPlanRequests, saasPlans, saasSubscriptionEvents, tenants, userTenantMemberships, migrateDatabase,
} from '@clinicare/db';
import { verifyClinicPassword } from '@clinicare/api/src/admin-commands';
import { closeClinic, reopenClinic } from '@clinicare/api/src/clinic-closure';
import { getAuth } from '@clinicare/api/src/auth';
import { listEntitlements } from '@clinicare/api/src/entitlements';
import { createSaasPlanRequest, getSaasSubscription } from '@clinicare/api/src/saas-plans';
import { createPlatformAdmin, setPlatformAdminActive, setPlatformAdminPassword } from './accounts';
import { createAdminApp } from './app';
import type { PlanEmailMessage } from './plan-email';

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
  // Nenhum teste entrega e-mail de verdade: o envio é substituído por uma caixa de saída em memória.
  const outbox: PlanEmailMessage[] = [];
  let mailerMode: 'deliver' | 'unconfigured' | 'broken' = 'deliver';
  const app = createAdminApp({
    secureCookie: false,
    mailer: async (message) => {
      if (mailerMode === 'broken') throw new Error('delivery failed');
      if (mailerMode === 'unconfigured') return false;
      outbox.push(message);
      return true;
    },
  });
  const createdClinicIds: string[] = [];
  const unverifiedUserId = `admin-panel-unverified-${suffix}`;
  // O login do app precisa de um segredo; o padrão é o mesmo da suíte de integração da API.
  process.env.BETTER_AUTH_SECRET ??= 'clinicare-integration-secret-change-me';
  const signIn = async (address: string, secret: string) => (await getAuth().api.signInEmail({ body: { email: address, password: secret }, asResponse: true })).status;
  const createClinicByPanel = async (label: string) => {
    const response = await app.request('/api/clinics', { method: 'POST', headers: { ...ORIGIN, cookie }, body: JSON.stringify({ clinicName: `${label} ${suffix}`, administratorName: 'Ana Nova', email: `${label.toLowerCase().replace(/\W+/g, '-')}-${suffix}@example.test` }) });
    const created = await response.json() as { clinic: { id: string; name: string }; administrator: { id: string; name: string; email: string }; temporaryPassword: string };
    if (created.clinic?.id) createdClinicIds.push(created.clinic.id);
    return { response, created };
  };
  let adminId = '';
  let cookie = '';
  let originalPlanFeatures: { planId: string; featureId: string }[] = [];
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
    // Em produção quem migra é a API; num banco novo a suíte não pode depender de ela ter rodado antes.
    await migrateDatabase();
    const db = getDatabase();
    originalCatalog = await db.select({ id: saasPlans.id, priceCents: saasPlans.priceCents, billingInterval: saasPlans.billingInterval, available: saasPlans.available }).from(saasPlans);
    originalPlanFeatures = await db.select().from(saasPlanFeatures);
    adminId = (await createPlatformAdmin({ name: 'Integration Operator', email: ` ${email.toUpperCase()} `, password })).id;
    await db.insert(tenants).values([{ id: tenantId, name: `Admin panel clinic ${suffix}` }, { id: otherTenantId, name: `Admin panel other ${suffix}` }]);
    await db.insert(authUsers).values({ id: userId, name: 'Clinic Owner', email: `owner-${suffix}@example.test`, emailVerified: true });
    await db.insert(userTenantMemberships).values({ userId, tenantId, role: 'admin' });
    // A outra clínica só tem administrador com e-mail por confirmar: ele nunca recebe aviso.
    await db.insert(authUsers).values({ id: unverifiedUserId, name: 'Unverified Owner', email: `unverified-${suffix}@example.test`, emailVerified: false });
    await db.insert(userTenantMemberships).values({ userId: unverifiedUserId, tenantId: otherTenantId, role: 'admin' });
    cookie = (await login()).cookie;
  });

  afterAll(async () => {
    const db = getDatabase();
    const ids = [tenantId, otherTenantId, ...createdClinicIds];
    const createdUsers = createdClinicIds.length ? (await db.select({ userId: userTenantMemberships.userId }).from(userTenantMemberships).where(inArray(userTenantMemberships.tenantId, createdClinicIds))).map((row) => row.userId) : [];
    await db.delete(clinicEntitlements).where(inArray(clinicEntitlements.tenantId, ids));
    // A matriz de funcionalidades é compartilhada: volta exatamente ao que era antes da suíte.
    await db.transaction(async (tx) => {
      await tx.delete(saasPlanFeatures);
      await tx.insert(saasPlanFeatures).values(originalPlanFeatures);
    });
    for (const plan of originalCatalog) await db.update(saasPlans).set({ priceCents: plan.priceCents, billingInterval: plan.billingInterval, available: plan.available }).where(eq(saasPlans.id, plan.id));
    await db.delete(saasPlanRequests).where(inArray(saasPlanRequests.tenantId, ids));
    await db.delete(saasSubscriptionEvents).where(inArray(saasSubscriptionEvents.tenantId, ids));
    await db.delete(clinicSubscriptions).where(inArray(clinicSubscriptions.tenantId, ids));
    await db.delete(userTenantMemberships).where(inArray(userTenantMemberships.tenantId, ids));
    await db.delete(authSessions).where(eq(authSessions.userId, userId));
    await db.delete(authUsers).where(inArray(authUsers.id, [userId, unverifiedUserId, ...createdUsers]));
    await db.delete(clinicClosures).where(inArray(clinicClosures.tenantId, ids));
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
    for (const [path, method] of [['/api/clinics', 'GET'], [`/api/clinics/${tenantId}`, 'GET'], [`/api/clinics/${tenantId}/subscription`, 'POST'], [`/api/clinics/${tenantId}/active`, 'POST'], ['/api/requests', 'GET'], ['/api/plans', 'GET'], ['/api/plans/standard', 'PUT'], ['/api/clinics', 'POST'], [`/api/clinics/${tenantId}/administrators/password-reset`, 'POST'], ['/api/features', 'GET'], ['/api/plans/standard/impact', 'GET'], ['/api/plans/standard/features', 'PUT'], [`/api/clinics/${tenantId}/entitlements`, 'GET'], [`/api/clinics/${tenantId}/entitlements/events`, 'PUT'], [`/api/clinics/${tenantId}/entitlements/events`, 'DELETE']] as const) {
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
    expect(Object.keys(clinic).sort()).toEqual(['active', 'administrators', 'createdAt', 'effectivePlan', 'id', 'name', 'pendingRequest', 'storage', 'subscription']);
    const detail = await (await call(`/api/clinics/${tenantId}`)).json() as Record<string, unknown>;
    expect(Object.keys(detail).sort()).toEqual(['active', 'address', 'administrators', 'cnpj', 'createdAt', 'effectivePlan', 'events', 'id', 'name', 'phone', 'requests', 'storage', 'subscription']);
    expect((await call('/api/clinics/not-a-uuid')).status).toBe(404);
    expect((await call(`/api/clinics/${crypto.randomUUID()}`)).status).toBe(404);
  });

  it('shows the measured storage totals of each clinic, and null until it is measured', async () => {
    type Listed = { id: string; storage: unknown };
    const storageOf = async (id: string) => {
      const listed = (await (await call('/api/clinics')).json() as Listed[]).find((entry) => entry.id === id)!;
      const detail = await (await call(`/api/clinics/${id}`)).json() as Listed;
      expect(detail.storage).toEqual(listed.storage);
      return listed.storage;
    };
    expect(await storageOf(tenantId)).toBeNull();
    // Acima de 2^31: o tamanho sai como número, não como o texto que o PostgreSQL devolve para bigint.
    await getDatabase().insert(clinicStorageUsage).values({ tenantId, files: 3, bytes: 5_000_000_000, measuredAt: new Date('2026-05-01T12:00:00Z') });
    expect(await storageOf(tenantId)).toStrictEqual({ files: 3, bytes: 5_000_000_000, measuredAt: '2026-05-01T12:00:00.000Z' });
    expect(await storageOf(otherTenantId)).toBeNull();
    // Medida e sem arquivos não é o mesmo que ainda não medida.
    await getDatabase().insert(clinicStorageUsage).values({ tenantId: otherTenantId, files: 0, bytes: 0, measuredAt: new Date('2026-05-01T12:00:00Z') });
    expect(await storageOf(otherTenantId)).toStrictEqual({ files: 0, bytes: 0, measuredAt: '2026-05-01T12:00:00.000Z' });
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

  it('emails the verified clinic administrators when a paid plan becomes active, and never on pause or cancel', async () => {
    const change = (body: unknown) => call(`/api/clinics/${tenantId}/subscription`, { method: 'POST', body });
    if ((await getSaasSubscription(tenantId)).subscription?.status === 'active') await change({ status: 'inactive' });
    outbox.length = 0;
    const activated = await (await change({ planId: 'pro', status: 'active' })).json() as { planEmail: string; effectivePlan: string };
    expect(activated).toMatchObject({ planEmail: 'sent', effectivePlan: 'pro' });
    expect(outbox).toHaveLength(1);
    expect(outbox[0]).toMatchObject({ to: `owner-${suffix}@example.test`, subject: 'Seu plano Pró está ativo — Clínicare' });
    expect(outbox[0]!.text).toContain(`Admin panel clinic ${suffix}`);
    expect(await (await change({ status: 'paused' })).json()).toMatchObject({ planEmail: null });
    expect(await (await change({ status: 'inactive' })).json()).toMatchObject({ planEmail: null });
    expect(outbox).toHaveLength(1);

    // Falha ou falta de configuração do e-mail nunca desfaz a ativação: o operador é avisado.
    mailerMode = 'broken';
    expect(await (await change({ planId: 'standard', status: 'active' })).json()).toMatchObject({ planEmail: 'failed', effectivePlan: 'standard' });
    await change({ status: 'inactive' });
    mailerMode = 'unconfigured';
    expect(await (await change({ planId: 'standard', status: 'active' })).json()).toMatchObject({ planEmail: 'not_configured', effectivePlan: 'standard' });
    await change({ status: 'inactive' });
    mailerMode = 'deliver';
    outbox.length = 0;
    // Clínica sem administrador de e-mail confirmado não recebe nada.
    const other = await (await call(`/api/clinics/${otherTenantId}/subscription`, { method: 'POST', body: { planId: 'standard', status: 'active' } })).json() as { planEmail: string };
    expect(other.planEmail).toBe('no_recipient');
    await call(`/api/clinics/${otherTenantId}/subscription`, { method: 'POST', body: { status: 'inactive' } });

    expect(outbox).toHaveLength(0);
    // Clínica bloqueada não é avisada: ninguém ali consegue entrar.
    await call(`/api/clinics/${tenantId}/active`, { method: 'POST', body: { active: false } });
    expect(await (await change({ planId: 'standard', status: 'active' })).json()).toMatchObject({ planEmail: 'clinic_blocked', effectivePlan: 'standard' });
    expect(outbox).toHaveLength(0);
    await change({ status: 'inactive' });
    await call(`/api/clinics/${tenantId}/active`, { method: 'POST', body: { active: true } });

    // Aprovar uma solicitação também avisa.
    outbox.length = 0;
    const request = await createSaasPlanRequest({ tenantId, userId, planId: 'standard' });
    expect(await (await call(`/api/requests/${request.id}/resolve`, { method: 'POST', body: { decision: 'approve' } })).json()).toMatchObject({ status: 'approved', planEmail: 'sent' });
    expect(outbox.map((message) => message.subject)).toEqual(['Seu plano Standard está ativo — Clínicare']);
    await change({ status: 'inactive' });
  });

  it('creates a clinic with its first administrator and a one-time temporary password', async () => {
    const db = getDatabase();
    const create = (body: unknown) => call('/api/clinics', { method: 'POST', body });
    expect((await create({ clinicName: ' ', administratorName: 'Ana', email: `x-${suffix}@example.test` })).status).toBe(400);
    // Endereços que o login do app recusaria são barrados aqui, antes de existir uma conta que não entra.
    for (const bad of ['sem-arroba', 'joão@clinica.com.br', 'ana@clinica.c', 'ana..b@clinica.com']) expect((await create({ clinicName: 'Clínica Nova', administratorName: 'Ana', email: bad })).status).toBe(400);
    // E-mail já em uso é recusado sem deixar clínica órfã.
    expect((await create({ clinicName: `Orphan ${suffix}`, administratorName: 'Ana', email: `OWNER-${suffix}@example.test` })).status).toBe(409);
    expect(await db.select({ id: tenants.id }).from(tenants).where(eq(tenants.name, `Orphan ${suffix}`))).toHaveLength(0);

    const { response, created } = await createClinicByPanel('Created by panel');
    expect(response.status).toBe(201);
    const email = `created-by-panel-${suffix}@example.test`;
    expect(created).toMatchObject({ clinic: { name: `Created by panel ${suffix}` }, administrator: { name: 'Ana Nova', email } });
    expect(created.temporaryPassword.length).toBeGreaterThanOrEqual(16);
    expect(await (await call(`/api/clinics/${created.clinic.id}`)).json()).toMatchObject({
      effectivePlan: 'free', active: true, subscription: null, administrators: [{ id: created.administrator.id, email, emailVerified: false }],
    });

    const [account] = await db.select().from(authAccounts).where(eq(authAccounts.userId, created.administrator.id));
    expect(account).toMatchObject({ providerId: 'credential', accountId: created.administrator.id });
    expect(account!.password).not.toContain(created.temporaryPassword);
    expect(await verifyClinicPassword(account!.password!, created.temporaryPassword)).toBe(true);
    // O login do próprio app aceita a senha provisória (e só para na confirmação de e-mail); senha errada é recusada.
    expect(await signIn(email, created.temporaryPassword)).toBe(403);
    expect(await signIn(email, `${created.temporaryPassword}x`)).toBe(401);
    const [user] = await db.select().from(authUsers).where(eq(authUsers.id, created.administrator.id));
    expect(user).toMatchObject({ initialPasswordChoice: 'pending', emailVerified: false });
    const audit = await db.select().from(platformAdminAuditLog).where(eq(platformAdminAuditLog.tenantId, created.clinic.id));
    expect(audit).toMatchObject([{ action: 'clinic.create', adminId, detail: { administratorEmail: email } }]);
    expect(JSON.stringify(audit)).not.toContain(created.temporaryPassword);
  });

  it('resets a clinic administrator password, dropping sessions, only inside that clinic', async () => {
    const db = getDatabase();
    const reset = (clinicId: string, body: unknown) => call(`/api/clinics/${clinicId}/administrators/password-reset`, { method: 'POST', body });
    const { created } = await createClinicByPanel('Reset target');
    const clinicId = created.clinic.id;
    const memberId = created.administrator.id;
    const email = created.administrator.email;
    await db.update(authUsers).set({ initialPasswordChoice: 'declined' }).where(eq(authUsers.id, memberId));
    await db.insert(authSessions).values({ id: crypto.randomUUID(), token: crypto.randomUUID(), userId: memberId, expiresAt: new Date(Date.now() + 60_000) });

    // Administrador de outra clínica, usuário inexistente e conta sem credencial são recusados sem efeito.
    expect((await reset(tenantId, { userId: memberId })).status).toBe(404);
    expect((await reset(clinicId, { userId: 'no-such-user' })).status).toBe(404);
    expect((await reset(clinicId, {})).status).toBe(400);
    expect((await reset(tenantId, { userId })).status).toBe(409);
    expect((await db.select().from(authSessions).where(eq(authSessions.userId, memberId)))).toHaveLength(1);
    expect(await signIn(email, created.temporaryPassword)).toBe(403);

    const response = await reset(clinicId, { userId: memberId });
    expect(response.status).toBe(200);
    const result = await response.json() as { temporaryPassword: string; administrator: { email: string } };
    expect(result.administrator.email).toBe(email);
    expect(result.temporaryPassword).not.toBe(created.temporaryPassword);
    // A senha antiga deixa de valer no login do app e a nova passa a valer.
    expect(await signIn(email, created.temporaryPassword)).toBe(401);
    expect(await signIn(email, result.temporaryPassword)).toBe(403);
    expect((await db.select().from(authSessions).where(eq(authSessions.userId, memberId)))).toHaveLength(0);
    expect((await db.select().from(authUsers).where(eq(authUsers.id, memberId)))[0]).toMatchObject({ initialPasswordChoice: 'pending' });
    const audit = await db.select().from(platformAdminAuditLog).where(and(eq(platformAdminAuditLog.tenantId, clinicId), eq(platformAdminAuditLog.action, 'clinic.password_reset')));
    expect(audit).toMatchObject([{ adminId, detail: { administratorEmail: email } }]);
    expect(JSON.stringify(audit)).not.toContain(result.temporaryPassword);
  });

  it('blocks and unblocks a clinic, dropping its open sessions', async () => {
    const auditBefore = (await getDatabase().select({ id: platformAdminAuditLog.id }).from(platformAdminAuditLog).where(eq(platformAdminAuditLog.tenantId, tenantId))).length;
    const db = getDatabase();
    await db.insert(authSessions).values({ id: `session-${suffix}`, userId, token: `token-${suffix}`, expiresAt: new Date(Date.now() + 60_000), createdAt: new Date(), updatedAt: new Date() });
    expect(await (await call(`/api/clinics/${tenantId}/active`, { method: 'POST', body: { active: false } })).json()).toMatchObject({ active: false });
    expect(await db.select().from(authSessions).where(eq(authSessions.userId, userId))).toHaveLength(0);
    expect((await call(`/api/clinics/${tenantId}/active`, { method: 'POST', body: { active: 'yes' } })).status).toBe(400);
    expect(await (await call(`/api/clinics/${tenantId}/active`, { method: 'POST', body: { active: true } })).json()).toMatchObject({ active: true });
    // Repetir o estado atual não gera auditoria; bloquear e desbloquear ficam registrados com o ator.
    expect((await call(`/api/clinics/${tenantId}/active`, { method: 'POST', body: { active: true } })).status).toBe(200);
    const audit = await db.select().from(platformAdminAuditLog).where(eq(platformAdminAuditLog.tenantId, tenantId)).orderBy(platformAdminAuditLog.occurredAt);
    // Só os registros deste teste: outro caso também bloqueia esta clínica.
    expect(audit.slice(auditBefore).map((entry) => [entry.action, entry.adminId])).toEqual([['clinic.block', adminId], ['clinic.unblock', adminId]]);
  });

  it('refuses to unblock a clinic that is being closed', async () => {
    await closeClinic({ tenantId, request: 'e-mail de 2026-12-25', operator: email });
    const refused = await call(`/api/clinics/${tenantId}/active`, { method: 'POST', body: { active: true } });
    expect(refused.status).toBe(409);
    expect((await refused.json() as { error: string }).error).toContain('em encerramento');
    expect(await (await call(`/api/clinics/${tenantId}`)).json()).toMatchObject({ active: false });
    await reopenClinic({ tenantId, operator: email });
    expect((await call(`/api/clinics/${tenantId}/active`, { method: 'POST', body: { active: false } })).status).toBe(200);
    expect((await call(`/api/clinics/${tenantId}/active`, { method: 'POST', body: { active: true } })).status).toBe(200);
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
    const entries = await getDatabase().select().from(platformAdminAuditLog).where(and(eq(platformAdminAuditLog.planId, 'standard'), eq(platformAdminAuditLog.adminId, adminId), eq(platformAdminAuditLog.action, 'plan.catalog_update')));
    expect(entries).toHaveLength(1);
    const [entry] = entries;
    expect(entry).toMatchObject({ action: 'plan.catalog_update', adminId, detail: { after: { priceCents: 14990, billingInterval: 'month', available: true } } });
  });

  const catalogFeatures = async (planId: string) => ((await (await call('/api/plans')).json()) as { id: string; capabilities: string[] }[]).find((plan) => plan.id === planId)!.capabilities;

  it('lists the fixed feature catalog and the number of clinics a plan edit affects', async () => {
    const features = await (await call('/api/features')).json() as { id: string; name: string; description: string }[];
    expect(features.find((feature) => feature.id === 'contracts.editor')).toMatchObject({ name: expect.any(String), description: expect.any(String) });
    expect(Object.keys(features[0]!).sort()).toEqual(['description', 'id', 'name']);

    const impact = async (planId: string) => ((await (await call(`/api/plans/${planId}/impact`)).json()) as { clinics: number }).clinics;
    expect((await call('/api/plans/enterprise/impact')).status).toBe(404);
    const { created } = await createClinicByPanel('Impact target');
    const freeBefore = await impact('free');
    const standardBefore = await impact('standard');
    expect((await call(`/api/clinics/${created.clinic.id}/subscription`, { method: 'POST', body: { planId: 'standard', status: 'active' } })).status).toBe(200);
    expect(await impact('standard')).toBe(standardBefore + 1);
    expect(await impact('free')).toBe(freeBefore - 1);
    // Pausar devolve a clínica ao Free: o impacto segue o plano efetivo, não o vínculo.
    await call(`/api/clinics/${created.clinic.id}/subscription`, { method: 'POST', body: { status: 'paused' } });
    expect(await impact('standard')).toBe(standardBefore);
    expect(await impact('free')).toBe(freeBefore);
  });

  it('edits a plan matrix with validation, audit and effect on the clinics of that plan', async () => {
    const db = getDatabase();
    const put = (planId: string, body: unknown) => call(`/api/plans/${planId}/features`, { method: 'PUT', body });
    const standard = await catalogFeatures('standard');
    const pro = await catalogFeatures('pro');
    const free = await catalogFeatures('free');
    const extra = pro.find((feature) => !standard.includes(feature))!;
    const lowerOnly = free[0]!;

    expect((await put('enterprise', { features: [] })).status).toBe(404);
    expect((await put('standard', {})).status).toBe(400);
    expect((await put('standard', { features: 'events' })).status).toBe(400);
    expect((await put('standard', { features: [1] })).status).toBe(400);
    const outside = await put('standard', { features: [...standard, 'not.in.catalog'] });
    expect(outside.status).toBe(400);
    expect(await outside.json()).toEqual({ error: 'Funcionalidade fora do catálogo: not.in.catalog.' });
    // Regra cumulativa: Standard não pode perder o que o Free tem, nem o Pró pode perder o que o Standard tem.
    const noLower = await put('standard', { features: standard.filter((feature) => feature !== lowerOnly) });
    expect(noLower.status).toBe(400);
    expect(((await noLower.json()) as { error: string }).error).toContain('um plano superior inclui tudo do inferior');
    expect((await put('pro', { features: pro.filter((feature) => standard.includes(feature) && feature !== standard[0]) })).status).toBe(400);
    // O Free não perde o que já oferece.
    const freeLoss = await put('free', { features: free.slice(1) });
    expect(freeLoss.status).toBe(400);
    expect(((await freeLoss.json()) as { error: string }).error).toContain('O Free não pode perder');
    expect(await catalogFeatures('standard')).toEqual(standard);

    const { created } = await createClinicByPanel('Matrix target');
    const clinicId = created.clinic.id;
    await call(`/api/clinics/${clinicId}/subscription`, { method: 'POST', body: { planId: 'standard', status: 'active' } });
    expect((await getSaasSubscription(clinicId)).entitlements).not.toContain(extra);
    const auditBefore = (await db.select().from(platformAdminAuditLog).where(and(eq(platformAdminAuditLog.planId, 'standard'), eq(platformAdminAuditLog.action, 'plan.features_update')))).length;

    const updated = await put('standard', { features: [...standard, extra, extra] });
    expect(updated.status).toBe(200);
    expect(((await updated.json()) as { id: string; capabilities: string[] }[]).find((plan) => plan.id === 'standard')!.capabilities).toEqual([...standard, extra].sort());
    expect((await getSaasSubscription(clinicId)).entitlements).toContain(extra);
    // Repetir a mesma matriz não grava outro registro.
    expect((await put('standard', { features: [extra, ...standard] })).status).toBe(200);
    const entries = (await db.select().from(platformAdminAuditLog).where(and(eq(platformAdminAuditLog.planId, 'standard'), eq(platformAdminAuditLog.action, 'plan.features_update')))).slice(auditBefore);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ adminId, tenantId: null, detail: { before: [...standard].sort(), after: [...standard, extra].sort() } });

    expect((await put('standard', { features: standard })).status).toBe(200);
    expect((await getSaasSubscription(clinicId)).entitlements).not.toContain(extra);
  });

  it('grants, revokes and removes clinic exceptions with validation, audit and tenant isolation', async () => {
    const db = getDatabase();
    const { created: a } = await createClinicByPanel('Exception A');
    const { created: b } = await createClinicByPanel('Exception B');
    const path = (clinicId: string, featureId: string) => `/api/clinics/${clinicId}/entitlements/${featureId}`;
    type Row = { id: string; name: string; inPlan: boolean; override: { mode: string; reason: string; expiresAt: string | null; expired: boolean } | null; effective: boolean };
    const rows = async (clinicId: string) => ((await (await call(`/api/clinics/${clinicId}/entitlements`)).json()) as { features: Row[] }).features;
    const row = async (clinicId: string, featureId: string) => (await rows(clinicId)).find((entry) => entry.id === featureId)!;
    const entitlementsOf = async (clinicId: string) => await listEntitlements(clinicId) as string[];
    const free = await catalogFeatures('free');
    const basic = free[0]!;
    const futureDate = new Date(Date.now() + 86_400_000).toISOString();

    expect(await row(a.clinic.id, 'contracts.editor')).toMatchObject({ inPlan: false, override: null, effective: false });
    expect(await row(a.clinic.id, basic)).toMatchObject({ inPlan: true, override: null, effective: true });

    // Validações: modo, motivo, expiração, funcionalidade e clínica.
    const set = (clinicId: string, featureId: string, body: unknown) => call(path(clinicId, featureId), { method: 'PUT', body });
    expect((await set(a.clinic.id, 'contracts.editor', { mode: 'inherit', reason: 'x' })).status).toBe(400);
    expect((await set(a.clinic.id, 'contracts.editor', { mode: 'grant', reason: '   ' })).status).toBe(400);
    expect((await set(a.clinic.id, 'contracts.editor', { mode: 'grant' })).status).toBe(400);
    expect((await set(a.clinic.id, 'contracts.editor', { mode: 'grant', reason: 'x', expiresAt: new Date(Date.now() - 1000).toISOString() })).status).toBe(400);
    expect((await set(a.clinic.id, 'contracts.editor', { mode: 'grant', reason: 'x', expiresAt: 'amanhã' })).status).toBe(400);
    expect((await set(a.clinic.id, 'not.in.catalog', { mode: 'grant', reason: 'x' })).status).toBe(404);
    expect((await set(crypto.randomUUID(), 'contracts.editor', { mode: 'grant', reason: 'x' })).status).toBe(404);
    expect((await set('not-a-uuid', 'contracts.editor', { mode: 'grant', reason: 'x' })).status).toBe(404);
    expect((await call(`/api/clinics/${crypto.randomUUID()}/entitlements`)).status).toBe(404);
    expect(await db.select().from(clinicEntitlements).where(eq(clinicEntitlements.tenantId, a.clinic.id))).toHaveLength(0);

    // Liberar: a clínica A ganha o editor sem plano; a B não muda.
    const granted = await set(a.clinic.id, 'contracts.editor', { mode: 'grant', reason: '  bônus de lançamento ', expiresAt: futureDate });
    expect(granted.status).toBe(200);
    expect(((await granted.json()) as { features: Row[] }).features.find((entry) => entry.id === 'contracts.editor')).toMatchObject({
      inPlan: false, effective: true, override: { mode: 'grant', reason: 'bônus de lançamento', expiresAt: futureDate, expired: false },
    });
    expect((await getSaasSubscription(a.clinic.id)).entitlements).toContain('contracts.editor');
    expect(await entitlementsOf(a.clinic.id)).toContain('contracts.editor');
    expect(await entitlementsOf(b.clinic.id)).not.toContain('contracts.editor');
    expect(await row(b.clinic.id, 'contracts.editor')).toMatchObject({ override: null, effective: false });
    const [stored] = await db.select().from(clinicEntitlements).where(eq(clinicEntitlements.tenantId, a.clinic.id));
    expect(stored).toMatchObject({ featureId: 'contracts.editor', mode: 'grant', createdByAdminId: adminId });

    // Bloquear algo do plano vence o plano; trocar o modo atualiza a mesma exceção (upsert), sem duplicar.
    expect((await set(a.clinic.id, basic, { mode: 'revoke', reason: 'inadimplência' })).status).toBe(200);
    expect(await row(a.clinic.id, basic)).toMatchObject({ inPlan: true, effective: false, override: { mode: 'revoke', expiresAt: null } });
    expect(await entitlementsOf(a.clinic.id)).not.toContain(basic);
    expect(await entitlementsOf(b.clinic.id)).toContain(basic);
    expect((await set(a.clinic.id, 'contracts.editor', { mode: 'revoke', reason: 'revisto' })).status).toBe(200);
    expect(await row(a.clinic.id, 'contracts.editor')).toMatchObject({ effective: false, override: { mode: 'revoke' } });
    expect(await db.select().from(clinicEntitlements).where(and(eq(clinicEntitlements.tenantId, a.clinic.id), eq(clinicEntitlements.featureId, 'contracts.editor')))).toHaveLength(1);
    // O mesmo estado de novo não gera auditoria.
    expect((await set(a.clinic.id, 'contracts.editor', { mode: 'revoke', reason: 'revisto' })).status).toBe(200);

    // Exceção vencida é ignorada no cálculo e aparece como expirada.
    await db.insert(clinicEntitlements).values({ tenantId: b.clinic.id, featureId: 'events', mode: 'grant', reason: 'teste vencido', expiresAt: new Date(Date.now() - 60_000), createdByAdminId: adminId });
    expect(await row(b.clinic.id, 'events')).toMatchObject({ effective: false, override: { mode: 'grant', expired: true } });
    expect(await entitlementsOf(b.clinic.id)).not.toContain('events');

    const audit = await db.select().from(platformAdminAuditLog).where(and(eq(platformAdminAuditLog.tenantId, a.clinic.id), eq(platformAdminAuditLog.action, 'clinic.entitlement_set'))).orderBy(platformAdminAuditLog.occurredAt);
    expect(audit.map((entry) => entry.adminId)).toEqual([adminId, adminId, adminId]);
    expect(audit[0]!.detail).toEqual({ featureId: 'contracts.editor', before: null, after: { mode: 'grant', reason: 'bônus de lançamento', expiresAt: futureDate } });
    expect(audit[2]!.detail).toEqual({ featureId: 'contracts.editor', before: { mode: 'grant', reason: 'bônus de lançamento', expiresAt: futureDate }, after: { mode: 'revoke', reason: 'revisto', expiresAt: null } });
    expect(await db.select().from(platformAdminAuditLog).where(eq(platformAdminAuditLog.tenantId, b.clinic.id))).toMatchObject([{ action: 'clinic.create' }]);

    // Herdar do plano: remove a exceção e audita; remover de novo é 404.
    const removed = await call(path(a.clinic.id, basic), { method: 'DELETE' });
    expect(removed.status).toBe(200);
    expect(((await removed.json()) as { features: Row[] }).features.find((entry) => entry.id === basic)).toMatchObject({ override: null, effective: true });
    expect(await entitlementsOf(a.clinic.id)).toContain(basic);
    expect((await call(path(a.clinic.id, basic), { method: 'DELETE' })).status).toBe(404);
    expect((await call(path(b.clinic.id, basic), { method: 'DELETE' })).status).toBe(404);
    expect((await call(path(crypto.randomUUID(), basic), { method: 'DELETE' })).status).toBe(404);
    const removals = await db.select().from(platformAdminAuditLog).where(and(eq(platformAdminAuditLog.tenantId, a.clinic.id), eq(platformAdminAuditLog.action, 'clinic.entitlement_remove')));
    expect(removals).toMatchObject([{ adminId, detail: { featureId: basic, before: { mode: 'revoke', reason: 'inadimplência', expiresAt: null }, after: null } }]);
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
