import { ClinicLogo } from '@/components/ClinicLogo';
import { longDate } from '@/lib/civilDate';
import { count } from '@/lib/finance';
import { currency } from '@/lib/format';
import { installmentsText, type QuoteContent } from '@/lib/quotes';
import './quotes.css';

/** Até aqui as datas cabem à vista; acima disso, ficam atrás de um toque. */
const VISIBLE_INSTALLMENTS = 4;
const sessionsText = (sessions: number) => count(sessions, 'sessão', 'sessões');

export function QuoteClinic({ name, logoUrl }: { name: string; logoUrl: string | null | undefined }) {
  return (
    <div className="flex min-w-0 items-center gap-3">
      <ClinicLogo name={name} src={logoUrl} className="[--logo-height:52px]" />
      <strong className="min-w-0 font-display text-base break-words">{name}</strong>
    </div>
  );
}

/** O orçamento como o paciente lê. A prévia da equipe usa este mesmo componente, para as duas telas nunca divergirem. */
export function QuoteDocument({ quote }: { quote: QuoteContent }) {
  const { items, offerName, subtotalCents, discountCents, totalCents, depositCents, installments } = quote;
  // Combo e plano têm um preço só, do pacote.
  const bundle = items.every((item) => item.totalCents === undefined);
  const short = installments.length <= VISIBLE_INSTALLMENTS;
  const dates = (
    <ol className="quote-dates">
      {installments.map(({ dueOn, amountCents }) => <li key={dueOn}><span>{longDate(dueOn)}</span><span>{currency(amountCents)}</span></li>)}
    </ol>
  );
  return (
    <div className="quote-document">
      {quote.message && <p className="quote-message">{quote.message}</p>}
      <div className="quote-lines">
        {bundle && <p className="quote-bundle"><strong>{offerName}</strong>{discountCents > 0 && <span>{currency(subtotalCents)}</span>}</p>}
        <ul aria-label="O que está incluído" data-bundle={bundle || undefined}>
          {items.map((item, index) => (
            <li key={index}>
              <span>{item.name}<small>{sessionsText(item.sessions)}</small></span>
              {item.totalCents !== undefined && <span>{currency(item.totalCents)}</span>}
            </li>
          ))}
        </ul>
        <dl>
          {discountCents > 0 && <>
            {!bundle && <div><dt>Soma</dt><dd>{currency(subtotalCents)}</dd></div>}
            <div><dt>Desconto</dt><dd>− {currency(discountCents)}</dd></div>
          </>}
          <div data-total><dt>Total</dt><dd>{currency(totalCents)}</dd></div>
        </dl>
      </div>
      <section className="quote-payment" aria-label="Pagamento">
        {depositCents > 0 && <p><strong>{currency(depositCents)}</strong> de entrada, no aceite</p>}
        {installments.length === 1 && <p><strong>{currency(installments[0]!.amountCents)}</strong> até {longDate(installments[0]!.dueOn)}</p>}
        {installments.length > 1 && <>
          {/* Com as datas à vista, os valores já estão nelas. */}
          <p><strong>{short ? `${installments.length} parcelas` : installmentsText(installments)}</strong>, uma por mês</p>
          {short ? dates : <details><summary>Ver as datas</summary>{dates}</details>}
        </>}
      </section>
    </div>
  );
}
