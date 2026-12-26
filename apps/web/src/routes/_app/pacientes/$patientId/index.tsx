import '@/components/patient/patient.css';
import { useQuery } from '@tanstack/react-query';
import { createFileRoute } from '@tanstack/react-router';
import { useState } from 'react';
import { z } from 'zod';
import { ArchivedBanner } from '@/components/patient/ArchivedPatient';
import { PatientDialogs } from '@/components/patient/PatientDialogs';
import { PatientHeader } from '@/components/patient/PatientHeader';
import { isArchived, usePatientRecord, type PatientDialog } from '@/components/patient/record';
import { usePatientTabs } from '@/components/patient/tabs';
import { QueryError } from '@/components/QueryState';
import { Tabs, TabsContent } from '@/components/ui/tabs';
import { followupsQuery } from '@/lib/queries';

export const Route = createFileRoute('/_app/pacientes/$patientId/')({
  staticData: { access: 'patients.read', ownHeader: true },
  validateSearch: z.object({ aba: z.string().optional().catch(undefined) }),
  component: PatientDetail,
});

/** A ficha só compõe: o topo, a aba da URL e os diálogos. O conteúdo de cada aba mora em `components/patient/`. */
function PatientDetail() {
  const { patientId } = Route.useParams();
  const { aba } = Route.useSearch();
  const navigate = Route.useNavigate();
  const { tabs, active } = usePatientTabs(aba);
  const { query, patient } = usePatientRecord(patientId), archived = isArchived(patient);
  const [dialog, setDialog] = useState<PatientDialog | null>(null);
  // Enquanto algum contrato estiver sendo gerado, relê a lista até concluir. Só aqui: cada observador com intervalo cria um timer.
  useQuery({ ...followupsQuery, refetchInterval: ({ state }) => state.data?.some((followup) => followup.contracts.some((contract) => contract.status === 'generating')) ? 4000 : false });
  const Content = active.component;
  return (
    <Tabs className="patient-page" value={active.id} onValueChange={(value) => { void navigate({ search: { aba: value === tabs[0]?.id ? undefined : value } }); }}>
      <PatientHeader patientId={patientId} patient={patient} tabs={tabs} active={active.id} openDialog={setDialog} />
      {patient && archived && <ArchivedBanner patient={patient} />}
      <TabsContent key={active.id} value={active.id} className="patient-tab">
        <QueryError query={query} />
        {query.isPending && <p role="status" className="m-0 text-sm text-foreground-quiet">Carregando a ficha…</p>}
        {patient && <Content key={patientId} patientId={patientId} patient={patient} readOnly={archived} openDialog={setDialog} />}
      </TabsContent>
      {patient && <PatientDialogs key={patientId} patientId={patientId} patient={patient} dialog={dialog} onDialog={setDialog} />}
    </Tabs>
  );
}
