import { useQuery } from '@tanstack/react-query';
import { FollowupCard } from '@/components/FollowupCard';
import { StandaloneCharges } from '@/components/finance/StandaloneCharges';
import { QueryError } from '@/components/QueryState';
import { dateTime } from '@/lib/format';
import { isStandaloneCharge } from '@/lib/payments';
import { usePermissions } from '@/lib/permissions';
import { useProfessionals } from '@/lib/professionals';
import { openAppointmentsQuery } from '@/lib/queries';
import type { Followup } from '@/lib/schemas';

/** Ficha para quem não vê dado clínico: agenda, acompanhamentos contratados e avulsos a receber, sem histórico, anamneses, fotos ou documentos. */
export function ReceptionPatientDetails({ patientId, followups, loaded }: { patientId: string; followups: Followup[]; loaded: boolean }) {
  const appointments = useQuery(openAppointmentsQuery);
  const { nameOf } = useProfessionals();
  const canSeePayments = usePermissions().can('payments');
  const treatments = followups.filter((followup) => !isStandaloneCharge(followup)), charges = canSeePayments ? followups.filter(isStandaloneCharge) : [];
  const upcoming = (appointments.data ?? []).filter((appointment) => appointment.patientId === patientId && ['planned', 'rescheduled'].includes(appointment.status));
  return (
    <>
      <p role="note" className="m-0 rounded-lg border border-border bg-muted p-3 text-sm">Histórico clínico, anamneses, fotos e documentos ficam visíveis só para quem atende.</p>
      <section className="panel">
        <div className="panel-header"><h2>Agendamentos em aberto</h2></div>
        <QueryError query={appointments} />
        {appointments.isPending && <p className="text-sm text-muted-foreground" role="status">Carregando agendamentos…</p>}
        {appointments.isSuccess && upcoming.length === 0 && <p className="text-sm text-muted-foreground">Nenhum agendamento em aberto.</p>}
        {upcoming.map((appointment) => (
          <div className="procedure-row" key={appointment.id}>
            <span className="procedure-info"><strong>{dateTime(appointment.startsAt)}</strong><small>{appointment.items.map((item) => item.procedureName).join(', ')} · {nameOf(appointment.professionalUserId, appointment.professionalName)}{appointment.patientConfirmedAt ? ' · confirmado pelo paciente' : ''}</small></span>
          </div>
        ))}
      </section>
      <section className="panel">
        <div className="panel-header"><h2>Acompanhamentos</h2></div>
        {loaded && treatments.length === 0 && <p className="text-sm text-muted-foreground">Nenhum acompanhamento contratado. Quem atende inicia o acompanhamento.</p>}
        {treatments.map((followup) => <FollowupCard key={followup.id} followup={followup} patientId={patientId} />)}
      </section>
      {charges.length > 0 && (
        <section className="panel">
          <div className="panel-header"><div><div className="section-kicker">COBRANÇA</div><h2>Atendimentos avulsos</h2></div></div>
          <StandaloneCharges charges={charges} />
        </section>
      )}
    </>
  );
}
