export type PlanId = 'free' | 'standard' | 'pro';
export type SubscriptionStatus = 'active' | 'paused' | 'inactive';
export type Admin = { id: string; name: string; email: string };
export type Subscription = { planId: PlanId; status: SubscriptionStatus; startedAt: string; endedAt: string | null };
export type PlanRequest = {
  id: string; tenantId: string; clinicName: string; requestedPlanId: PlanId;
  status: 'pending' | 'approved' | 'rejected' | 'withdrawn';
  requestedByName: string | null; requestedByEmail: string | null;
  createdAt: string; resolvedAt: string | null; resolutionNote: string | null; resolvedByName: string | null;
};
export type ClinicSummary = {
  id: string; name: string; active: boolean; createdAt: string; effectivePlan: PlanId; subscription: Subscription | null;
  pendingRequest: { id: string; requestedPlanId: PlanId; createdAt: string } | null;
  administrators: { name: string; email: string }[];
};
export type ClinicDetail = Omit<ClinicSummary, 'pendingRequest' | 'administrators'> & {
  cnpj: string | null; address: string | null; phone: string | null;
  administrators: { name: string; email: string; emailVerified: boolean }[];
  events: { id: string; occurredAt: string; fromPlanId: PlanId | null; toPlanId: PlanId | null; fromStatus: SubscriptionStatus | null; toStatus: SubscriptionStatus; actorName: string; actorKind: 'platform' | 'clinic' }[];
  requests: PlanRequest[];
};
export type CatalogPlan = { id: PlanId; name: string; rank: number; capabilities: string[]; priceCents: number | null; billingInterval: 'month' | 'year' | null; available: boolean };

export class ApiError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

export async function api<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const response = await fetch(path, {
    method: init.method ?? 'GET',
    credentials: 'same-origin',
    headers: init.body === undefined ? undefined : { 'content-type': 'application/json' },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const data = await response.json().catch(() => null) as { error?: string } | null;
  if (!response.ok) throw new ApiError(data?.error ?? 'Não foi possível concluir.', response.status);
  return data as T;
}

export const planNames: Record<PlanId, string> = { free: 'Free', standard: 'Standard', pro: 'Pró' };

export function commercialStatus(subscription: Subscription | null) {
  if (!subscription) return 'Sem plano pago';
  if (subscription.status === 'active') return `${planNames[subscription.planId]} ativo`;
  if (subscription.status === 'paused') return `${planNames[subscription.planId]} pausado`;
  return `${planNames[subscription.planId]} cancelado`;
}

const dateTime = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
export const formatDateTime = (value: string) => dateTime.format(new Date(value));
export const formatPrice = (plan: Pick<CatalogPlan, 'priceCents' | 'billingInterval'>) => plan.priceCents === null
  ? 'Sem preço definido'
  : `${new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(plan.priceCents / 100)} / ${plan.billingInterval === 'year' ? 'ano' : 'mês'}`;
