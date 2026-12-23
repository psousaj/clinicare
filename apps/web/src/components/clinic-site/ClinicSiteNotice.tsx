import { StandardPlanNotice } from '@/components/StandardPlanNotice';
import { CLINIC_SITE_FEATURE, useFeatureNotice, useFeatureTitle } from '@/lib/entitlements';

const KEPT = 'Se a clínica já tinha um site, ele fica fora do ar enquanto o recurso não estiver disponível. Textos, fotos e endereço continuam guardados.';

/** Sem o recurso: o que é o site, um exemplo e a saída. A API não diz se já havia um site, então o aviso vale para os dois casos. */
export function ClinicSiteNotice() {
  const { reason } = useFeatureNotice([CLINIC_SITE_FEATURE]);
  const title = useFeatureTitle(CLINIC_SITE_FEATURE, 'Uma página da clínica para mandar no WhatsApp');
  if (reason === 'loading' || reason === 'error') return <section className="panel site-notice"><StandardPlanNotice feature={CLINIC_SITE_FEATURE} /></section>;
  return (
    <section className="panel site-notice">
      <div className="site-notice-text">
        <h2>{title}</h2>
        {reason === 'plan' && (
          <>
            <p>Fotos, procedimentos, horários e um botão que abre a conversa no WhatsApp da clínica, num endereço só seu.</p>
            <p>Quem preencher o formulário do site aparece em Oportunidades, com nome e telefone, para a equipe chamar.</p>
          </>
        )}
        <StandardPlanNotice feature={CLINIC_SITE_FEATURE} upsell="O site da clínica está disponível no Pró." />
        <p className="site-hint">{KEPT}</p>
      </div>
      {reason === 'plan' && (
        <figure className="site-sample">
          <div aria-hidden="true">
            <div className="site-sample-wall"><span>CE</span><b>Clínica Exemplo</b><i>Marque seu horário pelo WhatsApp</i></div>
            <p>Limpeza de pele, peeling e drenagem.</p>
            <ul><li>Limpeza de pele <span>60 min</span></li><li>Peeling <span>40 min</span></li><li>Drenagem <span>50 min</span></li></ul>
            <em>Chamar no WhatsApp</em>
          </div>
          <figcaption>Exemplo, com dados fictícios</figcaption>
        </figure>
      )}
    </section>
  );
}
