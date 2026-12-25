import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { currency } from '@/lib/format';
import type { Dashboard } from '@/lib/schemas';

const FEW = 5;

/** Os totais só vêm para quem tem `finance`; quem recebe vê a lista por paciente. O que não veio não vira zero. */
export function TodayMoney({ payments }: { payments: NonNullable<Dashboard['payments']> }) {
  const [all, setAll] = useState(false);
  const { receivables, receivedTodayCents, receivableTotalCents } = payments;
  const hidden = receivables.length - FEW;
  return (
    <section className="panel today-money" aria-labelledby="money-title">
      <h2 id="money-title" className="today-heading">{receivedTodayCents === undefined ? 'A receber de quem foi atendido hoje' : 'Dinheiro de hoje'}</h2>
      {(receivedTodayCents !== undefined || receivableTotalCents !== undefined) && (
        <dl>
          {receivedTodayCents !== undefined && <div><dt>Recebido hoje</dt><dd>{currency(receivedTodayCents)}</dd></div>}
          {receivableTotalCents !== undefined && <div><dt>Falta receber dos atendidos hoje</dt><dd>{currency(receivableTotalCents)}</dd></div>}
        </dl>
      )}
      {receivables.length === 0
        ? <p className="today-quiet">Ninguém atendido hoje ficou com saldo em aberto.</p>
        : (
          <ul>
            {(all ? receivables : receivables.slice(0, FEW)).map(({ patientId, name, balanceCents }) => (
              <li key={patientId}>
                <span>{name}</span> <strong>{currency(balanceCents)}</strong>
                <Link className="text-button" to="/financeiro" search={{ q: name, filter: 'pending' }} aria-label={`Cobrar ${name}`}>Cobrar</Link>
              </li>
            ))}
          </ul>
        )}
      {hidden > 0 && <button type="button" className="text-button" aria-expanded={all} onClick={() => setAll(!all)}>{all ? 'Mostrar menos' : `Ver mais ${hidden}`}</button>}
    </section>
  );
}
