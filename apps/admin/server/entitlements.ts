import { and, eq } from 'drizzle-orm';
import { clinicEntitlements, getDatabase, platformAdminAuditLog, saasFeatures, saasPlanFeatures, saasPlans, tenants } from '@clinicare/db';
import { listEntitlements } from '@clinicare/api/src/entitlements';
import { effectiveSaasPlan, getClinicSaasPlan, loadPlanFeatures, SAAS_PLAN_ORDER, type SaasPlanId, validateSaasPlanCapabilities } from '@clinicare/api/src/saas-plans';
import { cumulativeViolationMessage, freeLossMessage, unknownFeaturesMessage } from '../src/plan-matrix';
import { AdminError, isPlanId, isUuid, latestSubscriptions, listPlanCatalog, lockClinic } from './clinics';

// O painel só mexe em plano, funcionalidade e exceção comercial: nada de dado clínico passa por aqui.

const sorted = (values: Iterable<string>) => [...new Set(values)].sort();

/** O catálogo de funcionalidades é fixo (migration): o painel lista, nunca cria. */
export async function listFeatureCatalog() {
  return getDatabase().select({ id: saasFeatures.id, name: saasFeatures.name, description: saasFeatures.description }).from(saasFeatures).orderBy(saasFeatures.id);
}

/** Quantas clínicas têm o plano como plano efetivo (assinatura não ativa vale Free). */
export async function planImpact(planId: string) {
  if (!isPlanId(planId)) throw new AdminError('Plano não encontrado.', 404);
  const ids = (await getDatabase().select({ id: tenants.id }).from(tenants)).map((row) => row.id);
  const subscriptions = await latestSubscriptions(ids);
  const clinics = ids.filter((id) => {
    const row = subscriptions.get(id);
    return effectiveSaasPlan(row ? { planId: row.planId as SaasPlanId, status: row.status as 'active' | 'paused' | 'inactive' } : null) === planId;
  }).length;
  return { clinics };
}

/** Traduz a recusa da regra cumulativa (`standard must include X from free.`) para o operador. */
function describeCumulativeViolation(error: unknown, names: ReadonlyMap<string, string>) {
  const match = error instanceof Error ? /^(\w+) must include (.+) from (\w+)\.$/.exec(error.message) : null;
  const [, plan, feature, lower] = match ?? [];
  if (!isPlanId(plan) || !feature || !isPlanId(lower)) return 'A matriz de funcionalidades é inválida.';
  return cumulativeViolationMessage({ plan, feature, lower }, names);
}

/**
 * Valida o pedido de troca das funcionalidades de um plano contra o catálogo e a matriz gravada: ids conhecidos, o Free
 * sem perder o que oferece e o invariante cumulativo da API. Função pura; o painel reproduz a mesma regra em
 * `planFeaturesViolation` para avisar antes de enviar. Devolve a lista anterior e se algo muda.
 */
export function checkPlanFeatures(planId: SaasPlanId, requested: readonly string[], current: ReadonlyMap<string, readonly string[]>, names: ReadonlyMap<string, string>) {
  const unknown = requested.filter((feature) => !names.has(feature));
  if (unknown.length) throw new AdminError(unknownFeaturesMessage(unknown));
  const before = sorted(current.get(planId) ?? []);
  if (before.length === requested.length && before.every((feature, index) => feature === requested[index])) return { before, changed: false };
  if (planId === 'free') {
    const lost = before.filter((feature) => !requested.includes(feature));
    if (lost.length) throw new AdminError(freeLossMessage(lost, names));
  }
  try {
    validateSaasPlanCapabilities(SAAS_PLAN_ORDER.map((id) => ({ id, capabilities: id === planId ? requested : current.get(id) ?? [] })));
  } catch (error) {
    throw new AdminError(describeCumulativeViolation(error, names));
  }
  return { before, changed: true };
}

/**
 * Substitui as funcionalidades de um plano. Valida ids contra o catálogo, o invariante cumulativo entre os três planos
 * e impede o Free de perder o que já oferece. Trava os planos, então duas edições simultâneas ficam em fila.
 */
export async function updatePlanFeatures(adminId: string, planId: string, input: { features?: unknown }) {
  if (!isPlanId(planId)) throw new AdminError('Plano não encontrado.', 404);
  if (!Array.isArray(input.features) || input.features.some((feature) => typeof feature !== 'string')) throw new AdminError('Informe a lista de funcionalidades do plano.');
  const requested = sorted(input.features as string[]);
  await getDatabase().transaction(async (tx) => {
    const catalog = await tx.select({ id: saasFeatures.id, name: saasFeatures.name }).from(saasFeatures);
    const names = new Map(catalog.map((feature) => [feature.id, feature.name]));
    // Os três planos são lidos sob trava: a regra cumulativa compara um plano com os outros.
    await tx.select({ id: saasPlans.id }).from(saasPlans).orderBy(saasPlans.id).for('update');
    const current = await loadPlanFeatures(tx);
    const { before, changed } = checkPlanFeatures(planId, requested, current, names);
    if (!changed) return;
    const removed = before.filter((feature) => !requested.includes(feature));
    const added = requested.filter((feature) => !before.includes(feature));
    for (const featureId of removed) await tx.delete(saasPlanFeatures).where(and(eq(saasPlanFeatures.planId, planId), eq(saasPlanFeatures.featureId, featureId)));
    if (added.length) await tx.insert(saasPlanFeatures).values(added.map((featureId) => ({ planId, featureId })));
    await tx.update(saasPlans).set({ updatedAt: new Date() }).where(eq(saasPlans.id, planId));
    await tx.insert(platformAdminAuditLog).values({ adminId, action: 'plan.features_update', planId, detail: { before, after: requested } });
  });
  return listPlanCatalog();
}

export type EntitlementInput = { mode: 'grant' | 'revoke'; reason: string; expiresAt: Date | null };

/** Valida o corpo de uma exceção: modo, motivo obrigatório e expiração futura (ou nula). Função pura. */
export function parseEntitlementInput(input: { mode?: unknown; reason?: unknown; expiresAt?: unknown }, now: Date = new Date()): EntitlementInput {
  if (input.mode !== 'grant' && input.mode !== 'revoke') throw new AdminError('Escolha liberar ou bloquear a funcionalidade.');
  const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
  if (!reason) throw new AdminError('Informe o motivo da exceção.');
  if (reason.length > 500) throw new AdminError('O motivo deve ter no máximo 500 caracteres.');
  let expiresAt: Date | null = null;
  if (input.expiresAt !== null && input.expiresAt !== undefined) {
    expiresAt = typeof input.expiresAt === 'string' && /^\d{4}-\d{2}-\d{2}/.test(input.expiresAt) ? new Date(input.expiresAt) : null;
    if (!expiresAt || Number.isNaN(expiresAt.getTime())) throw new AdminError('Data de expiração inválida.');
    if (expiresAt.getTime() <= now.getTime()) throw new AdminError('A expiração deve estar no futuro.');
  }
  return { mode: input.mode, reason, expiresAt };
}

const snapshot = (row: { mode: string; reason: string; expiresAt: Date | null } | undefined | null) =>
  row ? { mode: row.mode, reason: row.reason, expiresAt: row.expiresAt?.toISOString() ?? null } : null;

/** Funcionalidades da clínica com a origem de cada uma (plano ou exceção) e a situação efetiva. */
export async function getClinicEntitlements(tenantId: string) {
  if (!isUuid(tenantId)) throw new AdminError('Clínica não encontrada.', 404);
  const db = getDatabase();
  const [clinic] = await db.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, tenantId));
  if (!clinic) throw new AdminError('Clínica não encontrada.', 404);
  const planId = await getClinicSaasPlan(tenantId, db);
  const [catalog, planFeatures, overrides, effective] = await Promise.all([
    listFeatureCatalog(),
    loadPlanFeatures(db),
    db.select({ featureId: clinicEntitlements.featureId, mode: clinicEntitlements.mode, reason: clinicEntitlements.reason, expiresAt: clinicEntitlements.expiresAt })
      .from(clinicEntitlements).where(eq(clinicEntitlements.tenantId, tenantId)),
    listEntitlements(tenantId, db),
  ]);
  const inPlan = new Set(planFeatures.get(planId) ?? []);
  const active = new Set<string>(effective);
  const now = Date.now();
  return {
    features: catalog.map((feature) => {
      const override = overrides.find((row) => row.featureId === feature.id);
      return {
        ...feature,
        inPlan: inPlan.has(feature.id),
        override: override ? { mode: override.mode as 'grant' | 'revoke', reason: override.reason, expiresAt: override.expiresAt, expired: !!override.expiresAt && override.expiresAt.getTime() <= now } : null,
        effective: active.has(feature.id),
      };
    }),
  };
}

async function requireFeature(featureId: string) {
  const [feature] = await getDatabase().select({ id: saasFeatures.id }).from(saasFeatures).where(eq(saasFeatures.id, featureId));
  if (!feature) throw new AdminError('Funcionalidade não encontrada.', 404);
}

/** Cria ou atualiza a exceção da clínica. Trava a clínica; repetir exatamente o mesmo estado não gera auditoria. */
export async function setClinicEntitlement(input: { adminId: string; tenantId: string; featureId: string; body: { mode?: unknown; reason?: unknown; expiresAt?: unknown } }) {
  if (!isUuid(input.tenantId)) throw new AdminError('Clínica não encontrada.', 404);
  const next = parseEntitlementInput(input.body);
  await requireFeature(input.featureId);
  await getDatabase().transaction(async (tx) => {
    await lockClinic(tx, input.tenantId);
    const [existing] = await tx.select().from(clinicEntitlements)
      .where(and(eq(clinicEntitlements.tenantId, input.tenantId), eq(clinicEntitlements.featureId, input.featureId))).for('update');
    const before = snapshot(existing);
    const after = snapshot(next);
    if (JSON.stringify(before) === JSON.stringify(after)) return;
    const now = new Date();
    await tx.insert(clinicEntitlements).values({
      tenantId: input.tenantId, featureId: input.featureId, mode: next.mode, reason: next.reason, expiresAt: next.expiresAt, createdByAdminId: input.adminId,
    }).onConflictDoUpdate({
      target: [clinicEntitlements.tenantId, clinicEntitlements.featureId],
      set: { mode: next.mode, reason: next.reason, expiresAt: next.expiresAt, createdByAdminId: input.adminId, updatedAt: now },
    });
    await tx.insert(platformAdminAuditLog).values({
      adminId: input.adminId, action: 'clinic.entitlement_set', tenantId: input.tenantId, detail: { featureId: input.featureId, before, after },
    });
  });
  return getClinicEntitlements(input.tenantId);
}

/** Remove a exceção: a clínica volta a herdar a funcionalidade do plano. */
export async function removeClinicEntitlement(input: { adminId: string; tenantId: string; featureId: string }) {
  if (!isUuid(input.tenantId)) throw new AdminError('Clínica não encontrada.', 404);
  await getDatabase().transaction(async (tx) => {
    await lockClinic(tx, input.tenantId);
    const [existing] = await tx.select().from(clinicEntitlements)
      .where(and(eq(clinicEntitlements.tenantId, input.tenantId), eq(clinicEntitlements.featureId, input.featureId))).for('update');
    if (!existing) throw new AdminError('Esta clínica não tem exceção para a funcionalidade.', 404);
    await tx.delete(clinicEntitlements).where(eq(clinicEntitlements.id, existing.id));
    await tx.insert(platformAdminAuditLog).values({
      adminId: input.adminId, action: 'clinic.entitlement_remove', tenantId: input.tenantId, detail: { featureId: input.featureId, before: snapshot(existing), after: null },
    });
  });
  return getClinicEntitlements(input.tenantId);
}
