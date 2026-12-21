import { Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { useEntitlements } from '@/lib/entitlements';
import { saasSubscriptionQuery } from '@/lib/queries';

// `feature` é a funcionalidade cuja ausência motiva o aviso; sem ela vale `followups`.
export function StandardPlanNotice({ feature = 'followups' }: { feature?: string } = {}) {
  const subscription = useQuery(saasSubscriptionQuery);
  const { has } = useEntitlements();
  if (subscription.isPending) return <p role="status" className="text-sm text-muted-foreground">Verificando recursos do plano…</p>;
  if (subscription.isError) return <p role="alert" className="text-sm text-destructive">Não foi possível verificar os recursos do plano.</p>;
  if (has(feature)) return null;
  return (
    <p role="note" className="rounded-lg border border-border bg-muted p-3 text-sm">
      Combos, planos clínicos e acompanhamentos estão disponíveis no Standard.{' '}
      <Link className="underline" to="/planos-saas">Conheça os planos</Link>
    </p>
  );
}
