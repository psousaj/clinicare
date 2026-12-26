import type { UseQueryResult } from '@tanstack/react-query';
import { Trash2 } from 'lucide-react';
import { useState } from 'react';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { FinanceDialog } from '@/components/finance/ExpenseDialogs';
import { FormField, useFieldErrors } from '@/components/FormField';
import { QueryError } from '@/components/QueryState';
import { StatusBadge } from '@/components/StatusBadge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { civil, clinicMonth, clinicToday, dayAfter, formatPercent, longDate, parsePercent, rateOn, type Rate } from '@/lib/finance';
import { useRemoveCommissionRate, useSaveCommissionRate } from '@/lib/queries';
import type { CommissionMember } from '@/lib/schemas';

const byStart = (rates: readonly Rate[]) => [...rates].sort((a, b) => b.startsOn.localeCompare(a.startsOn));
/** O percentual seguinte a uma data: é até a véspera dele que o anterior vale. */
const nextAfter = (rates: readonly Rate[], date: string) => rates.filter((rate) => rate.startsOn > date).sort((a, b) => a.startsOn.localeCompare(b.startsOn))[0];

/** Percentual de cada pessoa, com a data em que cada um começou a valer. */
export function CommissionRates({ query, onSet }: { query: UseQueryResult<CommissionMember[], Error>; onSet: (userId: string) => void }) {
  const [removing, setRemoving] = useState<{ member: CommissionMember; rate: Rate } | null>(null);
  const remove = useRemoveCommissionRate();
  const today = clinicToday();
  const fallback = removing && rateOn(removing.member.rates.filter((rate) => rate.startsOn !== removing.rate.startsOn), removing.rate.startsOn);
  return (
    <section className="panel grid gap-3" aria-label="Percentuais de repasse">
      <h2 className="m-0 font-display text-[17px] font-bold tracking-tight">Percentual de cada pessoa</h2>
      <p className="m-0 max-w-[75ch] text-sm text-foreground-quiet">Vale o percentual do dia da sessão, mesmo que o paciente pague depois. Para mudar daqui em diante, crie um novo: as sessões já feitas continuam com o anterior.</p>
      <QueryError query={query} />
      {query.isPending && <p role="status" className="m-0 text-sm text-foreground-quiet">Carregando percentuais…</p>}
      <ul className="m-0 grid list-none p-0">
        {query.data?.map((member) => {
          const current = rateOn(member.rates, today);
          return (
            <li key={member.userId} className="grid gap-2 border-0 border-t border-solid border-border py-3 first:border-t-0">
              <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                <span className="flex min-w-0 flex-wrap items-center gap-2 text-[15px] font-semibold wrap-anywhere">{member.name}{!member.active && <StatusBadge tone="neutral">Fora da equipe</StatusBadge>}</span>
                <span className="flex items-center gap-4">
                  <span className="text-right text-[17px] font-bold tabular-nums">{current ? formatPercent(current.basisPoints) : <span className="text-sm font-medium text-warning-ink">Sem percentual hoje</span>}</span>
                  {member.role !== 'reception' && <Button type="button" variant="outline" size="sm" aria-label={`${member.rates.length ? 'Mudar' : 'Definir'} percentual de ${member.name}`} onClick={() => onSet(member.userId)}>{member.rates.length ? 'Mudar' : 'Definir'}</Button>}
                </span>
              </div>
              {member.rates.length > 0 && (
                <ul aria-label={`Percentuais de ${member.name}`} className="m-0 grid list-none p-0 text-sm text-foreground-quiet">
                  {byStart(member.rates).map((rate) => {
                    const next = nextAfter(member.rates, rate.startsOn);
                    return (
                      <li key={rate.startsOn} className="flex min-h-8 items-center gap-2">
                        <span className="tabular-nums"><strong className="font-semibold text-foreground">{formatPercent(rate.basisPoints)}</strong> {next ? `de ${civil(rate.startsOn)} a ${civil(dayAfter(next.startsOn, -1))}` : `a partir de ${civil(rate.startsOn)}`}{rate.startsOn > today && ' (ainda não começou)'}</span>
                        <Button type="button" variant="ghost" size="icon-sm" className="bg-transparent text-foreground-quiet" aria-label={`Remover ${formatPercent(rate.basisPoints)} de ${member.name}, início em ${civil(rate.startsOn)}`} title="Remover" onClick={() => setRemoving({ member, rate })}><Trash2 aria-hidden="true" /></Button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
      {removing && (
        <ConfirmDialog title={`Remover o percentual de ${formatPercent(removing.rate.basisPoints)}?`} confirmLabel="Remover percentual" pendingLabel="Removendo…" destructive pending={remove.isPending} onClose={() => setRemoving(null)}
          onConfirm={() => remove.mutate({ userId: removing.member.userId, startsOn: removing.rate.startsOn }, { onSuccess: () => setRemoving(null) })}
        >
          As sessões de {removing.member.name} desde {longDate(removing.rate.startsOn)} {fallback ? `voltam a contar com ${formatPercent(fallback.basisPoints)}` : 'ficam sem percentual e saem do repasse'}
          {removing.rate.startsOn <= today ? '. Isso muda o repasse de dias que já passaram.' : '.'}
        </ConfirmDialog>
      )}
    </section>
  );
}

/** Novo percentual com data de início. O que mexe em dias já calculados só é gravado depois de um aviso explícito. */
export function RateDialog({ member, onClose }: { member: CommissionMember; onClose: () => void }) {
  const save = useSaveCommissionRate();
  const today = clinicToday(), hasRates = member.rates.length > 0;
  const [percent, setPercent] = useState('');
  // O primeiro percentual costuma valer para o mês que já está correndo; os seguintes, daqui em diante.
  const [startsOn, setStartsOn] = useState(hasRates ? today : `${clinicMonth()}-01`);
  const [warned, setWarned] = useState(false);
  const { form, errors, clear, show } = useFieldErrors(['percent', 'startsOn'] as const);
  const basisPoints = parsePercent(percent);
  const replaced = startsOn ? rateOn(member.rates, startsOn) : undefined, next = startsOn ? nextAfter(member.rates, startsOn) : undefined;
  const until = next ? ` até ${longDate(dayAfter(next.startsOn, -1))}` : '';
  const changesPast = startsOn < today && replaced !== undefined && replaced.basisPoints !== basisPoints;
  const touch = (field: 'percent' | 'startsOn') => { clear(field); setWarned(false); };

  function submit() {
    if (show({
      percent: basisPoints === null ? 'Informe de 0 a 100, com até 2 casas, como 37,5.' : undefined,
      startsOn: startsOn ? undefined : 'Informe a data de início.',
    })) return;
    if (changesPast && !warned) return setWarned(true);
    save.mutate({ userId: member.userId, startsOn, basisPoints: basisPoints! }, { onSuccess: onClose });
  }

  return (
    <FinanceDialog title={hasRates ? 'Mudar percentual' : 'Definir percentual'} description={member.name} submitLabel={changesPast && warned ? 'Mudar o passado' : 'Salvar percentual'} pending={save.isPending} form={form} onSubmit={submit} onClose={onClose}>
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField label="Percentual (%)" name="percent" error={errors.percent}>
          {(control) => <Input {...control} value={percent} inputMode="decimal" autoComplete="off" placeholder="Ex.: 40" className="tabular-nums" onChange={(event) => { setPercent(event.target.value); touch('percent'); }} />}
        </FormField>
        <FormField label="Vale a partir de" name="startsOn" error={errors.startsOn}>
          {(control) => <Input {...control} type="date" min="2000-01-01" max="2099-12-31" value={startsOn} onChange={(event) => { setStartsOn(event.target.value); touch('startsOn'); }} />}
        </FormField>
      </div>
      {startsOn && !changesPast && (
        <p className="m-0 text-sm text-foreground-quiet">
          Vale para as sessões feitas desde {longDate(startsOn)}{until}. {next && `Depois disso valem os ${formatPercent(next.basisPoints)} já definidos. `}{replaced ? 'As anteriores continuam como estão.' : 'As que estavam sem percentual nesse período passam a contar.'}
        </p>
      )}
      {changesPast && (
        <p role={warned ? 'alert' : 'note'} className="m-0 rounded-lg border border-solid border-warning-border bg-warning-soft p-3 text-sm text-warning-ink">
          <strong>Isso muda o passado.</strong> As sessões feitas desde {longDate(startsOn)}{until}, que contavam com {formatPercent(replaced.basisPoints)}, serão recalculadas. Meses que você já conferiu ou pagou podem mostrar outro valor.{' '}
          {warned ? 'Confirme para gravar, ou use a data de hoje para não mexer no que passou.' : <button type="button" className="text-button text-[13px] text-warning-ink underline" onClick={() => { setStartsOn(today); touch('startsOn'); }}>Usar a data de hoje</button>}
        </p>
      )}
    </FinanceDialog>
  );
}
