import { useQuery } from '@tanstack/react-query';
import { AppointmentDialog, NewFollowupDialog, StandaloneAttendanceDialog } from '@/components/dialogs';
import { EditPatientDialog } from '@/components/EditPatientDialog';
import { PatientExport } from '@/components/PatientExport';
import { useEntitlements } from '@/lib/entitlements';
import { usePermissions } from '@/lib/permissions';
import { combosQuery, eventsQuery, patientsQuery, plansQuery, proceduresQuery } from '@/lib/queries';
import type { Patient } from '@/lib/schemas';
import { usePatientFollowups, type PatientDialog } from './record';
import { RegisterAttendanceDialog, useOpenSessions } from './RegisterAttendanceDialog';

/** Tudo o que se abre a partir do topo ou de uma aba. */
export function PatientDialogs({ patientId, patient, dialog, onDialog }: { patientId: string; patient: Patient; dialog: PatientDialog | null; onDialog: (dialog: PatientDialog | null) => void }) {
  const { can } = usePermissions();
  const canSeeClinical = can('clinical');
  const canUseEvents = useEntitlements().has('events');
  const patients = useQuery(patientsQuery), procedures = useQuery(proceduresQuery);
  const combos = useQuery({ ...combosQuery, enabled: canSeeClinical }), plans = useQuery({ ...plansQuery, enabled: canSeeClinical }), events = useQuery({ ...eventsQuery, enabled: canSeeClinical && canUseEvents });
  const { query, followups } = usePatientFollowups(patientId);
  const { sessions, waiting } = useOpenSessions(followups);
  // Sem nenhuma sessão contratada para escolher, vai direto ao avulso.
  const onlyStandalone = query.isSuccess && sessions.length === 0 && waiting.length === 0;
  const close = () => onDialog(null);
  return (
    <>
      <AppointmentDialog open={dialog === 'appointment'} patientId={patientId} patients={patients.data ?? []} followups={followups} procedures={procedures.data ?? []} onClose={close} />
      <EditPatientDialog open={dialog === 'edit'} onOpenChange={(open) => onDialog(open ? 'edit' : null)} patient={patient} />
      {canSeeClinical && <>
        <RegisterAttendanceDialog open={dialog === 'register' && !onlyStandalone} patientId={patientId} followups={query} sessions={sessions} waiting={waiting} onStandalone={() => onDialog('standalone')} onClose={close} />
        <StandaloneAttendanceDialog open={dialog === 'standalone' || (dialog === 'register' && onlyStandalone)} patientId={patientId} procedures={procedures.data ?? []} onClose={close} />
        <NewFollowupDialog open={dialog === 'followup'} patientId={patientId} patients={patients.data ?? []} combos={combos.data ?? []} plans={plans.data ?? []} events={events.data ?? []} onClose={close} />
      </>}
      {can('patients.export') && <PatientExport patientId={patientId} patientName={patient.fullName} open={dialog === 'export'} onOpenChange={(open) => onDialog(open ? 'export' : null)} />}
    </>
  );
}
