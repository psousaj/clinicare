import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ChevronRight, Globe } from 'lucide-react';
import { StatusBadge } from '@/components/StatusBadge';
import { withoutProtocol } from '@/lib/clinicSite';
import { CLINIC_SITE_FEATURE, useFeatureNotice } from '@/lib/entitlements';
import type { Tone } from '@/lib/format';
import { usePermissions } from '@/lib/permissions';
import { clinicSiteQuery } from '@/lib/queries';
import './clinic-site.css';

/** Atalho para o editor do site, com a situação dele. Só para quem gerencia a clínica; para os demais não aparece nada. */
export function ClinicSiteShortcut() {
  const { can } = usePermissions();
  const { reason } = useFeatureNotice([CLINIC_SITE_FEATURE]);
  const available = reason === 'available';
  const { data, isError } = useQuery({ ...clinicSiteQuery, enabled: available && can('clinic.manage') });
  if (!can('clinic.manage')) return null;
  const state: { tone: Tone; label: string; text: string } | undefined = available
    ? data && (data.published ? { tone: 'success', label: 'No ar', text: withoutProtocol(data.publicUrl) }
      : data.saved ? { tone: 'warning', label: 'Fora do ar', text: 'Só a equipe vê. Publique quando estiver pronto.' }
        : { tone: 'neutral', label: 'Não criado', text: 'Já há um começo pronto com os dados da clínica.' })
    : reason === 'plan' ? { tone: 'neutral', label: 'Plano Pró', text: 'Uma página da clínica para divulgar no WhatsApp e no Instagram.' } : undefined;
  return (
    <Link to="/site-da-clinica" className="site-shortcut">
      <Globe aria-hidden="true" />
      <span className="site-shortcut-text"><strong>Site da clínica</strong><small>{state?.text ?? (isError ? 'Não foi possível ver a situação agora.' : 'A página pública da clínica.')}</small></span>
      {state && <StatusBadge tone={state.tone}>{state.label}</StatusBadge>}
      <ChevronRight aria-hidden="true" />
    </Link>
  );
}
