import { eq } from 'drizzle-orm';
import { clinicEntitlements, getDatabase, saasPlanFeatures } from '@clinicare/db';
import { getClinicSaasPlan, type SaasFeature } from './saas-plans';

type EntitlementsDatabase = Pick<ReturnType<typeof getDatabase>, 'select'>;

export type EntitlementOverride = { featureId: string; mode: 'grant' | 'revoke'; expiresAt: Date | null };

/**
 * Funcionalidades efetivas = funcionalidades do plano ∪ exceções `grant` vigentes − exceções `revoke` vigentes.
 * Uma exceção vale enquanto `expiresAt` é nulo ou posterior a `now`; vencida (`expiresAt <= now`) não libera nem bloqueia.
 * Função pura: devolve o resultado ordenado e sem duplicatas.
 */
export function computeEntitlements(planFeatures: readonly string[], overrides: readonly EntitlementOverride[], now: Date): string[] {
  const features = new Set(planFeatures);
  const active = overrides.filter((override) => override.expiresAt === null || override.expiresAt.getTime() > now.getTime());
  for (const override of active) if (override.mode === 'grant') features.add(override.featureId);
  for (const override of active) if (override.mode === 'revoke') features.delete(override.featureId);
  return [...features].sort();
}

/** Funcionalidades efetivas de uma clínica cujo plano efetivo já foi resolvido. */
export async function listEntitlementsForPlan(tenantId: string, planId: string, db: EntitlementsDatabase = getDatabase()): Promise<SaasFeature[]> {
  const [planRows, overrideRows] = await Promise.all([
    db.select({ featureId: saasPlanFeatures.featureId }).from(saasPlanFeatures).where(eq(saasPlanFeatures.planId, planId)),
    db.select({ featureId: clinicEntitlements.featureId, mode: clinicEntitlements.mode, expiresAt: clinicEntitlements.expiresAt })
      .from(clinicEntitlements).where(eq(clinicEntitlements.tenantId, tenantId)),
  ]);
  return computeEntitlements(
    planRows.map((row) => row.featureId),
    overrideRows.map((row) => ({ featureId: row.featureId, mode: row.mode as 'grant' | 'revoke', expiresAt: row.expiresAt })),
    new Date(),
  ) as SaasFeature[];
}

/** Funcionalidades efetivas da clínica, a partir do plano efetivo (assinatura não ativa vale Free) e das exceções vigentes. */
export async function listEntitlements(tenantId: string, db: EntitlementsDatabase = getDatabase()): Promise<SaasFeature[]> {
  return listEntitlementsForPlan(tenantId, await getClinicSaasPlan(tenantId, db), db);
}

export async function hasEntitlement(tenantId: string, feature: SaasFeature): Promise<boolean> {
  return (await listEntitlements(tenantId)).includes(feature);
}

export async function requireEntitlement(tenantId: string, feature: SaasFeature): Promise<void> {
  if (!(await hasEntitlement(tenantId, feature))) {
    throw Object.assign(new Error('Este recurso não está incluído no plano da clínica.'), {
      status: 403,
      code: 'SAAS_CAPABILITY_REQUIRED',
    });
  }
}
