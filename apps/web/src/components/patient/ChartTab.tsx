import { AnsweredAnamneses } from '@/components/PendingRequirements';
import { StandaloneAnamnesisPanel } from '@/components/StandaloneAnamnesisPanel';
import { StandardPlanNotice } from '@/components/StandardPlanNotice';
import { CLINICAL_NOTES_FEATURE, useEntitlements } from '@/lib/entitlements';
import type { PatientHistory } from '@/lib/schemas';
import { ClinicalNotes } from './ClinicalNotes';
import { PatientProblems } from './PatientProblems';
import { attendancesOf, usePatientFollowups, usePatientRecord, type PatientTabProps } from './record';

/** Prontuário: o que vale hoje, a evolução e as anamneses. Sem a feature do plano, o que já existe continua legível. */
export function ChartTab({ patientId, readOnly }: PatientTabProps) {
  const { history } = usePatientRecord(patientId);
  const { followups } = usePatientFollowups(patientId, readOnly);
  const canWrite = useEntitlements().has(CLINICAL_NOTES_FEATURE) && !readOnly;
  return (
    <>
      {!readOnly && <StandardPlanNotice feature={CLINICAL_NOTES_FEATURE} upsell="Registrar evolução, alergias, medicamentos e problemas está disponível no Standard. O que já foi registrado continua aqui para consulta." />}
      <PatientProblems patientId={patientId} canWrite={canWrite} />
      <div className="patient-columns" data-wide="true">
        <ClinicalNotes patientId={patientId} attendances={attendancesOf(history)} canWrite={canWrite} />
        <div className="patient-stack">
          <AnsweredAnamneses followups={followups} patientId={patientId} />
          <StandaloneAnamnesisPanel readOnly={readOnly} patientId={patientId} applied={standaloneAnamnesesOf(history)} />
        </div>
      </div>
    </>
  );
}

function standaloneAnamnesesOf(history: PatientHistory | undefined) {
  return (history?.events ?? [])
    .filter((entry) => entry.type === 'anamnesis' && !(entry.details as Record<string, unknown> | undefined)?.followupId)
    .map((entry) => {
      const details = entry.details as Record<string, unknown>;
      return {
        id: String(details.id),
        procedureId: String(details.procedureId),
        title: String(details.titleSnapshot ?? entry.title),
        submittedAt: typeof details.submittedAt === 'string' ? details.submittedAt : null,
        validUntil: typeof details.validUntil === 'string' ? details.validUntil : null,
      };
    });
}
