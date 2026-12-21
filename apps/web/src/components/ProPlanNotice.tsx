import { Link } from '@tanstack/react-router';
import { FEATURE_UNAVAILABLE_TEXT, FEATURE_UNKNOWN_TEXT, useFeatureNotice } from '@/lib/entitlements';

export function ProPlanNotice() {
  const { reason } = useFeatureNotice(['events']);
  if (reason === 'loading') return <p role="status" className="text-sm text-muted-foreground">Verificando recursos do plano…</p>;
  if (reason === 'error') return <p role="alert" className="text-sm text-destructive">Não foi possível verificar os recursos do plano.</p>;
  if (reason === 'available') return null;
  if (reason === 'exception') return <p role="note" className="rounded-lg border border-border bg-muted p-3 text-sm">{FEATURE_UNAVAILABLE_TEXT}</p>;
  if (reason === 'unknown') return <p role="note" className="rounded-lg border border-border bg-muted p-3 text-sm">{FEATURE_UNKNOWN_TEXT}</p>;
  return (
    <p role="note" className="rounded-lg border border-border bg-muted p-3 text-sm">
      Eventos, Procedimentos do evento e inscrições estão disponíveis no Pró.{' '}
      <Link className="underline" to="/planos-saas">Conheça os planos</Link>
    </p>
  );
}
