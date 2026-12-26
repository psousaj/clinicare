import { useQuery } from '@tanstack/react-query';
import { createFileRoute } from '@tanstack/react-router';
import { Download } from 'lucide-react';
import { z } from 'zod';
import { ClinicLogo } from '@/components/ClinicLogo';
import { FinanceReportsGate } from '@/components/finance/FinanceReportsGate';
import { MonthNavigator } from '@/components/finance/MonthNavigator';
import { PrintPage } from '@/components/finance/PrintPage';
import { QueryError } from '@/components/QueryState';
import { Button } from '@/components/ui/button';
import { downloadCsv } from '@/lib/csv';
import { civil, clinicMonth, MONTH_PATTERN, monthName } from '@/lib/finance';
import { currency } from '@/lib/format';
import { managementReportCsv, managementReportQuery, professionalRows, reportPeriod, serviceRows, type ManagementReport, type ProductionRow } from '@/lib/management-report';
import { usePermissions } from '@/lib/permissions';

export const Route = createFileRoute('/_app/financeiro/relatorio')({
  staticData: { access: 'finance' },
  validateSearch: z.object({ month: z.string().regex(MONTH_PATTERN).optional().catch(undefined) }),
  component: () => <FinanceReportsGate><ManagementReportPage /></FinanceReportsGate>,
});

function ManagementReportPage() {
  const navigate = Route.useNavigate();
  // Mês que ainda não começou não tem o que mostrar.
  const current = clinicMonth(), { month: requested = current } = Route.useSearch(), month = requested > current ? current : requested;
  const query = useQuery(managementReportQuery(month)), report = query.isError ? undefined : query.data;
  return (
    <PrintPage
      margin="14mm" title={`Relatório gerencial ${month}`} back={{ to: '/financeiro', search: { tab: 'overview', month } }} backLabel="Voltar ao financeiro" ready={!!report}
      actions={report && <Button type="button" variant="outline" onClick={() => downloadCsv(`relatorio-gerencial-${report.month}.csv`, managementReportCsv(report))}><Download aria-hidden="true" /> Baixar CSV</Button>}
      // Trocar de mês não empilha no histórico: o Voltar sai do relatório.
      notice={<MonthNavigator month={month} until={current} onChange={(next) => { void navigate({ search: { month: next === current ? undefined : next }, replace: true }); }} />}
    >
      {query.isPending && <p role="status" className="m-0 text-sm text-foreground-quiet">Somando {monthName(month)}…</p>}
      {query.isError && <section className="panel"><QueryError query={query} /></section>}
      {report && <Sheet report={report} />}
    </PrintPage>
  );
}

const whole = (amount: number) => amount.toLocaleString('pt-BR');
const sessions = (amount: number) => `${whole(amount)} ${amount === 1 ? 'atendimento' : 'atendimentos'}`;

function Sheet({ report }: { report: ManagementReport }) {
  const tenant = usePermissions().account.data?.tenant;
  const { attendances, newPatients, noShows, cancellations, production, receivedCents, position } = report;
  return (
    <article data-sheet="statement" aria-label={`Relatório gerencial de ${monthName(report.month)}`} className="print-sheet paper grid min-w-0 gap-7 rounded-[14px] border border-solid border-border p-4 shadow-xs sm:p-8">
      <header className="flex flex-wrap items-start justify-between gap-x-8 gap-y-4">
        <div className="min-w-0 flex-[1_1_16rem]">
          <h2 className="m-0 font-display text-2xl leading-tight font-extrabold tracking-tight">Relatório gerencial</h2>
          <p className="m-0 mt-1 text-sm first-letter:uppercase">{reportPeriod(report)}</p>
        </div>
        {tenant && <div className="flex min-w-0 items-center gap-3 text-sm font-semibold">{tenant.logoUrl && <ClinicLogo name={tenant.name} src={tenant.logoUrl} className="max-w-[180px] [--logo-height:40px]" />}<span>{tenant.name}</span></div>}
      </header>
      <div className="keep-together grid gap-3">
        <dl className="m-0 flex flex-wrap gap-x-6 gap-y-3 border-0 border-y-2 border-solid border-foreground py-4">
          <Figure label="Produção" cents={production.totalCents} />
          <Figure label="Recebido" cents={receivedCents} />
        </dl>
        <p className="m-0 max-w-[68ch] text-sm text-foreground-quiet">Produção é o valor das sessões realizadas no mês; recebido é o dinheiro que entrou no mês, mesmo de sessões de outros meses ou que ainda vão acontecer.</p>
      </div>
      <dl className="keep-together m-0 grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-4 print:grid-cols-4">
        <Total label="Atendimentos" amount={whole(attendances)} />
        <Total label="Pacientes novos" amount={whole(newPatients)} />
        <Total label="Faltas" amount={whole(noShows)} />
        <Total label="Cancelados" amount={whole(cancellations)} />
      </dl>
      {attendances === 0 ? <p className="m-0 text-sm text-foreground-quiet">Nenhum atendimento realizado em {monthName(report.month)}.</p> : (
        <>
          <ProductionTable title="Produção por profissional" column="Profissional" rows={professionalRows(report)} report={report} />
          <ProductionTable title="Produção por serviço" column="Serviço" rows={serviceRows(report)} report={report} />
        </>
      )}
      <section aria-labelledby="report-today" className="keep-together rounded-[14px] bg-accent p-4 print:rounded-none print:border-0 print:border-t print:border-solid print:border-border print:bg-transparent print:px-0">
        <h3 id="report-today" className="m-0 font-display text-base font-bold tracking-tight">Como está hoje, {civil(position.date)}</h3>
        <p className="m-0 mt-1 text-sm text-foreground-soft">Não muda com o mês escolhido. O em atraso já está dentro do a receber.</p>
        <dl className="m-0 mt-3 grid grid-cols-2 gap-x-6">
          <Total label="A receber" amount={currency(position.receivableCents)} />
          <Total label="Em atraso" amount={currency(position.overdueCents)} />
        </dl>
      </section>
    </article>
  );
}

const Figure = ({ label, cents }: { label: string; cents: number }) => (
  <div className="flex-[1_1_8rem]"><dt className="text-sm">{label}</dt><dd className="m-0 font-display text-[clamp(1.25rem,5.4vw,1.75rem)] leading-tight whitespace-nowrap font-extrabold tracking-tight tabular-nums">{currency(cents)}</dd></div>
);
const Total = ({ label, amount }: { label: string; amount: string }) => (
  <div className="min-w-0"><dt className="text-sm">{label}</dt><dd className="m-0 text-lg font-bold tabular-nums">{amount}</dd></div>
);

const number = 'py-2 pl-3 sm:pl-6 print:pl-6 text-right align-top whitespace-nowrap tabular-nums';
/** No celular a quantidade vai para baixo do nome, que costuma ser comprido. */
const wide = 'hidden sm:table-cell print:table-cell', narrow = 'block text-[13px] text-foreground-quiet sm:hidden print:hidden';
function ProductionTable({ title, column, rows, report: { attendances, production } }: { title: string; column: string; rows: ProductionRow[]; report: ManagementReport }) {
  return (
    <table className="w-full border-collapse text-left text-sm">
      <caption className="pb-1 text-left font-display text-base font-bold tracking-tight">{title}</caption>
      <thead className="text-xs text-foreground-quiet">
        <tr className="[overflow-wrap:normal]">
          <th scope="col" className="w-full py-2 pr-3 font-medium">{column}</th>
          <th scope="col" className={`${wide} py-2 pl-6 text-right font-medium`}>Atendimentos</th>
          <th scope="col" className="py-2 pl-3 text-right font-medium">Valor</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(({ key, name, attendances: done, valueCents }) => (
          <tr key={key} className="border-0 border-t border-solid border-border">
            <th scope="row" className="py-2 pr-3 align-top font-normal">{name}<span className={narrow}>{sessions(done)}</span></th>
            <td className={`${number} ${wide}`}>{whole(done)}</td>
            <td className={number}>{valueCents === null ? <><span aria-hidden="true">–</span><span className="sr-only">Não soma na produção</span></> : currency(valueCents)}</td>
          </tr>
        ))}
        {/* No corpo, e não em `tfoot`, que o navegador repete em cada página impressa. */}
        <tr className="break-before-avoid border-0 border-t border-solid border-foreground font-semibold">
          <th scope="row" className="py-2 pr-3 align-top">Total<span className={`${narrow} font-normal`}>{sessions(attendances)}</span></th><td className={`${number} ${wide}`}>{whole(attendances)}</td><td className={number}>{currency(production.totalCents)}</td>
        </tr>
      </tbody>
    </table>
  );
}
