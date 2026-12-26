import { and, desc, eq, isNull } from 'drizzle-orm';
import { clinicSubscriptions, getDatabase, platformAdmins, saasPlanFeatures, saasPlanRequests, saasPlans, saasSubscriptionEvents } from '@clinicare/db';
import { describeEntitlementsForPlan } from './entitlements';

export const SAAS_PLAN_ORDER = ['free', 'standard', 'pro'] as const;
export type SaasPlanId = (typeof SAAS_PLAN_ORDER)[number];
export type SaasFeature =
  | 'dashboard.upcoming_sessions'
  | 'dashboard.recent_patients'
  | 'patients.crud'
  | 'attendances.single_sessions'
  | 'appointments.single_sessions'
  | 'catalog.single_procedures'
  | 'anamnesis.in_clinic'
  | 'finance.single_session_payments'
  | 'contracts.docx_import'
  | 'documents.historical_read'
  | 'settings.clinic_account'
  | 'dashboard.document_tasks'
  | 'patient.session_photos'
  | 'patient.custom_fields'
  | 'followups'
  | 'appointments.followup_sessions'
  | 'catalog.combos'
  | 'catalog.clinical_plans'
  | 'anamnesis.public_links'
  | 'contracts.generation'
  | 'contracts.patient_signatures'
  | 'finance.followups'
  | 'events'
  | 'patient.relationship_indicators'
  | 'signatures.govbr'
  | 'contracts.editor'
  | 'team.members'
  | 'finance.pix_charge'
  | 'appointments.patient_confirmation'
  | 'finance.reports'
  | 'crm.pipeline'
  | 'crm.recovery'
  | 'clinic.website'
  | 'clinical.application_map'
  | 'finance.installments'
  | 'patient.attachments'
  | 'patient.clinical_notes'
  | 'sales.quotes'
  | 'whatsapp.automation';

const planRank: Record<SaasPlanId, number> = { free: 0, standard: 1, pro: 2 };

export function validateSaasPlanCapabilities(plans: readonly { id: SaasPlanId; capabilities: readonly string[] }[]) {
  const byId = new Map(plans.map((plan) => [plan.id, new Set(plan.capabilities)]));
  for (const id of SAAS_PLAN_ORDER) {
    if (!byId.has(id)) throw new Error(`Missing SaaS plan ${id}.`);
  }
  if (byId.size !== plans.length) throw new Error('Duplicate SaaS plan identifier.');
  for (const plan of plans) {
    const lower = SAAS_PLAN_ORDER.slice(0, planRank[plan.id]);
    for (const lowerPlanId of lower) {
      for (const capability of byId.get(lowerPlanId) ?? []) {
        if (!byId.get(plan.id)?.has(capability)) {
          throw new Error(`${plan.id} must include ${capability} from ${lowerPlanId}.`);
        }
      }
    }
  }
}

export function effectiveSaasPlan(input: { planId: SaasPlanId; status: 'active' | 'paused' | 'inactive' } | null): SaasPlanId {
  if (!input || input.status !== 'active') return 'free';
  return input.planId;
}

/** Funcionalidades de cada plano, lidas de `saas_plan_features` (única fonte de verdade da matriz). */
export async function loadPlanFeatures(db: Pick<ReturnType<typeof getDatabase>, 'select'> = getDatabase()) {
  const rows = await db.select({ planId: saasPlanFeatures.planId, featureId: saasPlanFeatures.featureId }).from(saasPlanFeatures);
  const byPlan = new Map<string, string[]>();
  for (const row of rows) byPlan.set(row.planId, [...(byPlan.get(row.planId) ?? []), row.featureId]);
  for (const features of byPlan.values()) features.sort();
  return byPlan;
}

export async function listSaasPlans() {
  const db = getDatabase();
  const [rows, features] = await Promise.all([db.select().from(saasPlans).orderBy(saasPlans.rank), loadPlanFeatures(db)]);
  const plans = rows.map((row) => ({ ...row, capabilities: features.get(row.id) ?? [] }));
  validateSaasPlanCapabilities(plans.map((plan) => ({ id: plan.id as SaasPlanId, capabilities: plan.capabilities })));
  return plans.filter((plan) => plan.available);
}

type SubscriptionReader = Pick<ReturnType<typeof getDatabase>, 'select'>;

async function loadLatestSubscription(tenantId: string, db: SubscriptionReader) {
  const [subscription] = await db.select({
    planId: clinicSubscriptions.planId,
    status: clinicSubscriptions.status,
    startedAt: clinicSubscriptions.startedAt,
    endedAt: clinicSubscriptions.endedAt,
  }).from(clinicSubscriptions)
    .where(eq(clinicSubscriptions.tenantId, tenantId))
    .orderBy(desc(clinicSubscriptions.createdAt))
    .limit(1);
  return subscription ?? null;
}

export async function getSaasSubscription(tenantId: string) {
  const db = getDatabase();
  const subscription = await loadLatestSubscription(tenantId, db);
  const [pendingRequest] = await db.select({
    id: saasPlanRequests.id,
    requestedPlanId: saasPlanRequests.requestedPlanId,
    createdAt: saasPlanRequests.createdAt,
  }).from(saasPlanRequests)
    .where(and(eq(saasPlanRequests.tenantId, tenantId), eq(saasPlanRequests.status, 'pending')));
  const effectivePlan = effectiveSaasPlan(subscription as { planId: SaasPlanId; status: 'active' | 'paused' | 'inactive' } | null);
  const { planFeatures, entitlements } = await describeEntitlementsForPlan(tenantId, effectivePlan, db);
  return {
    effectivePlan,
    subscription,
    pendingRequest: pendingRequest ?? null,
    // Funcionalidades efetivas: plano efetivo + exceções vigentes da clínica. É o que o front usa para liberar recursos.
    entitlements: entitlements as string[],
    // Funcionalidades do plano efetivo, sem exceções: o front compara com `entitlements` para saber se a falta é do plano ou de exceção.
    planFeatures: planFeatures as string[],
  };
}

const planRequestError = (message: string, status: 400 | 404 | 409, code: string) => Object.assign(new Error(message), { status, code });

/**
 * Registra o interesse da clínica em mudar de plano. Não altera assinatura nem acesso:
 * a mudança comercial continua manual, decidida por um administrador da plataforma.
 * Pedir o Free equivale a solicitar o cancelamento do plano pago corrente.
 */
export async function createSaasPlanRequest(input: { tenantId: string; userId: string; planId: string }) {
  if (!(SAAS_PLAN_ORDER as readonly string[]).includes(input.planId)) throw planRequestError('Plano inválido.', 400, 'SAAS_PLAN_INVALID');
  const planId = input.planId as SaasPlanId;
  return getDatabase().transaction(async (tx) => {
    const [plan] = await tx.select({ id: saasPlans.id, available: saasPlans.available }).from(saasPlans).where(eq(saasPlans.id, planId));
    if (!plan || !plan.available) throw planRequestError('Plano indisponível para solicitação.', 400, 'SAAS_PLAN_UNAVAILABLE');
    const [current] = await tx.select({ planId: clinicSubscriptions.planId, status: clinicSubscriptions.status }).from(clinicSubscriptions)
      .where(and(eq(clinicSubscriptions.tenantId, input.tenantId), isNull(clinicSubscriptions.endedAt)));
    const hasPaidLink = !!current && current.status !== 'inactive';
    if (planId === 'free' && !hasPaidLink) throw planRequestError('A clínica já está no Free.', 409, 'SAAS_PLAN_ALREADY_CURRENT');
    if (planId !== 'free' && current?.status === 'active' && current.planId === planId) throw planRequestError('Este já é o plano ativo da clínica.', 409, 'SAAS_PLAN_ALREADY_CURRENT');
    const [pending] = await tx.select({ id: saasPlanRequests.id }).from(saasPlanRequests)
      .where(and(eq(saasPlanRequests.tenantId, input.tenantId), eq(saasPlanRequests.status, 'pending')));
    if (pending) throw planRequestError('Já existe uma solicitação de plano aguardando análise.', 409, 'SAAS_PLAN_REQUEST_PENDING');
    const [created] = await tx.insert(saasPlanRequests).values({
      tenantId: input.tenantId, requestedByUserId: input.userId, requestedPlanId: planId,
    }).returning({ id: saasPlanRequests.id, requestedPlanId: saasPlanRequests.requestedPlanId, createdAt: saasPlanRequests.createdAt });
    return created!;
  });
}

export async function withdrawSaasPlanRequest(tenantId: string) {
  const [withdrawn] = await getDatabase().update(saasPlanRequests)
    .set({ status: 'withdrawn', resolvedAt: new Date() })
    .where(and(eq(saasPlanRequests.tenantId, tenantId), eq(saasPlanRequests.status, 'pending')))
    .returning({ id: saasPlanRequests.id });
  if (!withdrawn) throw planRequestError('Não há solicitação pendente.', 404, 'SAAS_PLAN_REQUEST_NOT_FOUND');
  return withdrawn;
}

/** Plano efetivo da clínica (assinatura não ativa vale Free). Serve a exibição e ao fluxo comercial, não à liberação de recursos. */
export async function getClinicSaasPlan(tenantId: string, db: SubscriptionReader = getDatabase()) {
  return effectiveSaasPlan(await loadLatestSubscription(tenantId, db) as { planId: SaasPlanId; status: 'active' | 'paused' | 'inactive' } | null);
}

/** Só o administrador da plataforma muda a assinatura; usuário de clínica aparece como ator apenas em eventos históricos. */
export type ClinicSubscriptionChange = {
  tenantId: string;
  actorPlatformAdminId: string;
  planId: SaasPlanId;
  status: 'active' | 'paused' | 'inactive';
};

type SubscriptionTransaction = Parameters<Parameters<ReturnType<typeof getDatabase>['transaction']>[0]>[0];

export async function changeClinicSubscription(input: ClinicSubscriptionChange) {
  return getDatabase().transaction((tx) => applyClinicSubscriptionChange(tx, input));
}

/** Aplica a mudança comercial dentro de uma transação já aberta, registrando o ator na auditoria. */
export async function applyClinicSubscriptionChange(tx: SubscriptionTransaction, input: ClinicSubscriptionChange) {
  const actor = { actorPlatformAdminId: input.actorPlatformAdminId, actorUserId: null };
  const [admin] = await tx.select({ active: platformAdmins.active }).from(platformAdmins).where(eq(platformAdmins.id, input.actorPlatformAdminId));
  if (!admin?.active) throw new Error('Administrador da plataforma inválido ou inativo.');

  const [targetPlan] = await tx.select().from(saasPlans).where(eq(saasPlans.id, input.planId));
  const [current] = await tx.select().from(clinicSubscriptions)
    .where(and(eq(clinicSubscriptions.tenantId, input.tenantId), isNull(clinicSubscriptions.endedAt)))
    .for('update');
  // Retirar um plano do catálogo impede novas concessões, mas não pausar, retomar ou cancelar
  // o plano que a clínica já tem: disponibilidade não é situação da assinatura.
  const keepsCurrentPlan = !!current && current.status !== 'inactive' && current.planId === input.planId;
  if (!targetPlan || (input.status !== 'inactive' && (targetPlan.id === 'free' || (!targetPlan.available && !keepsCurrentPlan)))) {
    throw new Error('Plano indisponível para concessão comercial.');
  }

  const now = new Date();
  if (!current || current.status === 'inactive') {
    if (current) await tx.update(clinicSubscriptions).set({ endedAt: now }).where(eq(clinicSubscriptions.id, current.id));
    const [created] = await tx.insert(clinicSubscriptions).values({
      tenantId: input.tenantId, planId: input.planId, status: input.status, startedAt: now,
    }).returning();
    await tx.insert(saasSubscriptionEvents).values({
      tenantId: input.tenantId, subscriptionId: created!.id, ...actor,
      fromPlanId: current?.planId ?? null, toPlanId: input.planId, fromStatus: current?.status ?? null, toStatus: input.status,
    });
    return created!;
  }

  if (input.status === 'inactive') {
    const [ended] = await tx.update(clinicSubscriptions).set({
      status: 'inactive', endedAt: now,
    }).where(eq(clinicSubscriptions.id, current.id)).returning();
    await tx.insert(saasSubscriptionEvents).values({
      tenantId: input.tenantId, subscriptionId: ended!.id, ...actor,
      fromPlanId: current.planId, toPlanId: current.planId, fromStatus: current.status, toStatus: 'inactive',
    });
    return ended!;
  }

  if (current.status === 'paused' && input.status === 'active') {
    const [restored] = await tx.update(clinicSubscriptions).set({ planId: input.planId, status: 'active' })
      .where(eq(clinicSubscriptions.id, current.id)).returning();
    await tx.insert(saasSubscriptionEvents).values({
      tenantId: input.tenantId, subscriptionId: restored!.id, ...actor,
      fromPlanId: current.planId, toPlanId: input.planId, fromStatus: 'paused', toStatus: 'active',
    });
    return restored!;
  }

  const [created] = await tx.update(clinicSubscriptions).set({
    planId: input.planId, status: input.status,
  }).where(eq(clinicSubscriptions.id, current.id)).returning();
  await tx.insert(saasSubscriptionEvents).values({
    tenantId: input.tenantId, subscriptionId: created!.id, ...actor,
    fromPlanId: current.planId, toPlanId: input.planId, fromStatus: current.status, toStatus: input.status,
  });
  return created!;
}
