import { StandardPlanNotice } from '@/components/StandardPlanNotice';
import { useFeatureNotice, useFeatureTitle } from '@/lib/entitlements';
import { currency } from '@/lib/format';
import { stageLabels, stages } from '@/lib/opportunities';
import type { OpportunityStage } from '@/lib/schemas';
import './crm.css';

const FEATURE = 'crm.pipeline';
const sample: Partial<Record<OpportunityStage, Array<[name: string, subject: string, cents: number]>>> = {
  new: [['Helena', 'Limpeza de pele', 18_000], ['Bruno', 'Quer saber de peeling', 0]],
  contacted: [['Lívia', 'Toxina botulínica', 90_000]],
  evaluation_scheduled: [['Marcos', 'Harmonização', 240_000]],
  quote: [['Sônia', 'Preenchimento', 160_000]],
  won: [['Teresa', 'Bioestimulador', 210_000]],
};

/** Sem o recurso no plano: diz o que é o quadro e mostra um, com pessoas de exemplo. */
export function PipelineNotice() {
  const { reason } = useFeatureNotice([FEATURE]);
  const title = useFeatureTitle(FEATURE, 'Acompanhe quem pediu informação até virar paciente');
  if (reason === 'loading' || reason === 'error') return <section className="panel"><StandardPlanNotice feature={FEATURE} /></section>;
  return (
    <section className="panel">
      <div className="crm-start">
        <h2>{title}</h2>
        {reason === 'plan' && <p>Cada pessoa interessada vira um cartão, que anda de Novo até Fechado. A equipe vê quem está esperando resposta, há quantos dias e quanto vale cada etapa.</p>}
        <StandardPlanNotice feature={FEATURE} upsell="O quadro de oportunidades está disponível no Pró." />
      </div>
      {reason === 'plan' && (
        <figure className="crm-sample m-0">
          <figcaption className="mb-2 text-xs text-foreground-quiet">Exemplo de quadro, com nomes fictícios</figcaption>
          <div className="crm-stages" aria-hidden="true">
            {stages.map((stage) => <div key={stage} className="crm-stage" data-stage={stage}><span>{stageLabels[stage]}</span> <strong>{sample[stage]?.length ?? 0}</strong></div>)}
          </div>
          <div className="crm-board" aria-hidden="true">
            {stages.map((stage) => {
              const cards = sample[stage] ?? [];
              return (
                <div key={stage} className="crm-column" data-stage={stage} data-active={stage === 'new' || undefined}>
                  <div className="crm-column-head"><h2>{stageLabels[stage]} <span>{cards.length}</span></h2><p>{currency(cards.reduce((total, [, , cents]) => total + cents, 0))}</p></div>
                  <ul className="crm-cards">
                    {cards.map(([name, subject, cents]) => <li key={name} className="crm-card"><span className="crm-card-name">{name}</span><p className="crm-card-subject">{subject}</p>{cents > 0 && <p className="crm-card-value">{currency(cents)}</p>}</li>)}
                  </ul>
                </div>
              );
            })}
          </div>
        </figure>
      )}
    </section>
  );
}
