import { createFileRoute } from '@tanstack/react-router';
import { useEffect, useRef } from 'react';
import { z } from 'zod';
import { CommissionsPanel } from '@/components/finance/CommissionsPanel';
import { ExpensesPanel, expenseFilters } from '@/components/finance/ExpensesPanel';
import { FinanceReportsGate } from '@/components/finance/FinanceReportsGate';
import { MonthOverview } from '@/components/finance/MonthOverview';
import { PaymentsPanel, paymentFilters } from '@/components/finance/PaymentsPanel';
import { ReceivablesPanel } from '@/components/finance/ReceivablesPanel';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { clinicMonth, MONTH_PATTERN } from '@/lib/finance';
import { usePermissions } from '@/lib/permissions';
import { receivableViews } from '@/lib/receivables';

const financeTabs = { payments: 'Recebimentos', receivables: 'A receber', overview: 'Visão do mês', expenses: 'Despesas', commissions: 'Repasse' } as const;
type FinanceTab = keyof typeof financeTabs;
/** As abas de quem só recebe. As outras são de quem tem `finance`. */
const openTabs: readonly FinanceTab[] = ['payments', 'receivables'];

export const Route = createFileRoute('/_app/financeiro/')({
  staticData: { access: 'payments' },
  validateSearch: z.object({
    tab: z.enum(['payments', 'receivables', 'overview', 'expenses', 'commissions']).optional().catch(undefined),
    month: z.string().regex(MONTH_PATTERN).optional().catch(undefined),
    /** Recebimentos: paciente procurado e situação. */
    q: z.string().optional().catch(undefined),
    filter: z.enum(paymentFilters).optional().catch(undefined),
    /** A receber: situação do vencimento. */
    due: z.enum(receivableViews).optional().catch(undefined),
    /** Despesas: `open` são todas em aberto, de qualquer mês. */
    scope: z.enum(['open']).optional().catch(undefined),
    status: z.enum(expenseFilters).optional().catch(undefined),
  }),
  component: Finance,
});

function Finance() {
  const { tab, month = clinicMonth(), q = '', filter = 'all', due = 'overdue', scope, status = 'all' } = Route.useSearch();
  const navigate = Route.useNavigate();
  const canSeeFinance = usePermissions().can('finance');
  const payments = (
    <PaymentsPanel q={q} filter={filter} onSearch={(next) => {
      const merged = { q, filter, ...next };
      void navigate({ search: { q: merged.q || undefined, filter: merged.filter === 'all' ? undefined : merged.filter }, replace: true });
    }} />
  );
  const tabs = (Object.keys(financeTabs) as FinanceTab[]).filter((value) => canSeeFinance || openTabs.includes(value));
  const active: FinanceTab = tab && tabs.includes(tab) ? tab : 'payments';
  // No celular as cinco abas não cabem: quem chega por um link vê a aba aberta, e não só o começo da fila.
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => { list.current?.querySelector('[data-state=active]')?.scrollIntoView?.({ block: 'nearest', inline: 'center' }); }, [active]);
  const onMonth = (next: string) => { void navigate({ search: { tab: active, month: next, status: active === 'expenses' && status !== 'all' ? status : undefined } }); };
  return (
    <Tabs value={active} onValueChange={(value) => { void navigate({ search: { tab: value === 'payments' ? undefined : value as FinanceTab, month: month === clinicMonth() ? undefined : month } }); }} className="items-stretch">
      <TabsList ref={list} aria-label="Seções do financeiro">
        {tabs.map((value) => <TabsTrigger key={value} value={value} className="max-sm:flex-1 max-sm:px-2 max-sm:text-[13px]">{financeTabs[value]}</TabsTrigger>)}
      </TabsList>
      <TabsContent value="payments">{payments}</TabsContent>
      <TabsContent value="receivables"><ReceivablesPanel view={due} onView={(next) => { void navigate({ search: { tab: 'receivables', due: next === 'overdue' ? undefined : next }, replace: true }); }} /></TabsContent>
      {canSeeFinance && (
        <>
          <TabsContent value="overview"><FinanceReportsGate><MonthOverview month={month} onMonth={onMonth} /></FinanceReportsGate></TabsContent>
          <TabsContent value="expenses">
            <FinanceReportsGate>
              <ExpensesPanel
                month={month} openOnly={scope === 'open'} filter={status} onMonth={onMonth}
                onOpenOnly={(openOnly) => { void navigate({ search: { tab: 'expenses', month, scope: openOnly ? 'open' : undefined } }); }}
                onFilter={(next) => { void navigate({ search: { tab: 'expenses', month, status: next === 'all' ? undefined : next }, replace: true }); }}
              />
            </FinanceReportsGate>
          </TabsContent>
          <TabsContent value="commissions"><FinanceReportsGate><CommissionsPanel month={month} onMonth={onMonth} /></FinanceReportsGate></TabsContent>
        </>
      )}
    </Tabs>
  );
}
