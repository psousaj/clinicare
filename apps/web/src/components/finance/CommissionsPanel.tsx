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

export const COMMISSION_RULE = 'Cada pessoa recebe conforme o paciente paga: se ele pagou metade, conta metade do valor das sessões feitas. Pagamento atrasado entra no mês em que chega; pagamento adiantado, no mês da sessão.';
export const COMMISSION_NOTE = 'É um cálculo para a sua gestão: não registra pagamento nem fecha o mês.';
type Group = CommissionSummary['withoutProfessional'];

/** Sessões de um grupo e quanto valem; as que não têm preço gravado são ditas, não somadas como zero. */
function sessionsText({ attendances, withoutValue, valueCents }: Group) {
  const sessions = count(attendances, 'sessão', 'sessões');
  if (withoutValue === attendances) return `${sessions} sem preço gravado`;
  return `${sessions} no valor de ${currency(valueCents)}${withoutValue ? ` (${withoutValue} sem preço)` : ''}`;
}
/** O que entrou e não virou repasse de ninguém: é isso que a clínica perde de vista. */
const unassignedText = ({ releasedCents }: Group) => releasedCents > 0 ? `${currency(releasedCents)} recebidos sem gerar repasse` : 'Nada recebido no mês';

/** Colunas que só cabem com o menu lateral e folga; antes disso, os números vão para baixo do nome. */
const WIDE = 'max-lg:hidden';

export function CommissionsPanel({ month: requested, onMonth }: { month: string; onMonth: (month: string) => void }) {
  const current = clinicMonth(), month = requested > current ? current : requested;
  const summary = useQuery(commissionSummaryQuery(month)), rates = useQuery(commissionRatesQuery);
  const [settingRate, setSettingRate] = useState<string | null>(null);
  const member = rates.data?.find(({ userId }) => userId === settingRate);
  const data = summary.data;
  const pending = data ? data.withoutRate.length + (data.withoutProfessional.attendances ? 1 : 0) : 0;
  const sessions = data ? [...data.totals, ...data.withoutRate, data.withoutProfessional].reduce((sum, group) => sum + group.attendances, 0) : 0;
  const total = (key: 'withoutValue' | 'releasedCents' | 'pendingCents' | 'commissionCents') => data?.totals.reduce((sum, row) => sum + row[key], 0) ?? 0;
  const unexplained = data?.totals.some((row) => row.valueCents - row.pendingCents > row.releasedCents);
  const detail = (userId: string, name: string) => (
    <Link to="/financeiro/repasse/$userId" params={{ userId }} search={{ month }} preload={false} aria-label={`Ver sessões de ${name}`} className="text-sm font-semibold whitespace-nowrap text-primary underline-offset-4">Ver sessões</Link>
  );

  return (
    <div className="grid gap-4">
      <section className="panel grid gap-4" aria-label="Repasse do mês">
        <MonthNavigator month={month} until={current} onChange={onMonth} />
        <p className="m-0 max-w-[75ch] text-sm text-foreground-quiet">{COMMISSION_RULE} {COMMISSION_NOTE}</p>
        <QueryError query={summary} />
        {summary.isPending && <p role="status" className="m-0 text-sm text-foreground-quiet">Calculando o repasse de {monthName(month)}…</p>}
        {data && sessions === 0 && (
          <div className="grid max-w-[60ch] gap-1 py-2">
            <h3 className="m-0 text-base font-semibold">Nada para repassar em {monthName(month)}</h3>
            <p className="m-0 text-sm text-foreground-quiet">Nenhuma sessão foi feita no mês e nenhum pagamento de sessão já feita entrou. O que o paciente pagou adiantado conta quando a sessão acontecer.</p>
          </div>
        )}
        {data && data.totals.length > 0 && (
          <table className="w-full border-collapse text-left text-sm">
            <caption className="sr-only">Repasse por pessoa em {monthName(month)}</caption>
            <thead className="text-xs text-foreground-quiet">
              <tr>
                <th scope="col" className="pb-2 font-medium">Profissional</th>
                <th scope="col" className={`${WIDE} pb-2 pl-4 text-right font-medium`}>Recebido no mês</th>
                <th scope="col" className={`${WIDE} pb-2 pl-4 text-right font-medium`}>Falta o paciente pagar</th>
                <th scope="col" className="pb-2 pl-4 text-right font-medium">Repasse</th>
                <th scope="col" className={WIDE}><span className="sr-only">Detalhe</span></th>
              </tr>
            </thead>
            <tbody>
              {data.totals.map((row) => (
                <tr key={row.userId} className="border-0 border-t border-solid border-border">
                  <th scope="row" className="py-3 text-[15px] font-semibold wrap-anywhere">
                    {row.name}
                    <span className="mt-0.5 block text-xs font-normal text-foreground-quiet">{sessionsText(row)}</span>
                    <span className="mt-1.5 block text-[13px] font-normal lg:hidden">Recebido no mês: <strong className="font-semibold tabular-nums">{currency(row.releasedCents)}</strong></span>
                    <span className="block text-[13px] font-normal lg:hidden">Falta o paciente pagar: <strong className="font-semibold tabular-nums">{currency(row.pendingCents)}</strong></span>
                    <span className="mt-1.5 block lg:hidden">{detail(row.userId, row.name)}</span>
                  </th>
                  <td className={`${WIDE} pl-4 text-right text-[15px] tabular-nums`}>{currency(row.releasedCents)}</td>
                  <td className={`${WIDE} pl-4 text-right text-[15px] tabular-nums`}>{currency(row.pendingCents)}</td>
                  <td className="py-3 pl-4 text-right align-top text-[17px] font-bold whitespace-nowrap tabular-nums lg:align-middle">{currency(row.commissionCents)}</td>
                  <td className={`${WIDE} py-3 pl-5 text-right`}>{detail(row.userId, row.name)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-0 border-t-2 border-solid border-foreground">
                <th scope="row" className="py-3 text-[15px] font-semibold">Total{month === current && ' até agora'}</th>
                <td className={`${WIDE} pl-4 text-right text-[15px] font-semibold tabular-nums`}>{currency(total('releasedCents'))}</td>
                <td className={`${WIDE} pl-4 text-right text-[15px] font-semibold tabular-nums`}>{currency(total('pendingCents'))}</td>
                <td className="py-3 pl-4 text-right font-display text-xl font-extrabold whitespace-nowrap tabular-nums">{currency(total('commissionCents'))}</td>
                <td className={WIDE} />
              </tr>
            </tfoot>
          </table>
        )}
        {total('pendingCents') > 0 && (
          <p className="m-0 max-w-[75ch] text-sm">
            <strong className="font-semibold">Por que o repasse não veio cheio:</strong> {month === current ? 'os pacientes ainda não pagaram' : `até o fim de ${monthName(month)}, os pacientes não tinham pago`} {currency(total('pendingCents'))} destas sessões. {month === current ? 'Quando pagarem, a parte de cada pessoa entra no mês do pagamento.' : 'O que foi pago depois entrou no mês do pagamento.'}
          </p>
        )}
        {unexplained && <p className="m-0 max-w-[75ch] text-sm text-foreground-quiet">O recebido e o que falta não somam o valor das sessões porque a diferença já tinha sido paga em meses anteriores ou é de sessão sem cobrança.</p>}
        {total('withoutValue') > 0 && <p className="m-0 text-xs text-foreground-quiet">Sessão sem preço é atendimento avulso antigo, de antes da cobrança automática, ou além das sessões contratadas: não há preço para calcular o repasse.</p>}
        {data && pending > 0 && (
          <section aria-labelledby="commission-pending" className="grid gap-1 rounded-lg bg-warning-soft p-3 text-warning-ink sm:px-4">
            <h3 id="commission-pending" className="m-0 flex items-center gap-2 text-sm font-semibold"><TriangleAlert className="size-4 shrink-0" aria-hidden="true" /> {data.totals.length ? 'Fora do total acima' : 'Sem repasse calculado'}</h3>
            <ul className="m-0 grid list-none p-0">
              {data.withoutRate.map((row) => (
                <Outside key={row.userId} title={row.name} amount={unassignedText(row)} text={`${sessionsText(row)}, em dias sem percentual.`}>
                  <Button type="button" size="sm" variant="outline" className="text-foreground" aria-label={`Definir percentual de ${row.name}`} disabled={!rates.data?.some(({ userId }) => userId === row.userId)} onClick={() => setSettingRate(row.userId)}>Definir percentual</Button>
                  {detail(row.userId, row.name)}
                </Outside>
              ))}
              {data.withoutProfessional.attendances > 0 && (
                <Outside title="Sem profissional" amount={unassignedText(data.withoutProfessional)} text={`${sessionsText(data.withoutProfessional)}, sem o registro de quem atendeu.`} />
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

const Outside = ({ title, amount, text, children }: { title: string; amount: string; text: string; children?: ReactNode }) => (
  <li className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-0 border-t border-solid border-warning-border py-2.5 first:border-t-0">
    <span className="min-w-0 flex-[1_1_16rem] text-sm wrap-anywhere">{title}<strong className="block text-[15px] font-semibold tabular-nums">{amount}</strong>{text}</span>
    {children && <span className="flex flex-wrap items-center gap-3">{children}</span>}
  </li>
);
