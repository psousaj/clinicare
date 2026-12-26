import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useEffect, type ReactNode } from 'react';
import { onSaasCapabilityRequired } from '@/lib/api';
import { keys, SAAS_SUBSCRIPTION_REFETCH_MS, saasSubscriptionQuery } from '@/lib/queries';

// Intervalo mínimo entre invalidações disparadas por 403: um 403 repetido (ou vários ouvintes) não vira laço de refetch.
const CAPABILITY_REFRESH_MIN_INTERVAL_MS = 5_000;
const lastCapabilityRefresh = new WeakMap<QueryClient, number>();

function refreshSubscriptionAfterCapabilityError(queryClient: QueryClient) {
  // Já recarregando: a resposta em voo cobre este 403.
  if (queryClient.isFetching({ queryKey: keys.saasSubscription }) > 0) return;
  const now = Date.now();
  const last = lastCapabilityRefresh.get(queryClient);
  if (last !== undefined && now - last < CAPABILITY_REFRESH_MIN_INTERVAL_MS) return;
  lastCapabilityRefresh.set(queryClient, now);
  void queryClient.invalidateQueries({ queryKey: keys.saasSubscription });
}

/** Liga o cache da assinatura ao 403 `SAAS_CAPABILITY_REQUIRED`; desliga o ouvinte ao desmontar. */
function useInvalidateOnCapabilityError() {
  const queryClient = useQueryClient();
  useEffect(() => onSaasCapabilityRequired(() => refreshSubscriptionAfterCapabilityError(queryClient)), [queryClient]);
}

/** Assinatura da clínica, invalidada assim que qualquer chamada da API responde 403 `SAAS_CAPABILITY_REQUIRED`. */
function useSaasSubscription() {
  useInvalidateOnCapabilityError();
  return useQuery(saasSubscriptionQuery);
}

/**
 * Recarrega a assinatura a cada 60 s, só com a aba visível. Use uma única vez, no layout autenticado:
 * o intervalo fica só neste observador (cada observador com `refetchInterval` cria um timer), enquanto os demais
 * consumidores da mesma query apenas leem o cache. O foco da janela fica na própria `saasSubscriptionQuery`.
 */
export function useSaasSubscriptionPolling() {
  useQuery({ ...saasSubscriptionQuery, refetchInterval: SAAS_SUBSCRIPTION_REFETCH_MS, refetchIntervalInBackground: false });
}

/**
 * Funcionalidades liberadas à clínica (plano efetivo + exceções comerciais), vindas de `/api/saas/subscription`.
 * Sem dado válido (carregando ou falha na primeira carga), `has` nega o acesso. Uma recarga que falha mantém o
 * último dado válido: a clínica não perde recursos (nem desmonta formulários) por uma falha passageira do polling.
 */
export function useEntitlements() {
  const subscription = useSaasSubscription();
  const granted = subscription.data?.entitlements ?? [];
  return {
    has: (feature: string) => subscription.data !== undefined && granted.includes(feature),
    isPending: subscription.isPending,
    // Só é erro sem dado válido; falha de recarga com dado em cache não conta.
    isError: subscription.isError && subscription.data === undefined,
  };
}

/**
 * Motivo da (in)disponibilidade de uma funcionalidade:
 * - `loading`/`error`: a assinatura ainda carrega ou falhou na primeira carga;
 * - `available`: a clínica tem tudo;
 * - `plan`: o plano efetivo não a inclui (vale o upsell);
 * - `exception`: o plano a inclui, mas a clínica perdeu por exceção (contratar plano não resolve);
 * - `unknown`: falta, mas a API (versão anterior) não informou `planFeatures`: sem como saber o motivo, nada de upsell.
 * `loading`/`error` só valem sem dado válido: uma recarga que falha mantém o último estado.
 */
export type FeatureReason = 'loading' | 'error' | 'available' | 'plan' | 'exception' | 'unknown';

/**
 * Explica a ausência de `features` (todas exigidas). Distingue exceção da clínica de plano que não inclui
 * comparando as funcionalidades faltantes com `planFeatures` (plano efetivo, sem exceções) da própria assinatura,
 * então o motivo acompanha a assinatura ao vivo e não depende da matriz de planos em cache.
 */
export function useFeatureNotice(features: readonly string[]): { reason: FeatureReason } {
  const subscription = useSaasSubscription();
  if (subscription.data === undefined) return { reason: subscription.isError ? 'error' : 'loading' };
  const { entitlements, planFeatures } = subscription.data;
  const missing = features.filter((feature) => !entitlements.includes(feature));
  if (missing.length === 0) return { reason: 'available' };
  if (planFeatures === undefined) return { reason: 'unknown' };
  // Motivo misto: se ao menos uma funcionalidade faltante não está no plano efetivo, vale o upsell (`plan`);
  // `exception` só quando o plano incluiria todas as que faltam.
  return { reason: missing.every((feature) => planFeatures.includes(feature)) ? 'exception' : 'plan' };
}

/** Título do painel de recurso ausente: mantém o do plano (ex.: "Recurso Pró") só quando é o plano que não o inclui. */
export function useFeatureTitle(features: readonly string[] | string, planTitle: string): string {
  const { reason } = useFeatureNotice(typeof features === 'string' ? [features] : features);
  if (reason === 'plan') return planTitle;
  return reason === 'loading' ? 'Recursos do plano' : 'Recurso indisponível';
}

/** Marcar e alterar o mapa de aplicações; ler o que já foi registrado não depende dela. */
export const APPLICATION_MAP_FEATURE = 'clinical.application_map';

/** Site público da clínica e o seu editor. */
export const CLINIC_SITE_FEATURE = 'clinic.website';

/** Conexão do WhatsApp da clínica e confirmação automática na véspera. Desconectar não depende dela. */
export const WHATSAPP_AUTOMATION_FEATURE = 'whatsapp.automation';

// Sem a funcionalidade, o que já foi gravado continua legível e exportável; só a escrita é bloqueada.
export const INSTALLMENTS_FEATURE = 'finance.installments';
export const ATTACHMENTS_FEATURE = 'patient.attachments';
export const CLINICAL_NOTES_FEATURE = 'patient.clinical_notes';
export const QUOTES_FEATURE = 'sales.quotes';

export const FEATURE_UNAVAILABLE_TEXT = 'Este recurso não está disponível para esta clínica. Fale com o suporte.';
export const FEATURE_UNKNOWN_TEXT = 'Este recurso não está disponível no momento.';

/** Funcionalidade que a API exige para mutar um acompanhamento de cada tipo de oferta (`requireOfferMutationCapability`). */
export function offerFeature(offerType: string): string | null {
  if (offerType === 'combo') return 'catalog.combos';
  if (offerType === 'plan') return 'catalog.clinical_plans';
  if (offerType === 'event') return 'events';
  return null;
}

/** Se um acompanhamento está congelado: o plano da clínica não inclui a oferta. Nega também enquanto a assinatura carrega ou falha. */
export function useFollowupFrozen() {
  const { has } = useEntitlements();
  return (offerType: string) => {
    const requires = offerFeature(offerType);
    return requires !== null && (!has('appointments.followup_sessions') || !has(requires));
  };
}

/** Renderiza `children` só com a funcionalidade liberada; carregando ou em erro, mostra o `fallback`. */
export function FeatureGate({ feature, fallback = null, children }: { feature: string; fallback?: ReactNode; children: ReactNode }) {
  const { has } = useEntitlements();
  return <>{has(feature) ? children : fallback}</>;
}
