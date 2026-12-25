import { useQuery } from '@tanstack/react-query';
import { AppointmentDialog, NewFollowupDialog, StandaloneAttendanceDialog } from '@/components/dialogs';
import { EditPatientDialog } from '@/components/EditPatientDialog';
import { PatientExport } from '@/components/PatientExport';
import { QuoteDialog } from '@/components/quotes/QuoteDialog';
import { useEntitlements } from '@/lib/entitlements';
import { usePermissions } from '@/lib/permissions';
import { combosQuery, eventsQuery, patientsQuery, plansQuery, proceduresQuery } from '@/lib/queries';
import type { Patient } from '@/lib/schemas';
import { isArchived, usePatientFollowups, type PatientDialog } from './record';
import { RegisterAttendanceDialog, useOpenSessions } from './RegisterAttendanceDialog';

type PatientDialogsProps = { patientId: string; patient: Patient; dialog: PatientDialog | null; onDialog: (dialog: PatientDialog | null) => void };

/** Tudo o que se abre a partir do topo ou de uma aba. De um arquivado, só a exportação. */
export function PatientDialogs(props: PatientDialogsProps) {
  const { patientId, patient, dialog, onDialog } = props;
  const canExport = usePermissions().can('patients.export');
  return (
    <>
      {!isArchived(patient) && <WriteDialogs {...props} />}
      {canExport && <PatientExport patientId={patientId} patientName={patient.fullName} open={dialog === 'export'} onOpenChange={(open) => onDialog(open ? 'export' : null)} />}
    </>
  );
}

function WriteDialogs({ patientId, patient, dialog, onDialog }: PatientDialogsProps) {
  const { can } = usePermissions();
  const canSeeClinical = can('clinical');
  const canUseEvents = useEntitlements().has('events');
  const patients = useQuery(patientsQuery), procedures = useQuery(proceduresQuery);
  const combos = useQuery({ ...combosQuery, enabled: canSeeClinical }), plans = useQuery({ ...plansQuery, enabled: canSeeClinical }), events = useQuery({ ...eventsQuery, enabled: canSeeClinical && canUseEvents });
  const { query, followups } = usePatientFollowups(patientId, false);
  const { sessions, waiting } = useOpenSessions(followups);
  // Sem nenhuma sessão contratada para escolher, vai direto ao avulso.
  const onlyStandalone = query.isSuccess && sessions.length === 0 && waiting.length === 0;
  const close = () => onDialog(null);
  return (
    <>
      <AppointmentDialog open={dialog === 'appointment'} patientId={patientId} patients={patients.data ?? []} followups={followups} procedures={procedures.data ?? []} onClose={close} />
      <EditPatientDialog open={dialog === 'edit'} onOpenChange={(open) => onDialog(open ? 'edit' : null)} patient={patient} />
      {dialog === 'quote' && can('crm') && <QuoteDialog owner={{ patientId }} person={{ name: patient.fullName, phone: patient.phone }} start={{ kind: 'form', from: null, draftId: null }} onClose={close} />}
      {canSeeClinical && <>
        <RegisterAttendanceDialog open={dialog === 'register' && !onlyStandalone} patientId={patientId} followups={query} sessions={sessions} waiting={waiting} onStandalone={() => onDialog('standalone')} onClose={close} />
        <StandaloneAttendanceDialog open={dialog === 'standalone' || (dialog === 'register' && onlyStandalone)} patientId={patientId} procedures={procedures.data ?? []} onClose={close} />
        <NewFollowupDialog open={dialog === 'followup'} patientId={patientId} patients={patients.data ?? []} combos={combos.data ?? []} plans={plans.data ?? []} events={events.data ?? []} onClose={close} />
      </>}
    </>
  );
}
