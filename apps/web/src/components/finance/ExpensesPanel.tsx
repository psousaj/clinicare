import { useQuery } from '@tanstack/react-query';
import { Pencil, Plus, Trash2, TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import { DeleteExpenseDialog, ExpenseFormDialog, PayExpenseDialog } from '@/components/finance/ExpenseDialogs';
import { MonthNavigator } from '@/components/finance/MonthNavigator';
import { FilterPills } from '@/components/finance/PaymentsPanel';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { QueryError } from '@/components/QueryState';
import { StatusBadge } from '@/components/StatusBadge';
import { Button } from '@/components/ui/button';
import { civil, clinicToday, count, daysBetween, expenseCategories, monthAbbreviation, monthName } from '@/lib/finance';
import { currency } from '@/lib/format';
import { expensesQuery, useSetExpensePayment } from '@/lib/queries';
import type { Expense } from '@/lib/schemas';
import { cn } from '@/lib/utils';

export const expenseFilters = ['all', 'open', 'paid'] as const;
export type ExpenseFilter = (typeof expenseFilters)[number];
const filters = [['all', 'Todas'], ['open', 'Em aberto'], ['paid', 'Pagas']] as const;

const total = (expenses: readonly Expense[]) => expenses.reduce((sum, expense) => sum + expense.amountCents, 0);
type Action = { kind: 'edit' | 'pay' | 'unpay' | 'delete'; expense: Expense };

type ExpensesPanelProps = {
  month: string; openOnly: boolean; filter: ExpenseFilter;
  onMonth: (month: string) => void; onOpenOnly: (openOnly: boolean) => void; onFilter: (filter: ExpenseFilter) => void;
};

export function ExpensesPanel({ month, openOnly, filter, onMonth, onOpenOnly, onFilter }: ExpensesPanelProps) {
  const inMonth = useQuery({ ...expensesQuery(month), enabled: !openOnly });
  // Também na visão do mês: uma conta vencida de outro mês não pode sumir da vista.
  const open = useQuery(expensesQuery('open'));
  const [creating, setCreating] = useState(false);
  const [action, setAction] = useState<Action | null>(null);
  const setPayment = useSetExpensePayment();
  const query = openOnly ? open : inMonth;
  const all = query.data ?? [];
  const shown = openOnly || filter === 'all' ? all : all.filter((expense) => (filter === 'paid') === !!expense.paidOn);
  const overdueElsewhere = openOnly ? [] : (open.data ?? []).filter((expense) => expense.overdue && expense.dueOn.slice(0, 7) !== month);
  const close = () => setAction(null);

  return (
    <section className="panel grid gap-4" aria-label="Despesas">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <FilterPills label="Quais despesas ver" options={[['month', 'Por mês'], ['open', 'Todas em aberto']]} value={openOnly ? 'open' : 'month'} onChange={(value) => onOpenOnly(value === 'open')} />
        <Button type="button" onClick={() => setCreating(true)}><Plus aria-hidden="true" /> Nova despesa</Button>
      </div>
      {openOnly
        ? <h2 className="m-0 font-display text-[17px] font-bold tracking-tight">Tudo o que está em aberto, de qualquer mês</h2>
        : <MonthNavigator month={month} onChange={onMonth} />}
      <QueryError query={query} />
      {!openOnly && <QueryError query={open} />}
      {overdueElsewhere.length > 0 && (
        <p role="status" className="m-0 flex items-start gap-2 rounded-lg bg-danger-soft p-3 text-sm text-danger-ink">
          <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <span><strong>{count(overdueElsewhere.length, 'conta vencida', 'contas vencidas')}</strong> de outros meses, {currency(total(overdueElsewhere))}.{' '}
          <button type="button" className="text-button text-[13px] text-danger-ink underline" onClick={() => onOpenOnly(true)}>Ver todas em aberto</button></span>
        </p>
      )}
      {query.isPending && <p role="status" className="m-0 text-sm text-foreground-quiet">Carregando despesas…</p>}
      {query.isSuccess && all.length === 0 && (
        <div className="grid max-w-[60ch] gap-1 py-4">
          <h3 className="m-0 text-base font-semibold">{openOnly ? 'Nenhuma conta em aberto' : `Nenhuma despesa vence em ${monthName(month)}`}</h3>
          <p className="m-0 text-sm text-foreground-quiet">{openOnly ? 'Tudo o que foi registrado está pago.' : 'Registre aluguel, materiais, equipe e outros gastos com a data de vencimento. As vencidas ficam em destaque até você marcar o pagamento.'}</p>
        </div>
      )}
      {all.length > 0 && (
        <>
          <Totals expenses={all} openOnly={openOnly} />
          {!openOnly && <FilterPills label="Filtrar despesas do mês" options={filters} value={filter} onChange={onFilter} />}
          {shown.length === 0 && <p role="status" className="m-0 text-sm text-foreground-quiet">{filter === 'paid' ? 'Nenhuma despesa deste mês foi paga.' : 'Todas as despesas deste mês estão pagas.'}</p>}
          <ul aria-label="Lista de despesas" className="m-0 grid list-none p-0">
            {shown.map((expense) => <ExpenseRow key={expense.id} expense={expense} onAction={(kind) => setAction({ kind, expense })} />)}
          </ul>
        </>
      )}
      {!openOnly && all.length > 0 && <p className="m-0 text-xs text-foreground-quiet">Esta lista segue o vencimento. Na Visão do mês, a despesa conta no dia em que foi paga.</p>}

      {creating && <ExpenseFormDialog month={openOnly ? undefined : month} onClose={() => setCreating(false)} />}
      {action?.kind === 'edit' && <ExpenseFormDialog expense={action.expense} onClose={close} />}
      {action?.kind === 'pay' && <PayExpenseDialog expense={action.expense} onClose={close} />}
      {action?.kind === 'delete' && <DeleteExpenseDialog expense={action.expense} onClose={close} />}
      {action?.kind === 'unpay' && (
        <ConfirmDialog title="Desfazer o pagamento?" confirmLabel="Desfazer pagamento" pendingLabel="Desfazendo…" pending={setPayment.isPending} onClose={close} onConfirm={() => setPayment.mutate({ id: action.expense.id, paidOn: null }, { onSuccess: close })}>
          {action.expense.description}, de {currency(action.expense.amountCents)}, volta a ficar em aberto e sai das despesas pagas de {monthName(action.expense.paidOn!.slice(0, 7))}.
        </ConfirmDialog>
      )}
    </section>
  );
}

function Totals({ expenses, openOnly }: { expenses: Expense[]; openOnly: boolean }) {
  const paid = total(expenses.filter((expense) => expense.paidOn)), overdue = expenses.filter((expense) => expense.overdue);
  const rows: Array<[string, number, string?]> = openOnly
    ? [['A pagar', total(expenses)], ...(overdue.length ? [[`${count(overdue.length, 'vencida', 'vencidas')}`, total(overdue), 'text-danger-ink'] as [string, number, string]] : [])]
    : [['Total do mês', total(expenses)], ['Pago', paid], ['Em aberto', total(expenses) - paid]];
  return (
    <dl className="m-0 flex flex-wrap items-baseline gap-x-8 gap-y-2">
      {rows.map(([term, cents, tone], index) => (
        <div key={term} className={cn('grid', tone)}>
          <dt className="text-xs">{term}</dt>
          <dd className={cn('m-0 tabular-nums', index === 0 ? 'text-2xl leading-tight font-bold' : 'text-base font-semibold')}>{currency(cents)}</dd>
        </div>
      ))}
    </dl>
  );
}

function deadline(expense: Expense) {
  if (expense.paidOn) return { tone: 'success', label: `Paga em ${civil(expense.paidOn)}` } as const;
  const days = daysBetween(clinicToday(), expense.dueOn);
  if (expense.overdue) return { tone: 'danger', label: days === -1 ? 'Venceu ontem' : days < 0 ? `Vencida há ${-days} dias` : 'Vencida' } as const;
  if (days <= 0) return { tone: 'warning', label: 'Vence hoje' } as const;
  return days <= 7 ? { tone: 'warning', label: days === 1 ? 'Vence amanhã' : `Vence em ${days} dias` } as const : { tone: 'neutral', label: 'Em aberto' } as const;
}

function ExpenseRow({ expense, onAction }: { expense: Expense; onAction: (kind: Action['kind']) => void }) {
  const { tone, label } = deadline(expense);
  return (
    <li className="grid grid-cols-[2.75rem_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 border-0 border-t border-solid border-border py-3 md:grid-cols-[2.75rem_minmax(0,1fr)_auto_14.5rem]">
      <time dateTime={expense.dueOn} className={cn('grid self-start rounded-lg py-1 text-center leading-tight', expense.overdue ? 'bg-danger-soft text-danger-ink' : 'bg-muted')}>
        <span className="sr-only">Vencimento: {civil(expense.dueOn)}</span>
        <strong aria-hidden="true" className="text-[15px] tabular-nums">{expense.dueOn.slice(8)}</strong>
        <span aria-hidden="true" className="text-[11px]">{monthAbbreviation(expense.dueOn.slice(0, 7))}</span>
      </time>
      <div className="grid min-w-0 justify-items-start gap-1">
        <strong className="text-sm font-semibold wrap-anywhere">{expense.description}</strong>
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-foreground-quiet">{expenseCategories[expense.category]} <StatusBadge tone={tone}>{label}</StatusBadge></span>
      </div>
      <strong className="self-start pt-0.5 text-right text-[15px] whitespace-nowrap tabular-nums md:self-center md:pt-0">{currency(expense.amountCents)}</strong>
      <div className="col-start-2 col-end-4 flex items-center gap-1 md:col-start-auto md:col-end-auto md:justify-end">
        {expense.paidOn
          ? <Button type="button" variant="ghost" size="sm" className="bg-transparent max-md:-ml-3" aria-label={`Desfazer pagamento de ${expense.description}`} onClick={() => onAction('unpay')}>Desfazer pagamento</Button>
          : <Button type="button" variant="outline" size="sm" aria-label={`Marcar como paga: ${expense.description}`} onClick={() => onAction('pay')}>Marcar como paga</Button>}
        <Button type="button" variant="ghost" size="icon-sm" className="ml-auto bg-transparent md:ml-0" aria-label={`Editar ${expense.description}`} title="Editar" onClick={() => onAction('edit')}><Pencil aria-hidden="true" /></Button>
        <Button type="button" variant="ghost" size="icon-sm" className="bg-transparent text-destructive" aria-label={`Excluir ${expense.description}`} title="Excluir" onClick={() => onAction('delete')}><Trash2 aria-hidden="true" /></Button>
      </div>
    </li>
  );
}
