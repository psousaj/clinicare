import { type PlanId, planNames } from './api';

/**
 * Regras da matriz de funcionalidades por plano, puras para rodar no navegador e no servidor do painel.
 * A API continua como autoridade: o servidor usa `validateSaasPlanCapabilities` e estas mensagens; o painel usa
 * `planFeaturesViolation` para recusar na hora, antes de perguntar o impacto, o que a API recusaria.
 */

export const PLAN_ORDER = ['free', 'standard', 'pro'] as const satisfies readonly PlanId[];
export type PlanMatrix = Readonly<Record<PlanId, readonly string[]>>;
/** Nome de cada funcionalidade do catálogo, por id. Também define o que existe no catálogo. */
export type FeatureNames = ReadonlyMap<string, string>;

const sorted = (values: Iterable<string>) => [...new Set(values)].sort();
const nameOf = (names: FeatureNames, feature: string) => names.get(feature) ?? feature;

export const unknownFeaturesMessage = (unknown: readonly string[]) => `Funcionalidade fora do catálogo: ${unknown.join(', ')}.`;

export const freeLossMessage = (lost: readonly string[], names: FeatureNames) =>
  `O Free não pode perder funcionalidades que já oferece: ${lost.map((feature) => nameOf(names, feature)).join(', ')}.`;

export const cumulativeViolationMessage = (violation: { plan: PlanId; feature: string; lower: PlanId }, names: FeatureNames) =>
  `${planNames[violation.plan]} precisa incluir "${nameOf(names, violation.feature)}", que já faz parte do ${planNames[violation.lower]}: um plano superior inclui tudo do inferior.`;

/** Primeira violação da regra cumulativa, na mesma ordem em que `validateSaasPlanCapabilities` (API) a encontra. */
export function firstCumulativeViolation(matrix: PlanMatrix): { plan: PlanId; feature: string; lower: PlanId } | null {
  for (const [rank, plan] of PLAN_ORDER.entries()) {
    const own = new Set(matrix[plan]);
    for (const lower of PLAN_ORDER.slice(0, rank)) {
      const feature = matrix[lower].find((candidate) => !own.has(candidate));
      if (feature !== undefined) return { plan, feature, lower };
    }
  }
  return null;
}

/**
 * Reproduz a validação do servidor ao gravar as funcionalidades de `planId`: o rascunho desse plano é comparado com o
 * que está gravado nos outros dois (é o que a API faz). Devolve a mensagem da API, ou null quando ela aceitaria.
 */
export function planFeaturesViolation(planId: PlanId, requested: readonly string[], saved: PlanMatrix, names: FeatureNames): string | null {
  const next = sorted(requested);
  const unknown = next.filter((feature) => !names.has(feature));
  if (unknown.length) return unknownFeaturesMessage(unknown);
  const before = sorted(saved[planId]);
  if (before.length === next.length && before.every((feature, index) => feature === next[index])) return null;
  if (planId === 'free') {
    const lost = before.filter((feature) => !next.includes(feature));
    if (lost.length) return freeLossMessage(lost, names);
  }
  const violation = firstCumulativeViolation({ ...mapMatrix(saved, sorted), [planId]: next });
  return violation ? cumulativeViolationMessage(violation, names) : null;
}

/**
 * Quando o rascunho de `planId` só é recusado por causa do que ainda está gravado em outro plano, devolve o plano
 * cujo rascunho resolve isso se for salvo antes. Null quando a ordem não resolve.
 */
export function planToSaveFirst(planId: PlanId, drafts: PlanMatrix, saved: PlanMatrix, names: FeatureNames): PlanId | null {
  for (const other of PLAN_ORDER) {
    if (other === planId || sameFeatures(drafts[other], saved[other])) continue;
    if (planFeaturesViolation(other, drafts[other], saved, names)) continue;
    if (!planFeaturesViolation(planId, drafts[planId], { ...saved, [other]: drafts[other] }, names)) return other;
  }
  return null;
}

const sameFeatures = (left: readonly string[], right: readonly string[]) => {
  const a = sorted(left);
  const b = sorted(right);
  return a.length === b.length && a.every((feature, index) => feature === b[index]);
};

const mapMatrix = (matrix: PlanMatrix, map: (features: readonly string[]) => string[]): Record<PlanId, string[]> =>
  ({ free: map(matrix.free), standard: map(matrix.standard), pro: map(matrix.pro) });
