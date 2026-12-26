import { useQuery } from '@tanstack/react-query';
import { createFileRoute, Link } from '@tanstack/react-router';
import { ArrowLeft } from 'lucide-react';
import { ARCHIVED_TEXT } from '@/components/patient/ArchivedPatient';
import { usePatient } from '@/components/patient/record';
import { QueryError } from '@/components/QueryState';
import { AttendanceRecordForm } from '@/components/AttendanceRecordForm';
import { proceduresQuery } from '@/lib/queries';

export const Route = createFileRoute('/_app/pacientes/$patientId/avulso/$procedureId')({ staticData: { access: 'clinical' }, component: NewStandaloneAttendance });

function NewStandaloneAttendance() {
  const { patientId, procedureId } = Route.useParams();
  const procedures = useQuery(proceduresQuery);
  const { archived } = usePatient(patientId);
  const procedure = procedures.data?.find((candidate) => candidate.id === procedureId && candidate.active !== false && candidate.standalone !== false);
  return (
    <section className="panel grid gap-4">
      <div className="panel-header">
        <div>
          <Link to="/pacientes/$patientId" params={{ patientId }} className="text-button mb-2"><ArrowLeft size={14} /> Paciente</Link>
          <h2>Registrar atendimento avulso</h2>
        </div>
      </div>
      <QueryError query={procedures} />
      {procedures.isSuccess && !procedure && <p className="section-note" role="alert">Procedimento avulso não encontrado.</p>}
      {archived && <p className="m-0 text-sm text-foreground-quiet" role="status">{ARCHIVED_TEXT}</p>}
      {procedure && !archived && <AttendanceRecordForm patientId={patientId} procedureName={procedure.name} schema={(procedure.sessionSchema ?? { type: 'object', properties: {} }) as Record<string, unknown>} target={{ procedureId: procedure.id, priceCents: procedure.priceCents }} />}
    </section>
  );
}
