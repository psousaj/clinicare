import '@/components/patient/patient.css';
import { useQuery } from '@tanstack/react-query';
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router';
import { Archive, Pencil, Search } from 'lucide-react';
import { useState } from 'react';
import { z } from 'zod';
import { FilterPills } from '@/components/finance/PaymentsPanel';
import { ArchivePatientDialog } from '@/components/patient/ArchivePatient';
import { ReactivateButton } from '@/components/patient/ArchivedPatient';
import { PatientRow, matchesPatient } from '@/components/PatientRow';
import { QueryError } from '@/components/QueryState';
import { Button } from '@/components/ui/button';
import { archivedPatientsQuery } from '@/lib/patient-removal';
import { usePermissions } from '@/lib/permissions';
import { patientsQuery } from '@/lib/queries';
import type { Patient } from '@/lib/schemas';

export const Route = createFileRoute('/_app/pacientes/')({
  staticData: { access: 'patients.read' },
  validateSearch: z.object({ q: z.string().optional(), archived: z.literal(true).optional().catch(undefined) }),
  component: Patients,
});

function Patients() {
  const { q = '', archived: requested } = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const canArchive = usePermissions().can('patients.remove');
  // Pedido por quem não pode ver os arquivados: fica na lista comum, sem consultar.
  const archived = canArchive && !!requested;
  const active = useQuery({ ...patientsQuery, enabled: !archived }), old = useQuery({ ...archivedPatientsQuery, enabled: archived });
  const patients = archived ? old : active;
  const [archiving, setArchiving] = useState<Patient | null>(null);
  const found = (patients.data ?? []).filter((patient) => matchesPatient(patient, q));
  return (
    <section className="panel">
      <div className="panel-header"><h2 tabIndex={-1} data-archive-focus className="outline-none">{archived ? 'Pacientes arquivados' : 'Pacientes'}</h2></div>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <label className="search-box mb-0 min-w-0 flex-[1_1_16rem]">
          <Search size={16} aria-hidden="true" />
          <input value={q} onChange={(event) => navigate({ search: (current) => ({ ...current, q: event.target.value || undefined }), replace: true })} placeholder="Buscar por nome ou telefone" className="min-w-0" />
        </label>
        {canArchive && <FilterPills label="Situação do cadastro" options={[['active', 'Ativos'], ['archived', 'Arquivados']] as const} value={archived ? 'archived' : 'active'} onChange={(value) => { void navigate({ search: (current) => ({ ...current, archived: value === 'archived' ? true : undefined }) }); }} />}
      </div>
      <QueryError query={patients} />
      {patients.isPending && <p role="status" className="m-0 text-sm text-foreground-quiet">Carregando pacientes…</p>}
      {patients.isSuccess && found.length === 0 && <p role="status" className="m-0 text-sm text-foreground-quiet">{q ? `Nada encontrado para “${q}”.` : archived ? 'Nenhum paciente arquivado.' : 'Nenhum paciente cadastrado ainda.'}</p>}
      {found.map((patient) => (
        <div key={patient.id} className="flex items-center gap-2 border-b border-border last:border-b-0 [&>.patient-row]:min-w-0 [&>.patient-row]:flex-1 [&>.patient-row]:border-b-0">
          <PatientRow patient={patient} />
          {archived
            ? <ReactivateButton patient={patient} label={`Reativar ${patient.fullName}`} />
            : (
              <>
                <Button variant="ghost" size="sm" asChild aria-label={`Editar ${patient.fullName}`}><Link to="/pacientes/$patientId" params={{ patientId: patient.id }}><Pencil /></Link></Button>
                {canArchive && <Button variant="ghost" size="sm" className="bg-transparent" onClick={() => setArchiving(patient)} aria-label={`Arquivar ${patient.fullName}`} title="Arquivar"><Archive /></Button>}
              </>
            )}
        </div>
      ))}
      {archiving && <ArchivePatientDialog patient={archiving} onClose={() => setArchiving(null)} />}
    </section>
  );
}
