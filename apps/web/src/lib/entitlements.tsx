import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { saasSubscriptionQuery } from '@/lib/queries';

/**
 * Funcionalidades liberadas à clínica (plano efetivo + exceções comerciais), vindas de `/api/saas/subscription`.
 * Enquanto a assinatura carrega ou falha, `has` nega o acesso.
 */
export function useEntitlements() {
  const subscription = useQuery(saasSubscriptionQuery);
  const granted = subscription.data?.entitlements ?? [];
  return {
    has: (feature: string) => !subscription.isPending && !subscription.isError && granted.includes(feature),
    isPending: subscription.isPending,
    isError: subscription.isError,
  };
}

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
