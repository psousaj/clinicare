import type { ReactNode } from 'react';
import { StandardPlanNotice } from '@/components/StandardPlanNotice';
import { useEntitlements, useFeatureTitle } from '@/lib/entitlements';

/** Visão do mês, relatório gerencial, despesas e repasse exigem `finance.reports`: sem o recurso, o aviso do plano no lugar, sem consultar a API. */
export function FinanceReportsGate({ children }: { children: ReactNode }) {
  const allowed = useEntitlements().has('finance.reports');
  const title = useFeatureTitle('finance.reports', 'Recurso Pró');
  if (allowed) return children;
  return (
    <section className="panel grid gap-3" aria-label="Financeiro completo">
      <h2 className="m-0 font-display text-[17px] font-bold tracking-tight">{title}</h2>
      <StandardPlanNotice feature="finance.reports" upsell="Visão do mês, relatório gerencial, despesas e repasse por profissional estão disponíveis no Pró. Cobrar, registrar pagamentos e emitir recibos continua funcionando na aba Recebimentos." />
    </section>
  );
}
