import { Link } from '@tanstack/react-router';
import { FEATURE_UNAVAILABLE_TEXT, FEATURE_UNKNOWN_TEXT, useFeatureNotice } from '@/lib/entitlements';

// `feature` é a funcionalidade (ou todas as funcionalidades) cuja ausência motiva o aviso; sem ela vale `followups`.
export function StandardPlanNotice({ feature = 'followups' }: { feature?: string | readonly string[] } = {}) {
  const { reason } = useFeatureNotice(typeof feature === 'string' ? [feature] : feature);
  if (reason === 'loading') return <p role="status" className="text-sm text-muted-foreground">Verificando recursos do plano…</p>;
  if (reason === 'error') return <p role="alert" className="text-sm text-destructive">Não foi possível verificar os recursos do plano.</p>;
  if (reason === 'available') return null;
  if (reason !== 'plan') return <p role="note" className="rounded-lg border border-border bg-muted p-3 text-sm">{reason === 'exception' ? FEATURE_UNAVAILABLE_TEXT : FEATURE_UNKNOWN_TEXT}</p>;
  return (
    <p role="note" className="rounded-lg border border-border bg-muted p-3 text-sm">
      Combos, planos clínicos e acompanhamentos estão disponíveis no Standard.{' '}
      <Link className="underline" to="/planos-saas">Conheça os planos</Link>
    </p>
  );
}
