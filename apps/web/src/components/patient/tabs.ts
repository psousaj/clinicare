import type { ComponentType } from 'react';
import type { AccessRequirement } from '@/lib/permissions';
import { usePermissions } from '@/lib/permissions';
import { AttachmentsTab } from './AttachmentsTab';
import { AttendancesTab } from './AttendancesTab';
import { ChartTab } from './ChartTab';
import { FinanceTab } from './FinanceTab';
import { FollowupsTab } from './FollowupsTab';
import { QuotesTab } from './QuotesTab';
import type { PatientTabProps } from './record';
import { RecordTab } from './RecordTab';
import { SummaryTab } from './SummaryTab';

type PatientTab = { id: string; label: string; access: AccessRequirement; component: ComponentType<PatientTabProps> };

/**
 * As abas da ficha, na ordem da tela. Para acrescentar uma, crie o componente nesta pasta e a linha dela aqui: `id` é o
 * `?aba=` da URL. Quem não tem `access` não vê a aba, e ela nem é montada. A primeira é a de quem chega sem `?aba=`.
 */
export const patientTabs: readonly PatientTab[] = [
  { id: 'resumo', label: 'Resumo', access: 'patients.read', component: SummaryTab },
  { id: 'atendimentos', label: 'Atendimentos', access: 'clinical', component: AttendancesTab },
  { id: 'prontuario', label: 'Prontuário', access: 'clinical', component: ChartTab },
  { id: 'anexos', label: 'Anexos', access: 'clinical', component: AttachmentsTab },
  { id: 'acompanhamentos', label: 'Acompanhamentos', access: 'patients.read', component: FollowupsTab },
  { id: 'orcamentos', label: 'Orçamentos', access: 'crm', component: QuotesTab },
  { id: 'financeiro', label: 'Financeiro', access: 'payments', component: FinanceTab },
  { id: 'cadastro', label: 'Cadastro', access: 'patients.read', component: RecordTab },
];

/** As abas que a pessoa pode abrir e a que a URL pede; desconhecida ou sem permissão, cai na primeira. */
export function usePatientTabs(requested: string | undefined) {
  const { can } = usePermissions();
  const tabs = patientTabs.filter(({ access }) => can(access));
  return { tabs, active: tabs.find(({ id }) => id === requested) ?? patientTabs[0]! };
}
