import { StandardPlanNotice } from '@/components/StandardPlanNotice';
import { useFeatureNotice, useFeatureTitle } from '@/lib/entitlements';
import { currency } from '@/lib/format';
import { radarViews } from '@/lib/recovery';
import '@/components/crm/crm.css';
import './recovery.css';

const FEATURE = 'crm.recovery';
const sample = [
  ['no_show_risk', 'Helena', 'Tem horário amanhã, às 14:30, e ainda não confirmou.', 18_000],
  ['stale_quote', 'Marcos', 'Recebeu orçamento de harmonização e a conversa parou há 5 dias.', 240_000],
  ['overdue_return', 'Lívia', 'Fez toxina botulínica há 5 meses. O prazo de voltar venceu há 30 dias.', 90_000],
  ['overdue_installment', 'Renato', 'Tem 1 parcela atrasada do plano corporal. Venceu há 8 dias.', 20_000],
  ['open_balance', 'Sônia', 'Tem saldo em aberto no pacote facial.', 35_000],
] as const;

/** Sem o recurso no plano: o que é o radar, com um exemplo de cada lista. */
export function RecoveryNotice() {
  const { reason } = useFeatureNotice([FEATURE]);
  const title = useFeatureTitle(FEATURE, 'Saiba quem chamar hoje');
  if (reason === 'loading' || reason === 'error') return <section className="panel"><StandardPlanNotice feature={FEATURE} /></section>;
  return (
    <section className="panel">
      <div className="crm-start">
        <h2>{title}</h2>
        {reason === 'plan' && <p>O radar junta quem pode faltar, quem parou no orçamento, quem passou da hora de voltar e quem deve. Cada pessoa vem com o motivo, o valor em jogo e a mensagem pronta para o WhatsApp.</p>}
        <StandardPlanNotice feature={FEATURE} upsell="O radar de recuperação está disponível no Pró." />
      </div>
      {reason === 'plan' && (
        <figure className="m-0">
          <figcaption className="text-xs text-foreground-quiet">Exemplo, com nomes fictícios</figcaption>
          <ul className="radar-list">
            {sample.map(([type, name, why, cents]) => (
              <li key={type} className="radar-item"><div className="radar-who"><h3>{name}</h3><p>{why}</p><p className="radar-last">{radarViews[type].label}</p></div><p className="radar-value"><strong>{currency(cents)}</strong> <span>em jogo</span></p></li>
            ))}
          </ul>
        </figure>
      )}
    </section>
  );
}
