import { afterAll, beforeAll, expect, it } from 'bun:test';
import { eq, inArray } from 'drizzle-orm';
import { clinicSubscriptions, getDatabase, saasPlanRequests, saasSubscriptionEvents } from '@clinicare/db';
import { app } from './app';
import { cleanupIntegrationClinics, grantIntegrationPlan, integration, provisionIntegrationClinic, type IntegrationClinic } from './integration-support';

integration('SaaS plan requests', () => {
  let free: IntegrationClinic;
  let paid: IntegrationClinic;
  let other: IntegrationClinic;
  const post = (clinic: IntegrationClinic, planId: unknown) => app.request('/api/saas/plan-requests', { method: 'POST', headers: clinic.headers(), body: JSON.stringify({ planId }) });
  const subscription = async (clinic: IntegrationClinic) => (await app.request('/api/saas/subscription', { headers: clinic.headers() })).json() as Promise<{ effectivePlan: string; pendingRequest: { requestedPlanId: string } | null }>;

  beforeAll(async () => {
    free = await provisionIntegrationClinic(app, 'plan-request-free');
    paid = await provisionIntegrationClinic(app, 'plan-request-paid');
    other = await provisionIntegrationClinic(app, 'plan-request-other');
    await grantIntegrationPlan(paid.tenantId, 'standard');
  });

  afterAll(async () => {
    const tenantIds = [free, paid, other].filter(Boolean).map((clinic) => clinic.tenantId);
    const db = getDatabase();
    await db.delete(saasPlanRequests).where(inArray(saasPlanRequests.tenantId, tenantIds));
    await db.delete(saasSubscriptionEvents).where(inArray(saasSubscriptionEvents.tenantId, tenantIds));
    await cleanupIntegrationClinics(tenantIds);
  });

  it('requires an authenticated clinic session', async () => {
    const response = await app.request('/api/saas/plan-requests', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ planId: 'standard' }) });
    expect(response.status).toBe(401);
  });

  it('records the request without granting the plan or creating a subscription', async () => {
    const response = await post(free, 'standard');
    expect(response.status).toBe(201);
    expect(await subscription(free)).toMatchObject({ effectivePlan: 'free', pendingRequest: { requestedPlanId: 'standard' } });
    expect(await getDatabase().select().from(clinicSubscriptions).where(eq(clinicSubscriptions.tenantId, free.tenantId))).toHaveLength(0);
    // A capacidade paga continua negada pela API enquanto a solicitação está pendente.
    expect((await app.request('/api/combos', { method: 'POST', headers: free.headers(), body: JSON.stringify({}) })).status).toBe(403);
  });

  it('keeps a single pending request per clinic and isolates it from other clinics', async () => {
    const duplicate = await post(free, 'pro');
    expect(duplicate.status).toBe(409);
    expect(await duplicate.json()).toMatchObject({ code: 'SAAS_PLAN_REQUEST_PENDING' });
    expect((await subscription(other)).pendingRequest).toBeNull();
    expect((await app.request('/api/saas/plan-requests/current', { method: 'DELETE', headers: other.headers() })).status).toBe(404);
  });

  it('lets the clinic withdraw its pending request and ask again', async () => {
    expect((await app.request('/api/saas/plan-requests/current', { method: 'DELETE', headers: free.headers() })).status).toBe(200);
    expect((await subscription(free)).pendingRequest).toBeNull();
    expect((await post(free, 'pro')).status).toBe(201);
    const rows = await getDatabase().select({ status: saasPlanRequests.status }).from(saasPlanRequests).where(eq(saasPlanRequests.tenantId, free.tenantId));
    expect(rows.map((row) => row.status).sort()).toEqual(['pending', 'withdrawn']);
  });

  it('rejects invalid plans and requests that would not change anything', async () => {
    expect((await post(other, 'enterprise')).status).toBe(400);
    expect((await post(other, 42)).status).toBe(400);
    const alreadyFree = await post(other, 'free');
    expect(alreadyFree.status).toBe(409);
    const alreadyActive = await post(paid, 'standard');
    expect(alreadyActive.status).toBe(409);
    expect(await alreadyActive.json()).toMatchObject({ code: 'SAAS_PLAN_ALREADY_CURRENT' });
  });

  it('accepts a request to return to Free from a paid clinic without cancelling the plan', async () => {
    expect((await post(paid, 'free')).status).toBe(201);
    expect(await subscription(paid)).toMatchObject({ effectivePlan: 'standard', pendingRequest: { requestedPlanId: 'free' } });
  });
});
