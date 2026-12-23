import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { TriangleAlert } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { CommissionRates, RateDialog } from '@/components/finance/CommissionRates';
import { MonthNavigator } from '@/components/finance/MonthNavigator';
import { QueryError } from '@/components/QueryState';
import { Button } from '@/components/ui/button';
import { clinicMonth, count, monthName } from '@/lib/finance';
import { currency } from '@/lib/format';
import { commissionRatesQuery, commissionSummaryQuery } from '@/lib/queries';
import type { CommissionSummary } from '@/lib/schemas';

export const COMMISSION_RULE = 'Conta cada sessão realizada no mês, mesmo que o paciente ainda não tenha pago. É um cálculo para a sua gestão: não registra pagamento nem fecha o mês.';
type Group = CommissionSummary['withoutProfessional'];

/** Sessões de um grupo e quanto valem; as que não têm preço gravado são ditas, não somadas como zero. */
function sessionsText({ attendances, withoutValue, valueCents }: Group) {
  const value = withoutValue === attendances ? 'sem valor gravado' : `${currency(valueCents)} em sessões`;
  return `${count(attendances, 'sessão', 'sessões')}, ${value}${withoutValue && withoutValue < attendances ? ` (${withoutValue} sem valor)` : ''}`;
}

export function CommissionsPanel({ month: requested, onMonth }: { month: string; onMonth: (month: string) => void }) {
  const current = clinicMonth(), month = requested > current ? current : requested;
  const summary = useQuery(commissionSummaryQuery(month)), rates = useQuery(commissionRatesQuery);
  const [settingRate, setSettingRate] = useState<string | null>(null);
  const member = rates.data?.find(({ userId }) => userId === settingRate);
  const data = summary.data;
  const pending = data ? data.withoutRate.length + (data.withoutProfessional.attendances ? 1 : 0) : 0;
  const sessions = data ? [...data.totals, ...data.withoutRate, data.withoutProfessional].reduce((sum, group) => sum + group.attendances, 0) : 0;
  const withoutValue = data ? data.totals.reduce((sum, group) => sum + group.withoutValue, 0) : 0;
  const detail = (userId: string, name: string) => (
    <Link to="/financeiro/repasse/$userId" params={{ userId }} search={{ month }} preload={false} aria-label={`Ver sessões de ${name}`} className="text-sm font-semibold whitespace-nowrap text-primary underline-offset-4">Ver sessões</Link>
  );

  return (
    <div className="grid gap-4">
      <section className="panel grid gap-4" aria-label="Repasse do mês">
        <MonthNavigator month={month} until={current} onChange={onMonth} />
        <p className="m-0 max-w-[75ch] text-sm text-[#5b6862]">{COMMISSION_RULE}</p>
        <QueryError query={summary} />
        {summary.isPending && <p role="status" className="m-0 text-sm text-[#5b6862]">Calculando o repasse de {monthName(month)}…</p>}
        {data && sessions === 0 && (
          <div className="grid max-w-[60ch] gap-1 py-2">
            <h3 className="m-0 text-base font-semibold">Nenhuma sessão realizada em {monthName(month)}</h3>
            <p className="m-0 text-sm text-[#5b6862]">O repasse aparece assim que alguém registrar um atendimento com o nome de quem atendeu.</p>
          </div>
        )}
        {data && data.totals.length > 0 && (
          <table className="w-full border-collapse text-left text-sm">
            <caption className="sr-only">Repasse por pessoa em {monthName(month)}</caption>
            <thead className="text-xs text-[#5b6862]">
              <tr>
                <th scope="col" className="pb-2 font-medium">Profissional</th>
                <th scope="col" className="pb-2 text-right font-medium max-sm:hidden">Sessões</th>
                <th scope="col" className="pb-2 text-right font-medium max-sm:hidden">Valor das sessões</th>
                <th scope="col" className="pb-2 text-right font-medium">Repasse</th>
                <th scope="col" className="max-sm:hidden"><span className="sr-only">Detalhe</span></th>
              </tr>
            </thead>
            <tbody>
              {data.totals.map((row) => (
                <tr key={row.userId} className="border-0 border-t border-solid border-border">
                  <th scope="row" className="py-3 pr-3 text-[15px] font-semibold wrap-anywhere">
                    {row.name}
                    <span className="mt-0.5 block text-xs font-normal text-[#5b6862] sm:hidden">{sessionsText(row)}</span>
                    <span className="mt-1 block sm:hidden">{detail(row.userId, row.name)}</span>
                  </th>
                  <td className="text-right tabular-nums max-sm:hidden">{row.attendances}{row.withoutValue > 0 && <span className="block text-xs text-[#5b6862]">{row.withoutValue} sem valor</span>}</td>
                  <td className="text-right tabular-nums max-sm:hidden">{currency(row.valueCents)}</td>
                  <td className="py-3 text-right align-top text-[17px] font-bold whitespace-nowrap tabular-nums sm:align-middle">{currency(row.commissionCents)}</td>
                  <td className="py-3 pl-5 text-right max-sm:hidden">{detail(row.userId, row.name)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-0 border-t-2 border-solid border-foreground">
                <th scope="row" className="py-3 text-[15px] font-semibold">Total{month === current && ' até agora'}</th>
                <td className="text-right tabular-nums max-sm:hidden">{data.totals.reduce((sum, row) => sum + row.attendances, 0)}</td>
                <td className="text-right tabular-nums max-sm:hidden">{currency(data.totals.reduce((sum, row) => sum + row.valueCents, 0))}</td>
                <td className="py-3 text-right font-display text-xl font-extrabold whitespace-nowrap tabular-nums">{currency(data.totals.reduce((sum, row) => sum + row.commissionCents, 0))}</td>
                <td className="max-sm:hidden" />
              </tr>
            </tfoot>
          </table>
        )}
        {withoutValue > 0 && <p className="m-0 text-xs text-[#5b6862]">Sessão sem valor é atendimento avulso, sem acompanhamento, ou além das sessões contratadas: não há preço para calcular o repasse.</p>}
        {data && pending > 0 && (
          <section aria-labelledby="commission-pending" className="grid gap-1 rounded-lg bg-[#fbf1d9] p-3 text-[#5f430b] sm:px-4">
            <h3 id="commission-pending" className="m-0 flex items-center gap-2 text-sm font-semibold"><TriangleAlert className="size-4 shrink-0" aria-hidden="true" /> Fora do total acima</h3>
            <ul className="m-0 grid list-none p-0">
              {data.withoutRate.map((row) => (
                <Outside key={row.userId} title={row.name} text={`${sessionsText(row)}. Sem percentual nesses dias.`}>
                  <Button type="button" size="sm" variant="outline" className="text-foreground" aria-label={`Definir percentual de ${row.name}`} disabled={!rates.data?.some(({ userId }) => userId === row.userId)} onClick={() => setSettingRate(row.userId)}>Definir percentual</Button>
                  {detail(row.userId, row.name)}
                </Outside>
              ))}
              {data.withoutProfessional.attendances > 0 && (
                <Outside title="Sem profissional" text={`${sessionsText(data.withoutProfessional)}. Registradas sem dizer quem atendeu, não entram no repasse de ninguém.`} />
              )}
            </ul>
          </section>
        )}
      </section>
      <CommissionRates query={rates} onSet={setSettingRate} />
      {member && <RateDialog key={member.userId} member={member} onClose={() => setSettingRate(null)} />}
    </div>
  );
}

const Outside = ({ title, text, children }: { title: string; text: string; children?: ReactNode }) => (
  <li className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-0 border-t border-solid border-[#ecdcb0] py-2.5 first:border-t-0">
    <span className="min-w-0 flex-[1_1_16rem] text-sm wrap-anywhere"><strong className="font-semibold">{title}</strong><br />{text}</span>
    {children && <span className="flex flex-wrap items-center gap-3">{children}</span>}
  </li>
);
