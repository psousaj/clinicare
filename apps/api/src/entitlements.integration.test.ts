import { afterAll, beforeAll, expect, it } from 'bun:test';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { clinicEntitlements, clinicSubscriptions, closeDatabase, getDatabase, migrateDatabase, platformAdmins, saasFeatures, saasPlanFeatures, saasPlans } from '@clinicare/db';
import { app } from './app';
import { hasEntitlement, listEntitlements, requireEntitlement } from './entitlements';
import { assertSafeIntegrationDatabase, cleanupIntegrationClinics, grantIntegrationPlan, integration, provisionIntegrationClinic, type IntegrationClinic } from './integration-support';
import { listSaasPlans } from './saas-plans';

// Matriz da migration 0037, cópia literal: a 0043 precisa preservá-la e só acrescentar `contracts.editor`.
const FREE_0037 = ['dashboard.upcoming_sessions', 'dashboard.recent_patients', 'patients.crud', 'attendances.single_sessions', 'appointments.single_sessions', 'catalog.single_procedures', 'anamnesis.in_clinic', 'finance.single_session_payments', 'contracts.docx_import', 'documents.historical_read', 'settings.clinic_account'];
const STANDARD_0037 = [...FREE_0037, 'dashboard.document_tasks', 'patient.session_photos', 'patient.custom_fields', 'followups', 'appointments.followup_sessions', 'catalog.combos', 'catalog.clinical_plans', 'anamnesis.public_links', 'contracts.generation', 'contracts.patient_signatures', 'finance.followups'];
const PRO_0037 = [...STANDARD_0037, 'events', 'patient.relationship_indicators', 'signatures.govbr'];
// Planos depois das migrations posteriores: 0043 (editor de contratos), 0044 (equipe), 0047 (Pix) e 0048 (confirmação), em Standard e Pró;
// 0049 (financeiro completo), 0050 (CRM), 0051 (radar), 0052 (site) e 0053 (mapa de aplicações), só no Pró.
// 0054 (2.1): vencimentos, anexos e evolução em Standard e Pró; orçamento só no Pró.
const ADDED = ['contracts.editor', 'team.members', 'finance.pix_charge', 'appointments.patient_confirmation', 'finance.installments', 'patient.attachments', 'patient.clinical_notes'];
const STANDARD_CURRENT = [...STANDARD_0037, ...ADDED];
const PRO_CURRENT = [...PRO_0037, ...ADDED, 'finance.reports', 'crm.pipeline', 'crm.recovery', 'clinic.website', 'clinical.application_map', 'sales.quotes', 'whatsapp.automation'];

integration('Entitlements by feature with PostgreSQL', () => {
  let free: IntegrationClinic;
  let standardA: IntegrationClinic;
  let standardB: IntegrationClinic;
  let adminId: string;
  const tenantIds: string[] = [];

  const setOverride = (tenantId: string, featureId: string, mode: 'grant' | 'revoke', expiresAt: Date | null = null) => getDatabase().insert(clinicEntitlements)
    .values({ tenantId, featureId, mode, reason: 'Teste de integração', expiresAt, createdByAdminId: adminId })
    .onConflictDoUpdate({ target: [clinicEntitlements.tenantId, clinicEntitlements.featureId], set: { mode, expiresAt } });
  const clearOverrides = () => getDatabase().delete(clinicEntitlements).where(inArray(clinicEntitlements.tenantId, tenantIds));
  const publish = (clinic: IntegrationClinic) => app.request(`/api/contracts/${crypto.randomUUID()}/publish`, { method: 'POST', headers: clinic.headers(), body: '{}' });
  const events = (clinic: IntegrationClinic) => app.request('/api/events', { headers: clinic.headers() });

  beforeAll(async () => {
    assertSafeIntegrationDatabase();
    await migrateDatabase();
    free = await provisionIntegrationClinic(app, 'entitlements-free');
    standardA = await provisionIntegrationClinic(app, 'entitlements-standard-a');
    standardB = await provisionIntegrationClinic(app, 'entitlements-standard-b');
    tenantIds.push(free.tenantId, standardA.tenantId, standardB.tenantId);
    await grantIntegrationPlan(standardA.tenantId, 'standard');
    await grantIntegrationPlan(standardB.tenantId, 'standard');
    const email = `entitlements-operator-${crypto.randomUUID()}@example.test`;
    adminId = (await getDatabase().insert(platformAdmins).values({ name: 'Entitlements operator', email, passwordHash: 'not-a-login' }).returning({ id: platformAdmins.id }))[0]!.id;
  });

  afterAll(async () => {
    await clearOverrides();
    await cleanupIntegrationClinics(tenantIds);
    await getDatabase().delete(platformAdmins).where(eq(platformAdmins.id, adminId));
    await closeDatabase();
  });

  it('migrates the plan matrix exactly and adds contracts.editor and team.members to Standard and Pró', async () => {
    const rows = await getDatabase().select().from(saasPlanFeatures);
    const byPlan = (planId: string) => rows.filter((row) => row.planId === planId).map((row) => row.featureId).sort();
    expect(byPlan('free')).toEqual([...FREE_0037].sort());
    expect(byPlan('standard')).toEqual([...STANDARD_CURRENT].sort());
    expect(byPlan('pro')).toEqual(PRO_CURRENT.sort());
    const catalog = (await getDatabase().select({ id: saasFeatures.id }).from(saasFeatures)).map((row) => row.id).sort();
    expect(catalog).toEqual(PRO_CURRENT.sort());
    // A coluna jsonb deixou de existir: a tabela é a única fonte da matriz.
    const columns = await getDatabase().execute(sql`select column_name from information_schema.columns where table_name = 'saas_plans' and column_name = 'capabilities'`);
    expect(columns.rows).toHaveLength(0);
    expect((await getDatabase().select({ id: saasPlans.id }).from(saasPlans)).map((row) => row.id).sort()).toEqual(['free', 'pro', 'standard']);
  });

  it('derives GET /api/saas/plans capabilities from the table', async () => {
    const response = await app.request('/api/saas/plans');
    expect(response.status).toBe(200);
    const plans = await response.json() as Array<{ id: string; capabilities: string[] }>;
    expect(plans.map((plan) => plan.id)).toEqual(['free', 'standard', 'pro']);
    expect(plans[0]!.capabilities).toEqual([...FREE_0037].sort());
    expect(plans[1]!.capabilities).toEqual([...STANDARD_CURRENT].sort());
    expect(plans[2]!.capabilities).toEqual(PRO_CURRENT.sort());
    expect((await listSaasPlans()).map((plan) => plan.id)).toEqual(['free', 'standard', 'pro']);
  });

  it('exposes entitlements in GET /api/saas/subscription', async () => {
    await clearOverrides();
    const freeBody = await (await app.request('/api/saas/subscription', { headers: free.headers() })).json() as { effectivePlan: string; entitlements: string[]; planFeatures: string[] };
    expect(freeBody.effectivePlan).toBe('free');
    expect(freeBody.entitlements).toEqual([...FREE_0037].sort());
    const standardBody = await (await app.request('/api/saas/subscription', { headers: standardA.headers() })).json() as { effectivePlan: string; entitlements: string[]; planFeatures: string[] };
    expect(standardBody.entitlements).toEqual([...STANDARD_CURRENT].sort());
    expect(standardBody.entitlements).toContain('contracts.editor');
    expect(freeBody.entitlements).not.toContain('contracts.editor');
    // Sem exceções, `planFeatures` (plano efetivo, ordenado) coincide com `entitlements`.
    expect(freeBody.planFeatures).toEqual([...FREE_0037].sort());
    expect(standardBody.planFeatures).toEqual([...STANDARD_CURRENT].sort());

    await setOverride(free.tenantId, 'events', 'grant');
    await setOverride(standardA.tenantId, 'contracts.editor', 'revoke');
    const grantedFree = await (await app.request('/api/saas/subscription', { headers: free.headers() })).json() as { entitlements: string[]; planFeatures: string[] };
    expect(grantedFree.entitlements).toContain('events');
    // `grant` libera por exceção: a funcionalidade não pertence ao plano efetivo.
    expect(grantedFree.planFeatures).not.toContain('events');
    expect(grantedFree.planFeatures).toEqual([...FREE_0037].sort());
    const revokedStandard = await (await app.request('/api/saas/subscription', { headers: standardA.headers() })).json() as { entitlements: string[]; planFeatures: string[] };
    expect(revokedStandard.entitlements).not.toContain('contracts.editor');
    expect(revokedStandard.entitlements).toContain('contracts.generation');
    // `revoke` retira por exceção: a funcionalidade continua no plano efetivo.
    expect(revokedStandard.planFeatures).toContain('contracts.editor');
    expect(revokedStandard.planFeatures).toEqual([...STANDARD_CURRENT].sort());
    await clearOverrides();
  });

  it('revoke of contracts.generation blocks publish only on the clinic that received it', async () => {
    await clearOverrides();
    // Sem exceção, nenhuma das duas é barrada pela funcionalidade (o contrato aleatório não existe).
    expect((await publish(standardA)).status).not.toBe(403);
    expect((await publish(standardB)).status).not.toBe(403);

    await setOverride(standardA.tenantId, 'contracts.generation', 'revoke');
    const blocked = await publish(standardA);
    expect(blocked.status).toBe(403);
    expect(await blocked.json()).toEqual({ error: 'Este recurso não está incluído no plano da clínica.', code: 'SAAS_CAPABILITY_REQUIRED' });
    expect((await publish(standardB)).status).not.toBe(403);
    expect(await hasEntitlement(standardB.tenantId, 'contracts.generation')).toBe(true);
    expect(await hasEntitlement(standardA.tenantId, 'contracts.generation')).toBe(false);
    await expect(requireEntitlement(standardA.tenantId, 'contracts.generation')).rejects.toMatchObject({ status: 403, code: 'SAAS_CAPABILITY_REQUIRED' });
    await clearOverrides();
    expect((await publish(standardA)).status).not.toBe(403);
  });

  it('grant of events on a Free clinic unlocks the events route without leaking to other clinics', async () => {
    await clearOverrides();
    expect((await events(free)).status).toBe(403);
    await setOverride(free.tenantId, 'events', 'grant');
    expect((await events(free)).status).toBe(200);
    expect((await events(standardA)).status).toBe(403);
    expect(await listEntitlements(free.tenantId)).toContain('events');
    expect(await listEntitlements(standardA.tenantId)).not.toContain('events');
    // A exceção libera só a funcionalidade concedida, não o resto do plano pago.
    expect(await hasEntitlement(free.tenantId, 'contracts.generation')).toBe(false);
    await clearOverrides();
    expect((await events(free)).status).toBe(403);
  });

  it('ignores expired grant and revoke, and honors them until they expire', async () => {
    await clearOverrides();
    await setOverride(free.tenantId, 'events', 'grant', new Date(Date.now() - 60_000));
    await setOverride(standardA.tenantId, 'contracts.generation', 'revoke', new Date(Date.now() - 60_000));
    expect((await events(free)).status).toBe(403);
    expect((await publish(standardA)).status).not.toBe(403);
    expect(await listEntitlements(free.tenantId)).not.toContain('events');
    expect(await listEntitlements(standardA.tenantId)).toContain('contracts.generation');

    await setOverride(free.tenantId, 'events', 'grant', new Date(Date.now() + 3_600_000));
    await setOverride(standardA.tenantId, 'contracts.generation', 'revoke', new Date(Date.now() + 3_600_000));
    expect((await events(free)).status).toBe(200);
    expect((await publish(standardA)).status).toBe(403);
    await clearOverrides();
  });

  it('applies overrides on top of the effective plan, so a paused subscription keeps the Free base', async () => {
    await clearOverrides();
    await getDatabase().update(clinicSubscriptions).set({ status: 'paused' }).where(eq(clinicSubscriptions.tenantId, standardB.tenantId));
    try {
      expect(await listEntitlements(standardB.tenantId) as string[]).toEqual([...FREE_0037].sort());
      await setOverride(standardB.tenantId, 'contracts.editor', 'grant');
      expect(await listEntitlements(standardB.tenantId) as string[]).toEqual([...FREE_0037, 'contracts.editor'].sort());
    } finally {
      await getDatabase().update(clinicSubscriptions).set({ status: 'active' }).where(and(eq(clinicSubscriptions.tenantId, standardB.tenantId)));
      await clearOverrides();
    }
  });
});
