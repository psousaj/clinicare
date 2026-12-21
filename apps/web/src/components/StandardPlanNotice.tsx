import { Link } from '@tanstack/react-router';
import { FEATURE_UNAVAILABLE_TEXT, FEATURE_UNKNOWN_TEXT, useFeatureNotice } from '@/lib/entitlements';

const DEFAULT_UPSELL = 'Combos, planos clínicos e acompanhamentos estão disponíveis no Standard.';

type StandardPlanNoticeProps = {
  /** Funcionalidade (ou todas as funcionalidades) cuja ausência motiva o aviso; sem ela vale `followups`. */
  feature?: string | readonly string[];
  /** Texto do upsell quando é o plano que não inclui; o padrão cita combos, planos clínicos e acompanhamentos. */
  upsell?: string;
  /** Texto quando a clínica perdeu a funcionalidade por exceção; o padrão é o aviso genérico de indisponibilidade. */
  unavailable?: string;
};

export function StandardPlanNotice({ feature = 'followups', upsell = DEFAULT_UPSELL, unavailable = FEATURE_UNAVAILABLE_TEXT }: StandardPlanNoticeProps = {}) {
  const { reason } = useFeatureNotice(typeof feature === 'string' ? [feature] : feature);
  if (reason === 'loading') return <p role="status" className="text-sm text-muted-foreground">Verificando recursos do plano…</p>;
  if (reason === 'error') return <p role="alert" className="text-sm text-destructive">Não foi possível verificar os recursos do plano.</p>;
  if (reason === 'available') return null;
  if (reason === 'exception') return <p role="note" className="rounded-lg border border-border bg-muted p-3 text-sm">{unavailable}</p>;
  // Sem `planFeatures` na resposta não dá para afirmar o motivo: texto neutro, sem upsell nem menção a plano.
  if (reason === 'unknown') return <p role="note" className="rounded-lg border border-border bg-muted p-3 text-sm">{FEATURE_UNKNOWN_TEXT}</p>;
  return (
    <p role="note" className="rounded-lg border border-border bg-muted p-3 text-sm">
      {upsell}{' '}
      <Link className="underline" to="/planos-saas">Conheça os planos</Link>
    </p>
  );
}
