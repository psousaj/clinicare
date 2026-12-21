import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { saasPlansQuery, saasSubscriptionQuery } from '@/lib/queries';

/** Matriz de planos (`capabilities` por plano), buscada só depois que a assinatura chega. Compartilha o cache de `saasPlansQuery`. */
function useSaasPlansMatrix(enabled: boolean) {
  return useQuery({ ...saasPlansQuery, enabled });
}

/**
 * Funcionalidades liberadas à clínica (plano efetivo + exceções comerciais), vindas de `/api/saas/subscription`.
 * Enquanto a assinatura carrega ou falha, `has` nega o acesso.
 */
export function useEntitlements() {
  const subscription = useQuery(saasSubscriptionQuery);
  const granted = subscription.data?.entitlements ?? [];
  // Aquece a matriz de planos (cache compartilhado com `useFeatureNotice`) para o aviso de recurso ausente já nascer com a explicação certa.
  useSaasPlansMatrix(subscription.isSuccess);
  return {
    has: (feature: string) => !subscription.isPending && !subscription.isError && granted.includes(feature),
    isPending: subscription.isPending,
    isError: subscription.isError,
  };
}

/**
 * Motivo da (in)disponibilidade de uma funcionalidade:
 * - `loading`/`error`: a assinatura ainda carrega ou falhou;
 * - `available`: a clínica tem tudo;
 * - `plan`: o plano efetivo não a inclui (vale o upsell);
 * - `exception`: o plano a inclui, mas a clínica perdeu por exceção (contratar plano não resolve);
 * - `unknown`: falta, mas a matriz de planos não permite saber o motivo (carregando ou com erro).
 */
export type FeatureReason = 'loading' | 'error' | 'available' | 'plan' | 'exception' | 'unknown';

/**
 * Explica a ausência de `features` (todas exigidas). Distingue exceção da clínica de plano que não inclui,
 * comparando as funcionalidades faltantes com as `capabilities` do plano efetivo em `/api/saas/plans`.
 * A matriz de planos é aquecida por `useEntitlements`, para o aviso não piscar o texto genérico.
 */
export function useFeatureNotice(features: readonly string[]): { reason: FeatureReason } {
  const subscription = useQuery(saasSubscriptionQuery);
  const granted = subscription.data?.entitlements ?? [];
  const missing = subscription.isSuccess ? features.filter((feature) => !granted.includes(feature)) : [];
  const plans = useSaasPlansMatrix(subscription.isSuccess);
  if (subscription.isPending) return { reason: 'loading' };
  if (subscription.isError) return { reason: 'error' };
  if (missing.length === 0) return { reason: 'available' };
  if (!plans.isSuccess) return { reason: 'unknown' };
  const plan = plans.data.find((candidate) => candidate.id === subscription.data.effectivePlan);
  // Motivo misto: se ao menos uma funcionalidade faltante não está no plano efetivo, vale o upsell (`plan`);
  // `exception` só quando o plano incluiria todas as que faltam.
  return { reason: missing.every((feature) => plan?.capabilities.includes(feature)) ? 'exception' : 'plan' };
}

/** Título do painel de recurso ausente: mantém o do plano (ex.: "Recurso Pró") só quando é o plano que não o inclui. */
export function useFeatureTitle(features: readonly string[] | string, planTitle: string): string {
  const { reason } = useFeatureNotice(typeof features === 'string' ? [features] : features);
  if (reason === 'plan') return planTitle;
  return reason === 'loading' ? 'Recursos do plano' : 'Recurso indisponível';
}

export const FEATURE_UNAVAILABLE_TEXT = 'Este recurso não está disponível para esta clínica. Fale com o suporte.';
export const FEATURE_UNKNOWN_TEXT = 'Este recurso não está disponível no momento.';

/** Funcionalidade que a API exige para mutar um acompanhamento de cada tipo de oferta (`requireOfferMutationCapability`). */
export function offerFeature(offerType: string): string | null {
  if (offerType === 'combo') return 'catalog.combos';
  if (offerType === 'plan') return 'catalog.clinical_plans';
  if (offerType === 'event') return 'events';
  return null;
}

/** Renderiza `children` só com a funcionalidade liberada; carregando ou em erro, mostra o `fallback`. */
export function FeatureGate({ feature, fallback = null, children }: { feature: string; fallback?: ReactNode; children: ReactNode }) {
  const { has } = useEntitlements();
  return <>{has(feature) ? children : fallback}</>;
}
