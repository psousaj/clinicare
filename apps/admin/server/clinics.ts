import { and, desc, eq, inArray, isNull } from 'drizzle-orm';
import {
  authUsers, clinicStorageUsage, clinicSubscriptions, getDatabase, platformAdminAuditLog, platformAdmins, saasPlanRequests, saasPlans,
  saasSubscriptionEvents, tenants, userTenantMemberships,
} from '@clinicare/db';
import { deactivateTenant, reactivateTenant, TenantClosingError } from '@clinicare/api/src/admin-commands';
import {
  applyClinicSubscriptionChange, type ClinicSubscriptionChange, effectiveSaasPlan, loadPlanFeatures, SAAS_PLAN_ORDER, type SaasPlanId,
} from '@clinicare/api/src/saas-plans';

export type SubscriptionStatus = 'active' | 'paused' | 'inactive';
type SubscriptionRow = { tenantId: string; planId: string; status: string; startedAt: Date; endedAt: Date | null };

/** Erro de regra de negócio do painel, devolvido ao operador com o status indicado. */
export class AdminError extends Error {
  constructor(message: string, readonly status: 400 | 404 | 409 = 400) { super(message); }
}

type Transaction = Parameters<typeof applyClinicSubscriptionChange>[0];

// Só as recusas de regra do domínio viram resposta ao operador; falha inesperada segue como erro interno.
const DOMAIN_REFUSALS = ['Plano indisponível para concessão comercial.', 'Administrador da plataforma inválido ou inativo.'];
async function applyChange(tx: Transaction, change: ClinicSubscriptionChange) {
  try {
    return await applyClinicSubscriptionChange(tx, change);
  } catch (error) {
    if (error instanceof Error && DOMAIN_REFUSALS.includes(error.message)) throw new AdminError(error.message);
    throw error;
  }
}

/**
 * Trava a clínica durante a decisão: duas mudanças comerciais simultâneas na mesma clínica ficam em fila.
 * NO KEY UPDATE não disputa com as escritas da própria clínica (que só referenciam a linha por chave estrangeira).
 */
export async function lockClinic(tx: Transaction, tenantId: string) {
  const [clinic] = await tx.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, tenantId)).for('no key update');
  if (!clinic) throw new AdminError('Clínica não encontrada.', 404);
  const [current] = await tx.select({ planId: clinicSubscriptions.planId, status: clinicSubscriptions.status }).from(clinicSubscriptions)
    .where(and(eq(clinicSubscriptions.tenantId, tenantId), isNull(clinicSubscriptions.endedAt)));
  return current && current.status !== 'inactive' ? { planId: current.planId as SaasPlanId, status: current.status as 'active' | 'paused' } : null;
}

export const isPlanId = (value: unknown): value is SaasPlanId => typeof value === 'string' && (SAAS_PLAN_ORDER as readonly string[]).includes(value);
export const isUuid = (value: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);

function describeSubscription(row: SubscriptionRow | undefined) {
  const subscription = row ? { planId: row.planId as SaasPlanId, status: row.status as SubscriptionStatus, startedAt: row.startedAt, endedAt: row.endedAt } : null;
  return { effectivePlan: effectiveSaasPlan(subscription), subscription };
}

export async function latestSubscriptions(tenantIds: string[]) {
  const latest = new Map<string, SubscriptionRow>();
  if (!tenantIds.length) return latest;
  const rows = await getDatabase().select({
    tenantId: clinicSubscriptions.tenantId, planId: clinicSubscriptions.planId, status: clinicSubscriptions.status,
    startedAt: clinicSubscriptions.startedAt, endedAt: clinicSubscriptions.endedAt,
  }).from(clinicSubscriptions).where(inArray(clinicSubscriptions.tenantId, tenantIds)).orderBy(desc(clinicSubscriptions.createdAt));
  for (const row of rows) if (!latest.has(row.tenantId)) latest.set(row.tenantId, row);
  return latest;
}

/** Os totais que a API mediu no bucket (arquivos e bytes, nada mais). Clínica fora do mapa ainda não foi medida. */
async function storageUsage(tenantIds: string[]) {
  if (!tenantIds.length) return new Map<string, { files: number; bytes: number; measuredAt: Date }>();
  const { tenantId, files, bytes, measuredAt } = clinicStorageUsage;
  const rows = await getDatabase().select({ tenantId, files, bytes, measuredAt }).from(clinicStorageUsage).where(inArray(tenantId, tenantIds));
  return new Map(rows.map(({ tenantId: id, ...usage }) => [id, usage]));
}

// O painel enxerga dados comerciais e de conta da clínica, nunca dados clínicos de pacientes.
export async function listClinics() {
  const db = getDatabase();
  const clinics = await db.select().from(tenants).orderBy(tenants.name);
  const ids = clinics.map((clinic) => clinic.id);
  const subscriptions = await latestSubscriptions(ids);
  const usage = await storageUsage(ids);
  const pending = ids.length ? await db.select({ tenantId: saasPlanRequests.tenantId, id: saasPlanRequests.id, requestedPlanId: saasPlanRequests.requestedPlanId, createdAt: saasPlanRequests.createdAt })
    .from(saasPlanRequests).where(and(inArray(saasPlanRequests.tenantId, ids), eq(saasPlanRequests.status, 'pending'))) : [];
  const administrators = ids.length ? await db.select({ tenantId: userTenantMemberships.tenantId, name: authUsers.name, email: authUsers.email })
    .from(userTenantMemberships).innerJoin(authUsers, eq(authUsers.id, userTenantMemberships.userId))
    .where(and(inArray(userTenantMemberships.tenantId, ids), eq(userTenantMemberships.role, 'admin'), eq(userTenantMemberships.active, true)))
    // O primeiro é o administrador principal: o único que entra quando o plano não inclui equipe.
    .orderBy(desc(authUsers.emailVerified), userTenantMemberships.createdAt, userTenantMemberships.userId) : [];
  return clinics.map((clinic) => ({
    id: clinic.id, name: clinic.name, active: clinic.active, createdAt: clinic.createdAt,
    ...describeSubscription(subscriptions.get(clinic.id)),
    pendingRequest: pending.find((request) => request.tenantId === clinic.id) ?? null,
    administrators: administrators.filter((admin) => admin.tenantId === clinic.id).map(({ name, email }) => ({ name, email })),
    storage: usage.get(clinic.id) ?? null,
  }));
}

export async function getClinic(tenantId: string) {
  if (!isUuid(tenantId)) throw new AdminError('Clínica não encontrada.', 404);
  const db = getDatabase();
  const [clinic] = await db.select().from(tenants).where(eq(tenants.id, tenantId));
  if (!clinic) throw new AdminError('Clínica não encontrada.', 404);
  const subscriptions = await latestSubscriptions([tenantId]);
  const administrators = await db.select({ id: authUsers.id, name: authUsers.name, email: authUsers.email, emailVerified: authUsers.emailVerified })
    .from(userTenantMemberships).innerJoin(authUsers, eq(authUsers.id, userTenantMemberships.userId))
    .where(and(eq(userTenantMemberships.tenantId, tenantId), eq(userTenantMemberships.role, 'admin'), eq(userTenantMemberships.active, true)))
    .orderBy(desc(authUsers.emailVerified), userTenantMemberships.createdAt, userTenantMemberships.userId);
  const events = await db.select({
    id: saasSubscriptionEvents.id, occurredAt: saasSubscriptionEvents.occurredAt,
    fromPlanId: saasSubscriptionEvents.fromPlanId, toPlanId: saasSubscriptionEvents.toPlanId,
    fromStatus: saasSubscriptionEvents.fromStatus, toStatus: saasSubscriptionEvents.toStatus,
    platformAdminName: platformAdmins.name, clinicUserName: authUsers.name,
  }).from(saasSubscriptionEvents)
    .leftJoin(platformAdmins, eq(platformAdmins.id, saasSubscriptionEvents.actorPlatformAdminId))
    .leftJoin(authUsers, eq(authUsers.id, saasSubscriptionEvents.actorUserId))
    .where(eq(saasSubscriptionEvents.tenantId, tenantId))
    .orderBy(desc(saasSubscriptionEvents.occurredAt)).limit(100);
  const requests = await listPlanRequests({ tenantId });
  const usage = await storageUsage([tenantId]);
  return {
    id: clinic.id, name: clinic.name, cnpj: clinic.cnpj, address: clinic.address, phone: clinic.phone,
    active: clinic.active, createdAt: clinic.createdAt,
    ...describeSubscription(subscriptions.get(tenantId)),
    administrators,
    storage: usage.get(clinic.id) ?? null,
    events: events.map(({ platformAdminName, clinicUserName, ...event }) => ({ ...event, actorName: platformAdminName ?? clinicUserName ?? 'Desconhecido', actorKind: platformAdminName ? 'platform' : 'clinic' })),
    requests,
  };
}

export async function applyClinicSubscription(input: { adminId: string; tenantId: string; planId: unknown; status: unknown }) {
  if (!isUuid(input.tenantId)) throw new AdminError('Clínica não encontrada.', 404);
  if (!['active', 'paused', 'inactive'].includes(input.status as string)) throw new AdminError('Situação inválida.');
  const status = input.status as SubscriptionStatus;
  // Plano pago que passou a valer nesta mudança (ativação, troca ou retomada); null para pausa e cancelamento.
  const activatedPlanId = await getDatabase().transaction(async (tx) => {
    const current = await lockClinic(tx, input.tenantId);
    if (status !== 'active' && !current) throw new AdminError('A clínica não tem plano pago para pausar ou cancelar.', 409);
    if (status === 'paused' && current!.status === 'paused') throw new AdminError('O plano já está pausado.', 409);
    // Pausar e cancelar agem sobre o plano corrente; só a ativação escolhe um plano.
    const planId = status === 'active' ? input.planId : current!.planId;
    if (!isPlanId(planId) || planId === 'free') throw new AdminError('Escolha Standard ou Pró para ativar.');
    if (status === 'active' && current?.status === 'active' && current.planId === planId) throw new AdminError('Este plano já está ativo para a clínica.', 409);
    await applyChange(tx, { tenantId: input.tenantId, actorPlatformAdminId: input.adminId, planId, status });
    return status === 'active' ? planId : null;
  });
  return { activatedPlanId };
}

export async function setClinicActive(input: { adminId: string; tenantId: string; active: unknown }) {
  if (!isUuid(input.tenantId)) throw new AdminError('Clínica não encontrada.', 404);
  if (typeof input.active !== 'boolean') throw new AdminError('Informe se a clínica deve ficar ativa.');
  const active = input.active;
  // Bloqueio, queda das sessões e auditoria valem juntos ou não valem: a trava evita registro duplicado.
  await getDatabase().transaction(async (tx) => {
    const [clinic] = await tx.select({ active: tenants.active }).from(tenants).where(eq(tenants.id, input.tenantId)).for('no key update');
    if (!clinic) throw new AdminError('Clínica não encontrada.', 404);
    if (clinic.active === active) return;
    try {
      await (active ? reactivateTenant(input.tenantId, tx) : deactivateTenant(input.tenantId, tx));
    } catch (error) {
      if (error instanceof TenantClosingError) throw new AdminError(error.message, 409);
      throw error;
    }
    await tx.insert(platformAdminAuditLog).values({ adminId: input.adminId, action: active ? 'clinic.unblock' : 'clinic.block', tenantId: input.tenantId, detail: {} });
  });
  return getClinic(input.tenantId);
}

export async function listPlanRequests(filter: { tenantId?: string; status?: string } = {}) {
  const conditions = [
    filter.tenantId ? eq(saasPlanRequests.tenantId, filter.tenantId) : undefined,
    filter.status ? eq(saasPlanRequests.status, filter.status) : undefined,
  ].filter((condition) => condition !== undefined);
  return getDatabase().select({
    id: saasPlanRequests.id, tenantId: saasPlanRequests.tenantId, clinicName: tenants.name,
    requestedPlanId: saasPlanRequests.requestedPlanId, status: saasPlanRequests.status,
    requestedByName: authUsers.name, requestedByEmail: authUsers.email,
    createdAt: saasPlanRequests.createdAt, resolvedAt: saasPlanRequests.resolvedAt,
    resolutionNote: saasPlanRequests.resolutionNote, resolvedByName: platformAdmins.name,
  }).from(saasPlanRequests)
    .innerJoin(tenants, eq(tenants.id, saasPlanRequests.tenantId))
    .leftJoin(authUsers, eq(authUsers.id, saasPlanRequests.requestedByUserId))
    .leftJoin(platformAdmins, eq(platformAdmins.id, saasPlanRequests.resolvedByAdminId))
    .where(conditions.length ? and(...conditions) : undefined)
    .orderBy(desc(saasPlanRequests.createdAt)).limit(200);
}

/**
 * Aprovar aplica a mudança comercial e fecha a solicitação na mesma transação;
 * recusar só fecha a solicitação. Pedido de Free aprovado cancela o plano pago corrente.
 */
export async function resolvePlanRequest(input: { adminId: string; requestId: string; decision: unknown; note?: unknown }) {
  if (!isUuid(input.requestId)) throw new AdminError('Solicitação não encontrada.', 404);
  if (input.decision !== 'approve' && input.decision !== 'reject') throw new AdminError('Decisão inválida.');
  const note = typeof input.note === 'string' && input.note.trim() ? input.note.trim().slice(0, 500) : null;
  const approve = input.decision === 'approve';
  return getDatabase().transaction(async (tx) => {
    const [request] = await tx.select().from(saasPlanRequests).where(eq(saasPlanRequests.id, input.requestId)).for('update');
    if (!request) throw new AdminError('Solicitação não encontrada.', 404);
    if (request.status !== 'pending') throw new AdminError('Esta solicitação já foi resolvida.', 409);
    let activatedPlanId: SaasPlanId | null = null;
    if (approve) {
      const requested = request.requestedPlanId as SaasPlanId;
      const current = await lockClinic(tx, request.tenantId);
      if (requested === 'free') {
        // Sem vínculo pago a clínica já está no Free: aprovar não exige mudança comercial.
        if (current) await applyChange(tx, { tenantId: request.tenantId, actorPlatformAdminId: input.adminId, planId: current.planId, status: 'inactive' });
      } else if (!(current?.status === 'active' && current.planId === requested)) {
        await applyChange(tx, { tenantId: request.tenantId, actorPlatformAdminId: input.adminId, planId: requested, status: 'active' });
        activatedPlanId = requested;
      }
    }
    const [resolved] = await tx.update(saasPlanRequests)
      .set({ status: approve ? 'approved' : 'rejected', resolvedAt: new Date(), resolvedByAdminId: input.adminId, resolutionNote: note })
      .where(eq(saasPlanRequests.id, request.id))
      .returning({ id: saasPlanRequests.id, status: saasPlanRequests.status, tenantId: saasPlanRequests.tenantId });
    return { ...resolved!, activatedPlanId };
  });
}

/** Catálogo comercial com as funcionalidades de cada plano, derivadas de `saas_plan_features`. */
export async function listPlanCatalog() {
  const db = getDatabase();
  const [plans, features] = await Promise.all([db.select({
    id: saasPlans.id, name: saasPlans.name, rank: saasPlans.rank,
    priceCents: saasPlans.priceCents, billingInterval: saasPlans.billingInterval, available: saasPlans.available,
  }).from(saasPlans).orderBy(saasPlans.rank), loadPlanFeatures(db)]);
  return plans.map((plan) => ({ ...plan, capabilities: features.get(plan.id) ?? [] }));
}

/** Preço e periodicidade andam juntos (ambos definidos ou ambos vazios); o Free é sempre disponível e sem preço. */
export async function updatePlanCatalog(adminId: string, planId: string, input: { priceCents?: unknown; billingInterval?: unknown; available?: unknown }) {
  if (!isPlanId(planId)) throw new AdminError('Plano não encontrado.', 404);
  const priceCents = input.priceCents === null || input.priceCents === undefined ? null : input.priceCents;
  const billingInterval = input.billingInterval === null || input.billingInterval === undefined ? null : input.billingInterval;
  if (priceCents !== null && (typeof priceCents !== 'number' || !Number.isSafeInteger(priceCents) || priceCents < 0 || priceCents > 100_000_00)) throw new AdminError('Preço inválido.');
  if (billingInterval !== null && billingInterval !== 'month' && billingInterval !== 'year') throw new AdminError('Periodicidade inválida.');
  if ((priceCents === null) !== (billingInterval === null)) throw new AdminError('Informe preço e periodicidade juntos, ou deixe os dois em branco.');
  if (typeof input.available !== 'boolean') throw new AdminError('Informe se o plano está disponível.');
  if (planId === 'free' && (!input.available || priceCents !== null)) throw new AdminError('O Free é sempre disponível e não tem preço.');
  const next = { priceCents: priceCents as number | null, billingInterval: billingInterval as string | null, available: input.available };
  await getDatabase().transaction(async (tx) => {
    const [before] = await tx.select({ priceCents: saasPlans.priceCents, billingInterval: saasPlans.billingInterval, available: saasPlans.available })
      .from(saasPlans).where(eq(saasPlans.id, planId)).for('update');
    if (!before) throw new AdminError('Plano não encontrado.', 404);
    if (before.priceCents === next.priceCents && before.billingInterval === next.billingInterval && before.available === next.available) return;
    await tx.update(saasPlans).set({ ...next, updatedAt: new Date() }).where(eq(saasPlans.id, planId));
    await tx.insert(platformAdminAuditLog).values({ adminId, action: 'plan.catalog_update', planId, detail: { before, after: next } });
  });
  return listPlanCatalog();
}
