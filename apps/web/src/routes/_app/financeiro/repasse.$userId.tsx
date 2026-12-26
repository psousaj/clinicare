import { useQuery } from '@tanstack/react-query';
import { createFileRoute } from '@tanstack/react-router';
import { z } from 'zod';
import { ClinicLogo } from '@/components/ClinicLogo';
import { COMMISSION_NOTE, COMMISSION_RULE } from '@/components/finance/CommissionsPanel';
import { FinanceReportsGate } from '@/components/finance/FinanceReportsGate';
import { PrintPage } from '@/components/finance/PrintPage';
import { QueryError } from '@/components/QueryState';
import { capitalize, civil, clinicMonth, clinicToday, count, formatPercent, MONTH_PATTERN, monthName, monthNameFrom } from '@/lib/finance';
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
      {query.isPending && <p role="status" className="m-0 text-sm text-foreground-quiet">Carregando as sessões…</p>}
      {query.isError && <section className="panel"><QueryError query={query} /></section>}
      {query.data && <Sheet detail={query.data} />}
    </PrintPage>
  );
}

type Line = CommissionDetail['lines'][number];
const cell = 'py-2 pr-3 align-top';
const amount = 'py-2 pl-3 text-right align-top whitespace-nowrap tabular-nums';
/** Sete colunas só cabem com folga de tela ou no papel; no resto, os números viram uma frase sob o nome. */
const wide = 'hidden lg:table-cell print:table-cell', narrow = 'lg:hidden print:hidden';

/** Quanto da sessão foi pago, em uma frase. */
function paidText({ valueCents, releasedCents, pendingCents }: Line) {
  if (valueCents === null) return 'Sem preço gravado';
  if (!releasedCents) return pendingCents ? `Nada recebido no mês. Falta pagar ${currency(pendingCents)}` : `Sessão de ${currency(valueCents)}, nada recebido no mês`;
  if (releasedCents === valueCents) return `Paga inteira no mês: ${currency(valueCents)}`;
  return `Recebido no mês ${currency(releasedCents)}, de ${currency(valueCents)}. ${pendingCents ? `Falta pagar ${currency(pendingCents)}` : 'Nada mais a pagar'}`;
}

function Sheet({ detail: { month, name, summary, lines } }: { detail: CommissionDetail }) {
  const tenant = usePermissions().account.data?.tenant;
  const current = month === clinicMonth(), monthOnly = monthNameFrom(month, month);
  const withoutRate = lines.filter((line) => line.basisPoints === null).length;
  const earlier = lines.filter((line) => line.date.slice(0, 7) < month), own = lines.filter((line) => line.date.slice(0, 7) >= month);
  return (
    <article data-sheet="statement" aria-label={`Repasse de ${name} em ${monthName(month)}`} className="print-sheet paper grid min-w-0 gap-6 rounded-[14px] border border-solid border-border p-4 shadow-xs sm:p-8">
      <header className="flex flex-wrap items-start justify-between gap-x-8 gap-y-4">
        <div className="min-w-0 flex-[1_1_16rem]">
          <h2 className="m-0 font-display text-2xl leading-tight font-extrabold tracking-tight">{name}</h2>
          <p className="m-0 mt-1 text-sm">Repasse de {monthName(month)}{current && `, até ${civil(clinicToday())}`}</p>
        </div>
        {tenant && <div className="flex min-w-0 items-center gap-3 text-sm font-semibold">{tenant.logoUrl && <ClinicLogo name={tenant.name} src={tenant.logoUrl} className="max-w-[180px] [--logo-height:40px]" />}<span>{tenant.name}</span></div>}
      </header>
      {lines.length === 0 ? (
        <div className="grid max-w-[60ch] gap-1">
          <h3 className="m-0 text-base font-semibold">Nada para repassar em {monthName(month)}</h3>
          <p className="m-0 text-sm text-foreground-quiet">{name} não fez sessão no mês, e nenhum paciente pagou sessão já feita por {name}.</p>
        </div>
      ) : (
        <>
          <dl className="m-0 flex flex-wrap items-end gap-x-8 gap-y-3 border-0 border-y-2 border-solid border-foreground py-4">
            <div className="max-sm:w-full"><dt className="text-sm">Repasse</dt><dd className="m-0 font-display text-[1.75rem] leading-tight font-extrabold tracking-tight tabular-nums">{currency(summary.commissionCents)}</dd></div>
            <Total label="Recebido no mês" cents={summary.releasedCents} />
            <Total label="Falta o paciente pagar" cents={summary.pendingCents} />
            <Total label={`Valor ${summary.attendances === 1 ? 'da sessão listada' : `das ${summary.attendances} sessões listadas`}`} cents={summary.valueCents} />
          </dl>
          <table className="w-full border-collapse text-left text-sm">
            <caption className="sr-only">{capitalize(monthName(month))}: cada sessão, quanto foi recebido, quanto falta pagar, o percentual e o repasse</caption>
            <thead className="text-xs text-foreground-quiet">
              <tr className="[overflow-wrap:normal]">
                <th scope="col" className="py-2 pr-3 align-bottom font-medium">Data</th><th scope="col" className="w-full py-2 pr-3 align-bottom font-medium">Sessão</th>
                {['Valor da sessão', 'Recebido no mês', 'Falta pagar', 'Percentual'].map((label) => <th key={label} scope="col" className={`${wide} py-2 pl-3 text-right align-bottom font-medium`}>{label}</th>)}
                <th scope="col" className="py-2 pl-3 text-right align-bottom font-medium">Repasse</th>
              </tr>
            </thead>
            {earlier.length > 0 && <Lines title={`Sessões de meses anteriores, com pagamento em ${monthOnly}`} month={month} lines={earlier} />}
            {own.length > 0 && <Lines title={earlier.length > 0 ? `Sessões feitas em ${monthOnly}` : undefined} month={month} lines={own} />}
          </table>
        </>
      )}
      <footer className="keep-together grid gap-1 text-xs text-foreground-quiet">
        <span>{COMMISSION_RULE} {COMMISSION_NOTE}</span>
        {summary.pendingCents > 0 && <span>“Falta pagar” é só das sessões desta lista, {current ? 'até hoje' : `como estava no fim de ${monthOnly}`}.</span>}
        {summary.withoutValue > 0 && <span>{count(summary.withoutValue, 'sessão não tem', 'sessões não têm')} preço gravado e não {summary.withoutValue === 1 ? 'entra' : 'entram'} no repasse.</span>}
        {withoutRate > 0 && <span>{count(withoutRate, 'sessão foi feita', 'sessões foram feitas')} em dias sem percentual definido: o que o paciente paga {withoutRate === 1 ? 'dela' : 'delas'} não gera repasse.</span>}
      </footer>
    </article>
  );
}

const Total = ({ label, cents }: { label: string; cents: number }) => (
  <div><dt className="text-sm">{label}</dt><dd className="m-0 text-lg font-bold tabular-nums">{currency(cents)}</dd></div>
);

function Lines({ title, month, lines }: { title?: string; month: string; lines: Line[] }) {
  return (
    <tbody>
      {title && (
        <tr className="break-after-avoid border-0 border-t border-solid border-border bg-accent print:bg-transparent">
          <th scope="rowgroup" colSpan={3} className="px-2 py-2 text-[13px] font-semibold print:px-0">{title}</th>
          <td colSpan={4} className={wide} />
        </tr>
      )}
      {lines.map((line) => {
        const percent = line.basisPoints === null ? 'sem percentual' : formatPercent(line.basisPoints);
        const money = (cents: number | null) => cents === null ? <><span aria-hidden="true">–</span><span className="sr-only">Sem valor</span></> : currency(cents);
        // Os três números só não fecham o valor da sessão quando parte dela foi paga em outro mês.
        const paidBefore = line.date.slice(0, 7) < month && line.valueCents !== null && line.valueCents - line.pendingCents! > line.releasedCents!;
        return (
          <tr key={line.attendanceId} className="border-0 border-t border-solid border-border">
            <td className={`${cell} whitespace-nowrap tabular-nums`}><time dateTime={line.date}>{line.date.slice(8)}/{line.date.slice(5, 7)}{line.date.slice(0, 4) !== month.slice(0, 4) && `/${line.date.slice(2, 4)}`}</time></td>
            <td className={cell}>
              <strong className="font-semibold">{line.patientName}</strong><span className="block text-foreground-quiet">{line.procedureName}</span>
              <span className={`mt-1 block text-[13px] tabular-nums ${narrow}`}>{paidText(line)}.</span>
              {paidBefore && <span className="block text-xs text-foreground-quiet">Outra parte já tinha sido paga antes.</span>}
            </td>
            <td className={`${amount} ${wide}`}>{line.valueCents === null ? 'sem preço' : currency(line.valueCents)}</td>
            <td className={`${amount} ${wide}`}>{money(line.releasedCents)}</td>
            <td className={`${amount} ${wide}`}>{money(line.pendingCents)}</td>
            <td className={`${amount} ${wide}`}>{percent}</td>
            <td className={`${amount} font-semibold`}>
              {line.commissionCents === null ? <><span aria-hidden="true">–</span><span className="sr-only">Sem repasse</span></> : currency(line.commissionCents)}
              <span className={`block text-xs font-normal text-foreground-quiet ${narrow}`}>{percent}</span>
            </td>
          </tr>
        );
      })}
    </tbody>
  );
}
