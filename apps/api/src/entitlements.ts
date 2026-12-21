import { AsyncLocalStorage } from 'node:async_hooks';
import type { MiddlewareHandler } from 'hono';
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

/**
 * Funcionalidades de uma clínica cujo plano efetivo já foi resolvido, com e sem as exceções vigentes:
 * `planFeatures` é só o plano (ordenado); `entitlements` é o plano ∪ `grant` − `revoke`. Uma única leitura de cada tabela.
 */
export async function describeEntitlementsForPlan(tenantId: string, planId: string, db: EntitlementsDatabase = getDatabase()): Promise<{ planFeatures: SaasFeature[]; entitlements: SaasFeature[] }> {
  const [planRows, overrideRows] = await Promise.all([
    db.select({ featureId: saasPlanFeatures.featureId }).from(saasPlanFeatures).where(eq(saasPlanFeatures.planId, planId)),
    db.select({ featureId: clinicEntitlements.featureId, mode: clinicEntitlements.mode, expiresAt: clinicEntitlements.expiresAt })
      .from(clinicEntitlements).where(eq(clinicEntitlements.tenantId, tenantId)),
  ]);
  const planFeatures = planRows.map((row) => row.featureId);
  return {
    planFeatures: [...new Set(planFeatures)].sort() as SaasFeature[],
    entitlements: computeEntitlements(
      planFeatures,
      overrideRows.map((row) => ({ featureId: row.featureId, mode: row.mode as 'grant' | 'revoke', expiresAt: row.expiresAt })),
      new Date(),
    ) as SaasFeature[],
  };
}

/** Funcionalidades efetivas de uma clínica cujo plano efetivo já foi resolvido. */
export async function listEntitlementsForPlan(tenantId: string, planId: string, db: EntitlementsDatabase = getDatabase()): Promise<SaasFeature[]> {
  return (await describeEntitlementsForPlan(tenantId, planId, db)).entitlements;
}

/**
 * Escopo de uma requisição HTTP: promessas de `listEntitlements` por clínica. Vive só enquanto a requisição
 * (e seus continuations assíncronos) existir, então nunca atravessa requisições nem clínicas. Fora de um
 * escopo (scripts, jobs, testes) não há cache.
 */
const requestScope = new AsyncLocalStorage<Map<string, Promise<SaasFeature[]>>>();

/** Abre o escopo de cache de entitlements; monte no início do pipeline de `/api/*`. */
export const entitlementsRequestScope: MiddlewareHandler = (_c, next) => requestScope.run(new Map(), next);

/**
 * Descarta o resultado memoizado da clínica (ou de todas, sem argumento) na requisição corrente.
 * Chame após qualquer mutação, dentro da mesma requisição, de assinatura, plano ou exceções.
 * Nenhuma rota da API faz isso hoje: assinatura e exceções só mudam no painel administrativo (outro processo).
 */
export function invalidateEntitlements(tenantId?: string): void {
  const cache = requestScope.getStore();
  if (!cache) return;
  if (tenantId === undefined) cache.clear(); else cache.delete(tenantId);
}

async function loadEntitlements(tenantId: string, db: EntitlementsDatabase): Promise<SaasFeature[]> {
  return listEntitlementsForPlan(tenantId, await getClinicSaasPlan(tenantId, db), db);
}

/**
 * Funcionalidades efetivas da clínica, a partir do plano efetivo (assinatura não ativa vale Free) e das exceções vigentes.
 * Dentro de uma requisição, o resultado é memoizado por clínica. Com `db` explícito (ex.: transação) nunca usa o cache.
 */
export async function listEntitlements(tenantId: string, db?: EntitlementsDatabase): Promise<SaasFeature[]> {
  if (db) return loadEntitlements(tenantId, db);
  return memoizePerRequest(tenantId, () => loadEntitlements(tenantId, getDatabase()));
}

/** Memoiza `load` no escopo da requisição corrente, por clínica; sem escopo, apenas executa `load`. Exportada para teste. */
export function memoizePerRequest(tenantId: string, load: () => Promise<SaasFeature[]>): Promise<SaasFeature[]> {
  const cache = requestScope.getStore();
  if (!cache) return load();
  const cached = cache.get(tenantId);
  if (cached) return cached;
  const pending = load();
  cache.set(tenantId, pending);
  // Promessa rejeitada não fica no cache (só se a entrada ainda for esta: pode ter sido invalidada e recomputada).
  pending.catch(() => { if (cache.get(tenantId) === pending) cache.delete(tenantId); });
  return pending;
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
