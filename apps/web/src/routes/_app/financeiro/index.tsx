import { createFileRoute } from '@tanstack/react-router';
import { z } from 'zod';
import { CommissionsPanel } from '@/components/finance/CommissionsPanel';
import { ExpensesPanel, expenseFilters } from '@/components/finance/ExpensesPanel';
import { FinanceReportsGate } from '@/components/finance/FinanceReportsGate';
import { MonthOverview } from '@/components/finance/MonthOverview';
import { PaymentsPanel, paymentFilters } from '@/components/finance/PaymentsPanel';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { clinicMonth, MONTH_PATTERN } from '@/lib/finance';
import { usePermissions } from '@/lib/permissions';

const financeTabs = { payments: 'Recebimentos', overview: 'Visão do mês', expenses: 'Despesas', commissions: 'Repasse' } as const;
type FinanceTab = keyof typeof financeTabs;

export const Route = createFileRoute('/_app/financeiro/')({
  staticData: { access: 'payments' },
  validateSearch: z.object({
    tab: z.enum(['payments', 'overview', 'expenses', 'commissions']).optional().catch(undefined),
    month: z.string().regex(MONTH_PATTERN).optional().catch(undefined),
    /** Recebimentos: paciente procurado e situação. */
    q: z.string().optional().catch(undefined),
    filter: z.enum(paymentFilters).optional().catch(undefined),
    /** Despesas: `open` são todas em aberto, de qualquer mês. */
    scope: z.enum(['open']).optional().catch(undefined),
    status: z.enum(expenseFilters).optional().catch(undefined),
  }),
  component: Finance,
});

function Finance() {
  const { tab, month = clinicMonth(), q = '', filter = 'all', scope, status = 'all' } = Route.useSearch();
  const navigate = Route.useNavigate();
  const canSeeFinance = usePermissions().can('finance');
  const payments = (
    <PaymentsPanel q={q} filter={filter} onSearch={(next) => {
      const merged = { q, filter, ...next };
      void navigate({ search: { q: merged.q || undefined, filter: merged.filter === 'all' ? undefined : merged.filter }, replace: true });
    }} />
  );
  // Quem só recebe não tem abas: a tela inteira é a de recebimentos.
  if (!canSeeFinance) return payments;

  const active: FinanceTab = tab ?? 'payments';
  const onMonth = (next: string) => { void navigate({ search: { tab: active, month: next, status: active === 'expenses' && status !== 'all' ? status : undefined } }); };
  return (
    <Tabs value={active} onValueChange={(value) => { void navigate({ search: { tab: value === 'payments' ? undefined : value as FinanceTab, month: month === clinicMonth() ? undefined : month } }); }} className="items-stretch">
      <TabsList aria-label="Seções do financeiro">
        {Object.entries(financeTabs).map(([value, label]) => <TabsTrigger key={value} value={value} className="max-sm:flex-1 max-sm:px-1.5 max-sm:text-[13px]">{label}</TabsTrigger>)}
      </TabsList>
      <TabsContent value="payments">{payments}</TabsContent>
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
    </Tabs>
  );
}
