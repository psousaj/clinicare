import { useQuery } from '@tanstack/react-query';
import { QueryError } from '@/components/QueryState';
import { StatusBadge } from '@/components/StatusBadge';
import { Button } from '@/components/ui/button';
import { dateAndTime } from '@/lib/format';
import { useProfessionals } from '@/lib/professionals';
import { openAppointmentsQuery } from '@/lib/queries';
import type { PatientHistory } from '@/lib/schemas';

const OPEN = ['planned', 'rescheduled'];
type Row = { id: string; startsAt: string; professionalUserId?: string | null; professionalName?: string | null; patientConfirmedAt?: string | null; procedures?: string };

/**
 * Agendamentos em aberto, do mais próximo ao mais distante. A agenda diz os procedimentos, mas só alcança os últimos 7
 * dias; quem vê o histórico recebe dele também os mais antigos que ficaram sem registro.
 */
export function PatientAppointments({ patientId, history, onSchedule }: { patientId: string; history?: PatientHistory; onSchedule: () => void }) {
  const appointments = useQuery(openAppointmentsQuery);
  const { nameOf } = useProfessionals();
  const rows = new Map<string, Row>();
  for (const { type, at, details } of history?.events ?? []) {
    if (type === 'appointment' && details?.id && OPEN.includes(details.status ?? '')) rows.set(details.id, { ...(details as Partial<Row>), id: details.id, startsAt: at });
  }
  for (const appointment of appointments.data ?? []) {
    if (appointment.patientId === patientId && OPEN.includes(appointment.status)) rows.set(appointment.id, { ...appointment, procedures: appointment.items.map((item) => item.procedureName).join(', ') });
  }
  const upcoming = [...rows.values()].sort((a, b) => a.startsAt.localeCompare(b.startsAt));
  return (
    <section className="panel" aria-labelledby="ficha-agendamentos">
      <div className="panel-header"><h2 id="ficha-agendamentos">Agendamentos em aberto</h2></div>
      <QueryError query={appointments} />
      {appointments.isPending && upcoming.length === 0 && <p className="m-0 text-sm text-foreground-quiet" role="status">Carregando agendamentos…</p>}
      {appointments.isSuccess && upcoming.length === 0 && (
        <div className="patient-empty"><p>Nenhum agendamento em aberto.</p><Button type="button" size="sm" variant="outline" onClick={onSchedule}>Agendar horário</Button></div>
      )}
      {upcoming.length > 0 && (
        <ul className="patient-rows">
          {upcoming.map((row) => (
            <li key={row.id}>
              <div className="patient-row-main">
                <strong>{dateAndTime(row.startsAt)}</strong>
                <small>{[row.procedures, nameOf(row.professionalUserId, row.professionalName)].filter(Boolean).join(' · ')}{row.patientConfirmedAt ? ' · confirmado pelo paciente' : ''}</small>
              </div>
              {Date.parse(row.startsAt) < Date.now() && <StatusBadge tone="warning">Sem registro</StatusBadge>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
