import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { DatePicker } from '@/components/pickers';
import { QueryError } from '@/components/QueryState';
import { Label } from '@/components/ui/label';
import { civil, paymentMethods } from '@/lib/finance';
import { currency } from '@/lib/format';
import { usePermissions } from '@/lib/permissions';
import { receptionCashQuery, type Cash } from '@/lib/reception';

/** O caixa do dia. Quem só recebe vê o que registrou; quem tem `finance` vê a clínica inteira e escolhe o dia. */
export function CashPanel() {
  const canSeeClinic = usePermissions().can('finance');
  const [date, setDate] = useState<string>();
  const cash = useQuery(receptionCashQuery(date)), { data } = cash;
  const when = date ? `em ${civil(date)}` : 'hoje';
  const own = data ? data.scope === 'own' : !canSeeClinic;
  return (
    <section className="panel reception-cash" aria-labelledby="caixa-titulo">
      <h2 id="caixa-titulo" className="reception-title">{own ? `Recebido por você ${when}` : date ? `Caixa de ${civil(date)}` : 'Caixa de hoje'}</h2>
      <p className="reception-quiet">{own ? 'Só os pagamentos que você registrou.' : 'Tudo o que a clínica recebeu no dia.'}</p>
      {canSeeClinic && (
        <div className="reception-date">
          <Label htmlFor="caixa-dia">Dia</Label>
          <DatePicker id="caixa-dia" value={date ?? data?.date} onChange={setDate} />
          {date && <button type="button" className="text-button" onClick={() => setDate(undefined)}>Voltar para hoje</button>}
        </div>
      )}
      {!data && (cash.isError ? <QueryError query={cash} /> : <p role="status" className="reception-quiet">Carregando o caixa…</p>)}
      {data && cash.isError && <p className="crm-notice" role="status">O caixa pode estar desatualizado. <button type="button" className="text-button" onClick={() => void cash.refetch()}>Tentar de novo</button></p>}
      {data && <Totals cash={data} />}
    </section>
  );
}

function Totals({ cash: { totalCents, byMethod, byPerson } }: { cash: Cash }) {
  return (
    <>
      <p className="reception-total">{currency(totalCents)}</p>
      <dl className="reception-methods" aria-label="Por forma de pagamento">
        {Object.entries(paymentMethods).map(([method, label]) => <div key={method} data-zero={!byMethod[method] || undefined}><dt>{label}</dt><dd>{currency(byMethod[method] ?? 0)}</dd></div>)}
      </dl>
      {byPerson && byPerson.length > 0 && (
        <>
          <h3 className="reception-subtitle">Quem recebeu</h3>
          <ul className="reception-people">
            {byPerson.map((person) => (
              <li key={person.userId ?? 'sem-registro'}>
                <span>{person.name === null ? 'Sem registro de quem recebeu' : person.name || 'Pessoa da equipe'}</span> <strong>{currency(person.totalCents)}</strong>
                <small>{Object.entries(paymentMethods).filter(([method]) => person.byMethod[method]).map(([method, label]) => `${label} ${currency(person.byMethod[method]!)}`).join(', ')}</small>
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}
