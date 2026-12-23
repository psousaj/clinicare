import { useQuery } from '@tanstack/react-query';
import { createFileRoute } from '@tanstack/react-router';
import { z } from 'zod';
import { ClinicLogo } from '@/components/ClinicLogo';
import { COMMISSION_RULE } from '@/components/finance/CommissionsPanel';
import { FinanceReportsGate } from '@/components/finance/FinanceReportsGate';
import { PrintPage } from '@/components/finance/PrintPage';
import { QueryError } from '@/components/QueryState';
import { capitalize, civil, clinicMonth, clinicToday, count, formatPercent, MONTH_PATTERN, monthName } from '@/lib/finance';
import { currency } from '@/lib/format';
import { usePermissions } from '@/lib/permissions';
import { commissionDetailQuery } from '@/lib/queries';
import type { CommissionDetail } from '@/lib/schemas';

export const Route = createFileRoute('/_app/financeiro/repasse/$userId')({
  staticData: { access: 'finance' },
  validateSearch: z.object({ month: z.string().regex(MONTH_PATTERN).optional().catch(undefined) }),
  component: () => <FinanceReportsGate><CommissionStatement /></FinanceReportsGate>,
});

function CommissionStatement() {
  const { userId } = Route.useParams();
  const { month = clinicMonth() } = Route.useSearch();
  const query = useQuery(commissionDetailQuery(userId, month));
  return (
    <PrintPage margin="14mm" title={query.data && `Repasse ${query.data.name} ${month}`} back={{ to: '/financeiro', search: { tab: 'commissions', month } }} backLabel="Voltar ao repasse" ready={!!query.data?.lines.length}>
      {query.isPending && <p role="status" className="m-0 text-sm text-[#5b6862]">Carregando as sessões…</p>}
      {query.isError && <section className="panel"><QueryError query={query} /></section>}
      {query.data && <Sheet detail={query.data} />}
    </PrintPage>
  );
}

const cell = 'py-2 pr-3 align-top';
const amount = 'py-2 pl-3 text-right align-top whitespace-nowrap tabular-nums';

function Sheet({ detail: { month, name, summary, lines } }: { detail: CommissionDetail }) {
  const tenant = usePermissions().account.data?.tenant;
  const withoutRate = lines.filter((line) => line.basisPoints === null).length;
  return (
    <article data-sheet="statement" aria-label={`Repasse de ${name} em ${monthName(month)}`} className="print-sheet grid min-w-0 gap-6 rounded-[14px] border border-solid border-border p-4 shadow-xs sm:p-8">
      <header className="flex flex-wrap items-start justify-between gap-x-8 gap-y-4">
        <div className="min-w-0 flex-[1_1_16rem]">
          <h2 className="m-0 font-display text-2xl leading-tight font-extrabold tracking-tight">{name}</h2>
          <p className="m-0 mt-1 text-sm">Repasse de {monthName(month)}{month === clinicMonth() && `, até ${civil(clinicToday())}`}</p>
        </div>
        {tenant && <div className="flex min-w-0 items-center gap-3 text-sm font-semibold">{tenant.logoUrl && <ClinicLogo name={tenant.name} src={tenant.logoUrl} className="max-w-[180px] [--logo-height:40px]" />}<span>{tenant.name}</span></div>}
      </header>
      <dl className="m-0 flex flex-wrap items-end gap-x-10 gap-y-3 border-0 border-y-2 border-solid border-foreground py-4">
        <div><dt className="text-sm">Repasse</dt><dd className="m-0 font-display text-[1.75rem] leading-tight font-extrabold tracking-tight tabular-nums">{currency(summary.commissionCents)}</dd></div>
        <div><dt className="text-sm">Sessões realizadas</dt><dd className="m-0 text-lg font-bold tabular-nums">{summary.attendances}</dd></div>
        <div><dt className="text-sm">Valor das sessões</dt><dd className="m-0 text-lg font-bold tabular-nums">{currency(summary.valueCents)}</dd></div>
      </dl>
      {lines.length === 0 ? <p className="m-0 text-sm">Nenhuma sessão realizada em {monthName(month)}.</p> : (
        // No celular (e só nele), valor e percentual descem para baixo do nome: cinco colunas não cabem.
        <table className="w-full border-collapse text-left text-sm">
          <caption className="sr-only">{capitalize(monthName(month))}: cada sessão, o valor, o percentual e o repasse</caption>
          <thead className="text-xs text-[#5b6862]">
            <tr>
              <th scope="col" className={`${cell} font-medium`}>Data</th><th scope="col" className={`${cell} font-medium`}>Sessão</th>
              <th scope="col" className={`${amount} font-medium max-sm:hidden`}>Valor da sessão</th><th scope="col" className={`${amount} font-medium max-sm:hidden`}>Percentual</th><th scope="col" className={`${amount} font-medium`}>Repasse</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((line) => {
              const value = line.valueCents === null ? 'sem valor' : currency(line.valueCents), percent = line.basisPoints === null ? 'sem percentual' : formatPercent(line.basisPoints);
              return (
                <tr key={line.attendanceId} className="border-0 border-t border-solid border-border">
                  <td className={`${cell} whitespace-nowrap tabular-nums`}><time dateTime={line.date}>{line.date.slice(8)}/{line.date.slice(5, 7)}</time></td>
                  <td className={cell}><strong className="font-semibold">{line.patientName}</strong><span className="block text-[#5b6862]">{line.procedureName}</span><span className="block text-xs text-[#5b6862] tabular-nums sm:hidden">{value}, {percent}</span></td>
                  <td className={`${amount} max-sm:hidden`}>{value}</td><td className={`${amount} max-sm:hidden`}>{percent}</td>
                  <td className={`${amount} font-semibold`}>{line.commissionCents === null ? <><span aria-hidden="true">–</span><span className="sr-only">Sem repasse</span></> : currency(line.commissionCents)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      <footer className="keep-together grid gap-1 text-xs text-[#5b6862]">
        <span>{COMMISSION_RULE}</span>
        {summary.withoutValue > 0 && <span>{count(summary.withoutValue, 'sessão não tem', 'sessões não têm')} preço gravado e não {summary.withoutValue === 1 ? 'entra' : 'entram'} no repasse.</span>}
        {withoutRate > 0 && <span>{count(withoutRate, 'sessão foi feita', 'sessões foram feitas')} em dias sem percentual definido e não {withoutRate === 1 ? 'entra' : 'entram'} no repasse.</span>}
      </footer>
    </article>
  );
}
