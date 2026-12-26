import { Link } from '@tanstack/react-router';
import { ContractSummary } from '@/components/ContractSummary';
import { PendingRequirements } from '@/components/PendingRequirements';
import { QueryError } from '@/components/QueryState';
import { StatusBadge } from '@/components/StatusBadge';
import { dateAndTime } from '@/lib/format';
import { isStandaloneCharge } from '@/lib/payments';
import { usePermissions } from '@/lib/permissions';
import { PatientAppointments } from './PatientAppointments';
import { attendancesOf, isCancelled, isStandalone, procedureOf, usePatientFollowups, usePatientRecord, type PatientTabProps } from './record';

const LATEST = 3;

/** O que pede atenção e o que vem a seguir. Quem não vê dado clínico fica com a agenda. */
export function SummaryTab({ patientId, readOnly, openDialog }: PatientTabProps) {
  const canSeeClinical = usePermissions().can('clinical');
  const { history } = usePatientRecord(patientId);
  const { query, followups } = usePatientFollowups(patientId, readOnly);
  // Arquivar exige que nada esteja em aberto: não há agendamento a mostrar.
  const appointments = !readOnly && <PatientAppointments patientId={patientId} history={history} onSchedule={() => openDialog('appointment')} />;
  if (!canSeeClinical) {
    return (
      <>
        {appointments}
        <p role="note" className="m-0 text-sm text-foreground-quiet">Histórico clínico, anamneses, fotos e documentos ficam visíveis só para quem atende.</p>
      </>
    );
  }
  const attendances = attendancesOf(history);
  return (
    <>
      <QueryError query={query} />
      {!readOnly && <PendingRequirements followups={followups} patientId={patientId} />}
      <div className={readOnly ? undefined : 'patient-columns'}>
        {appointments}
        <section className="panel" aria-labelledby="ficha-ultimos">
          <div className="panel-header">
            <h2 id="ficha-ultimos">Últimos atendimentos</h2>
            {attendances.length > 0 && <Link className="text-button" to="/pacientes/$patientId" params={{ patientId }} search={{ aba: 'atendimentos' }}>Ver todos</Link>}
          </div>
          {attendances.length === 0 && <p className="m-0 text-sm text-foreground-quiet">Nenhum atendimento registrado.{!readOnly && ' Use “Registrar atendimento”, no topo da ficha.'}</p>}
          {attendances.length > 0 && (
            <ul className="patient-rows">
              {attendances.slice(0, LATEST).map((entry) => (
                <li key={entry.details!.id}>
                  <div className="patient-row-main">
                    <Link className="patient-link" to="/pacientes/$patientId/atendimentos/$attendanceId" params={{ patientId, attendanceId: entry.details!.id! }}>{procedureOf(entry)}</Link>
                    <small>{dateAndTime(entry.at)}{isStandalone(entry) ? ' · avulso' : ''}</small>
                  </div>
                  {isCancelled(entry) && <StatusBadge tone="danger">Cancelado</StatusBadge>}
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
      <ContractSummary followups={followups.filter((followup) => !isStandaloneCharge(followup))} patientId={patientId} />
    </>
  );
}
