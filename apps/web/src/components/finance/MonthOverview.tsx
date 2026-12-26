import './finance.css';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { FileChartColumn } from 'lucide-react';
import type { ReactNode } from 'react';
import { MonthNavigator } from '@/components/finance/MonthNavigator';
import { QueryError } from '@/components/QueryState';
import { Button } from '@/components/ui/button';
import { capitalize, clinicMonth, clinicToday, comparisonBasis, count, longDate, monthAbbreviation, monthName, variationText } from '@/lib/finance';
import { currency } from '@/lib/format';
import { financeReportQuery } from '@/lib/queries';
import type { FinanceReport } from '@/lib/schemas';
import { cn } from '@/lib/utils';

export function MonthOverview({ month: requested, onMonth }: { month: string; onMonth: (month: string) => void }) {
  // Mês que ainda não começou não tem o que mostrar.
  const current = clinicMonth(), month = requested > current ? current : requested;
  const report = useQuery(financeReportQuery(month));
  const data = report.data;
  const unused = data && !data.receivableCents && !data.openExpenses.count && data.series.every((row) => !row.receivedCents && !row.expensesCents);
  return (
    <div className="grid gap-4">
      <section className="panel grid gap-5" aria-label="Resultado do mês">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <MonthNavigator month={month} until={current} onChange={onMonth} />
          <Button asChild variant="outline"><Link to="/financeiro/relatorio" search={{ month: month === current ? undefined : month }} preload={false}><FileChartColumn aria-hidden="true" /> Relatório gerencial</Link></Button>
        </div>
        <QueryError query={report} />
        {report.isPending && <p role="status" className="m-0 min-h-60 text-sm text-foreground-quiet">Somando {monthName(month)}…</p>}
        {data && unused && <FirstUse />}
        {data && !unused && (
          <div className="grid items-start gap-x-10 gap-y-7 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
            <Result report={data} />
            <LastMonths report={data} onMonth={onMonth} />
          </div>
        )}
      </section>
      {data && !unused && <Today report={data} />}
    </div>
  );
}

function FirstUse() {
  return (
    <div className="grid max-w-[60ch] gap-3">
      <h3 className="m-0 text-base font-semibold">Seu financeiro começa com o primeiro lançamento</h3>
      <p className="m-0 text-sm text-foreground-quiet">O que você recebe vem dos pagamentos registrados em Recebimentos. O que você gasta vem da aba Despesas. Com os dois, esta tela mostra quanto sobrou em cada mês.</p>
      <div className="flex flex-wrap gap-2">
        <Button asChild><Link to="/financeiro" search={{ tab: 'expenses' }}>Registrar uma despesa</Link></Button>
        <Button asChild variant="outline"><Link to="/financeiro" search={{}}>Ir para Recebimentos</Link></Button>
      </div>
    </div>
  );
}

/** A conta do mês, como num caderno: recebido, menos despesas pagas, igual ao saldo. */
function Result({ report }: { report: FinanceReport }) {
  const { comparison, balanceCents, receivedCents, expensesCents } = report;
  return (
    <div className="grid min-w-0 gap-4">
      <div>
        <p className="m-0 text-sm font-medium">Saldo do mês{report.periods.inProgress && ' até agora'}</p>
        <p className={cn('m-0 mt-1 font-display text-[clamp(2rem,9vw,2.75rem)] leading-none font-extrabold tracking-tight tabular-nums', balanceCents < 0 && 'text-destructive')}>{currency(balanceCents)}</p>
        <p className="m-0 mt-2 text-sm text-foreground-quiet">{variationText('balance', comparison.balance, report)}</p>
      </div>
      <dl className="m-0 grid border-0 border-y border-solid border-border">
        <Line term="Recebido" amount={currency(receivedCents)} note={variationText('received', comparison.received, report)} swatch="finance-chart-received" />
        <Line term="Despesas pagas" amount={expensesCents ? `− ${currency(expensesCents)}` : currency(0)} note={variationText('expenses', comparison.expenses, report)} swatch="finance-chart-expenses" />
      </dl>
      <p className="m-0 text-xs text-foreground-quiet">{comparisonBasis(report)} O recebido entra no dia do pagamento do paciente, e a despesa, no dia em que foi paga.</p>
    </div>
  );
}

const Line = ({ term, amount, note, swatch }: { term: string; amount: string; note: string; swatch: string }) => (
  <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-1 border-0 border-t border-solid border-border py-3 first:border-t-0">
    <dt className="flex items-center gap-2 text-[15px] font-medium"><span aria-hidden="true" className={cn('size-2.5 shrink-0 rounded-[3px]', swatch)} />{term}</dt>
    <dd className="m-0 text-right text-[17px] font-bold whitespace-nowrap tabular-nums">{amount}</dd>
    <dd className="col-span-2 m-0 text-sm text-foreground-quiet">{note}</dd>
  </div>
);

/** Topo da escala em número redondo: 1, 2, 2,5 ou 5 vezes uma potência de dez. */
function scaleTop(cents: number) {
  const power = 10 ** Math.floor(Math.log10(Math.max(cents, 100)));
  return [1, 2, 2.5, 5, 10].map((step) => step * power).find((top) => top >= cents)!;
}
const compact = (cents: number) => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL', notation: 'compact', maximumFractionDigits: 1 }).format(cents / 100);

function LastMonths({ report: { series, month }, onMonth }: { report: FinanceReport; onMonth: (month: string) => void }) {
  const top = scaleTop(Math.max(...series.flatMap((row) => [row.receivedCents, row.expensesCents])));
  const height = (cents: number) => ({ height: cents ? `max(2px, ${(cents / top) * 100}%)` : '0' });
  const range = `de ${monthName(series[0]!.month)} a ${monthName(month)}`;
  return (
    <figure className="m-0 grid min-w-0 gap-3" aria-label={`12 meses, ${range}`}>
      <figcaption className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <strong className="text-sm font-medium">12 meses até {monthName(month)}</strong>
        <span className="flex gap-4 text-xs text-foreground-quiet">
          <span className="inline-flex items-center gap-1.5"><span aria-hidden="true" className="finance-chart-received size-2.5 rounded-[3px]" />Recebido</span>
          <span className="inline-flex items-center gap-1.5"><span aria-hidden="true" className="finance-chart-expenses size-2.5 rounded-[3px]" />Despesas pagas</span>
        </span>
      </figcaption>
      <div role="img" aria-label={`Gráfico de barras do recebido e das despesas pagas, ${range}. Os mesmos valores estão na tabela logo abaixo.`} className="min-w-0">
        <p className="m-0 mb-1 border-0 border-b border-dashed border-border text-[11px] text-foreground-quiet tabular-nums">{compact(top)}</p>
        <div className="finance-chart">
          {series.map((row) => (
            <div key={row.month} className="finance-chart-month" data-selected={row.month === month}>
              <div className="finance-chart-bars">
                <span className="finance-chart-received" style={height(row.receivedCents)} />
                <span className="finance-chart-expenses" style={height(row.expensesCents)} />
              </div>
              {monthAbbreviation(row.month)}
            </div>
          ))}
        </div>
      </div>
      <details className="min-w-0 text-sm">
        <summary className="w-fit cursor-pointer py-1 text-sm font-medium text-primary">Ver os 12 meses em tabela</summary>
        <table className="mt-2 w-full border-collapse text-right tabular-nums max-sm:text-xs">
          <caption className="sr-only">Recebido, despesas pagas e saldo, {range}</caption>
          <thead className="text-xs text-foreground-quiet"><tr><th scope="col" className="py-2 text-left font-medium">Mês</th><th scope="col" className="font-medium">Recebido</th><th scope="col" className="font-medium">Despesas</th><th scope="col" className="font-medium">Saldo</th></tr></thead>
          <tbody>
            {[...series].reverse().map((row) => (
              <tr key={row.month} className="border-0 border-t border-solid border-border">
                <th scope="row" className="py-1.5 text-left font-normal">
                  <button type="button" className="text-button text-left" aria-current={row.month === month ? 'true' : undefined} aria-label={`Ver ${monthName(row.month)}`} onClick={() => onMonth(row.month)}>{capitalize(monthAbbreviation(row.month))}/{row.month.slice(2, 4)}</button>
                </th>
                <td>{currency(row.receivedCents)}</td><td>{currency(row.expensesCents)}</td><td className={cn('font-semibold', row.balanceCents < 0 && 'text-destructive')}>{currency(row.balanceCents)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  );
}

/** Posição de hoje: o mesmo número, qualquer que seja o mês escolhido acima. */
function Today({ report: { receivableCents, openExpenses } }: { report: FinanceReport }) {
  return (
    <section aria-labelledby="finance-today" className="rounded-[14px] bg-accent px-3 py-4 sm:px-[22px] sm:py-5">
      <h2 id="finance-today" className="m-0 font-display text-[17px] font-bold tracking-tight">Como está hoje</h2>
      <p className="m-0 mt-1 text-sm text-foreground-soft">Posição de {longDate(clinicToday())}. Não muda com o mês escolhido acima.</p>
      <dl className="m-0 mt-4 grid gap-x-10 gap-y-5 md:grid-cols-2">
        <Position term="A receber dos pacientes" amount={receivableCents} link={receivableCents > 0 && <Link to="/financeiro" search={{ filter: 'pending' }}>Ver quem falta pagar</Link>}>
          {receivableCents ? 'Soma do que falta em acompanhamentos e atendimentos avulsos, menos os cancelados.' : 'Nenhum paciente com saldo em aberto.'}
        </Position>
        <Position term="Despesas em aberto" amount={openExpenses.amountCents} link={openExpenses.count > 0 && <Link to="/financeiro" search={{ tab: 'expenses', scope: 'open' }}>Ver despesas em aberto</Link>}>
          {openExpenses.count === 0 ? 'Nenhuma conta a pagar.' : openExpenses.overdueCount === 0 ? `${count(openExpenses.count, 'conta', 'contas')} a pagar, nenhuma vencida.` : (
            <>{count(openExpenses.count, 'conta', 'contas')} a pagar. <strong className="font-semibold text-danger-ink">{count(openExpenses.overdueCount, 'vencida', 'vencidas')}, {currency(openExpenses.overdueCents)}.</strong></>
          )}
        </Position>
      </dl>
    </section>
  );
}

const Position = ({ term, amount, link, children }: { term: string; amount: number; link: ReactNode; children: ReactNode }) => (
  <div className="min-w-0">
    <dt className="text-sm font-medium">{term}</dt>
    <dd className="m-0 mt-1 text-2xl leading-tight font-bold tabular-nums">{currency(amount)}</dd>
    <dd className="m-0 mt-1 text-sm text-foreground-soft">{children}</dd>
    {link && <dd className="m-0 mt-2 text-sm font-semibold [&_a]:text-primary [&_a]:underline-offset-4">{link}</dd>}
  </div>
);
