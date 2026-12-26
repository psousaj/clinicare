import '@/components/patient/patient.css';
import { useQuery } from '@tanstack/react-query';
import { createFileRoute, Link } from '@tanstack/react-router';
import { ArrowLeft } from 'lucide-react';
import { useState } from 'react';
import { AttendanceApplicationMap } from '@/components/application-map/AttendanceApplicationMap';
import { CancelAttendanceDialog } from '@/components/CancelAttendanceDialog';
import { StandaloneCharges } from '@/components/finance/StandaloneCharges';
import { AnamnesisAlerts } from '@/components/patient/AnamnesisAlerts';
import { ARCHIVED_TEXT } from '@/components/patient/ArchivedPatient';
import { AllergyAlert } from '@/components/patient/PatientProblems';
import { usePatient, usePatientFollowups } from '@/components/patient/record';
import { QueryError } from '@/components/QueryState';
import { SchemaForm } from '@/components/SchemaForm';
import { StatusBadge } from '@/components/StatusBadge';
import { AttendancePhotos } from '@/components/AttendancePhotos';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { dateTime } from '@/lib/format';
import { attendanceQuery, useUpdateAttendance } from '@/lib/queries';
import { useEntitlements } from '@/lib/entitlements';
import { usePermissions } from '@/lib/permissions';
import { useProfessionals } from '@/lib/professionals';
import type { Attendance } from '@/lib/schemas';

export const Route = createFileRoute('/_app/pacientes/$patientId/atendimentos/$attendanceId')({ staticData: { access: 'clinical' }, component: AttendanceFollowUp });

function AttendanceFollowUp() {
  const { patientId, attendanceId } = Route.useParams();
  const attendance = useQuery(attendanceQuery(attendanceId));
  const { patient, archived } = usePatient(patientId);
  const { query: followups, followups: charges } = usePatientFollowups(patientId, archived);
  const { has } = useEntitlements();
  const { nameOf } = useProfessionals();
  const canUseStandardDetails = has('patient.custom_fields');
  const canSeePayments = usePermissions().can('payments');
  const [cancelling, setCancelling] = useState(false);
  const standalone = attendance.data?.standalone === true, cancelled = attendance.data?.status === 'cancelled';
  // O acompanhamento da sessão ou, no avulso, a cobrança dele.
  const followup = charges.find(({ id }) => id === attendance.data?.followupId);
  // Avulso nunca é de evento: não espera a lista para liberar a edição.
  const canMutate = standalone || (followups.isSuccess && (followup?.offerType !== 'event' || has('events')));
  const locked = cancelled ? 'Atendimento cancelado. O registro fica só para consulta.'
    : archived ? ARCHIVED_TEXT
    : canMutate ? null : 'Atendimento de evento congelado. Dados históricos preservados em modo somente leitura; a edição exige Pró.';
  return (
    <div className="grid gap-4">
      <section className="panel">
        <div className="panel-header">
          <div className="min-w-0">
            <Link to="/pacientes/$patientId" params={{ patientId }} className="text-button mb-2"><ArrowLeft size={14} /> {patient?.fullName ?? 'Paciente'}</Link>
            <h2 className="flex flex-wrap items-center gap-2">Detalhes do atendimento {standalone && <StatusBadge tone="warning">Avulso</StatusBadge>} {cancelled && <StatusBadge tone="danger">Cancelado</StatusBadge>}</h2>
            {attendance.data && <p className="m-0 text-xs text-muted-foreground">{attendance.data.procedureName} · {dateTime(attendance.data.performedAt)}</p>}
            {attendance.data && <p className="m-0 text-xs text-muted-foreground">{attendance.data.performedByUserId ? `Atendido por ${nameOf(attendance.data.performedByUserId, attendance.data.performedByName)}` : nameOf(null)}</p>}
            {cancelled && attendance.data?.cancellationReason && <p className="m-0 mt-1 text-sm wrap-anywhere">Motivo do cancelamento: {attendance.data.cancellationReason}</p>}
          </div>
          {standalone && !cancelled && !archived && (
            <Button type="button" variant="outline" size="sm" className="border-destructive/30 text-destructive hover:bg-destructive/10 hover:text-destructive" onClick={() => { void followups.refetch(); setCancelling(true); }}>Cancelar atendimento</Button>
          )}
        </div>
        <div className="grid gap-2">
          <AllergyAlert patientId={patientId} />
          <AnamnesisAlerts patientId={patientId} />
        </div>
        <QueryError query={attendance} />
        {attendance.isPending && <p className="section-note">Carregando…</p>}
      </section>
      {standalone && canSeePayments && (
        <section className="panel" aria-labelledby="cobranca-titulo">
          <div className="panel-header"><h2 id="cobranca-titulo">Cobrança</h2></div>
          {!attendance.data?.followupId
            ? <p className="m-0 text-sm text-foreground-quiet">Este avulso foi feito antes de a cobrança ser criada junto com o atendimento, então não tem cobrança.</p>
            : followup ? <StandaloneCharges charges={[followup]} readOnly={archived} />
              : followups.isError ? <QueryError query={followups} />
                : <p role="status" className="m-0 text-sm text-foreground-quiet">{followups.isFetching ? 'Carregando a cobrança…' : 'Cobrança não encontrada.'}</p>}
        </section>
      )}
      {attendance.data && (
        <div className="grid items-start gap-4 lg:grid-cols-2">
          <Record attendance={attendance.data} canUseStandardDetails={canUseStandardDetails} locked={locked} />
          {canUseStandardDetails && canMutate
            ? <AttendancePhotos attendanceId={attendance.data.id} photos={attendance.data.photos} readOnly={cancelled || archived} />
            : <section className="panel" role="status"><h2>Fotos do atendimento</h2><p className="section-note">As fotos existentes foram preservadas. Fotos antes, durante e depois exigem Standard.</p></section>}
        </div>
      )}
      {attendance.data && <AttendanceApplicationMap key={attendanceId} attendanceId={attendanceId} patientId={patientId} archived={archived} />}
      {cancelling && attendance.data && <CancelAttendanceDialog attendance={attendance.data} charge={followup} onClose={() => setCancelling(false)} />}
    </div>
  );
}

/** `locked`: por que o registro não pode mudar; `null` quando pode. */
function Record({ attendance, canUseStandardDetails, locked }: { attendance: Attendance; canUseStandardDetails: boolean; locked: string | null }) {
  const update = useUpdateAttendance(attendance.id);
  const [data, setData] = useState<Record<string, unknown>>(attendance.data ?? {});
  const [notes, setNotes] = useState(attendance.notes ?? '');
  const [duration, setDuration] = useState(attendance.durationMinutes ? String(attendance.durationMinutes) : '');
  return (
    <section className="panel grid gap-4">
      <div className="panel-header"><div><div className="section-kicker">REGISTRO</div><h2>Observações e dados</h2></div></div>
      {locked && <p className="m-0 text-sm text-foreground-quiet" role="status">{locked}</p>}
      {locked && (
        <div className="grid gap-3">
          {attendance.appointmentId && <p className="section-note">Duração: {attendance.durationMinutes ?? '—'} min</p>}
          <div><div className="text-xs font-medium text-muted-foreground">Observações</div><p className="m-0 mt-1 whitespace-pre-wrap text-sm">{attendance.notes?.trim() || 'Nenhuma observação.'}</p></div>
          {attendance.data && Object.keys(attendance.data).length > 0 && <div><div className="text-xs font-medium text-muted-foreground">Dados registrados</div><pre className="m-0 mt-1 whitespace-pre-wrap rounded-lg border border-border bg-muted/30 p-3 text-sm">{JSON.stringify(attendance.data, null, 2)}</pre></div>}
        </div>
      )}
      {!locked && canUseStandardDetails
        ? <SchemaForm
        schema={(attendance.schemaSnapshot ?? { type: 'object', properties: {} }) as Record<string, unknown>}
        value={data}
        onChange={setData}
        onSubmit={(answers) => update.mutate({ data: answers, notes: notes.trim() || null, durationMinutes: duration ? Number(duration) : null })}
        actions={(
          <div className="mt-4 grid gap-4">
            {attendance.appointmentId && <Label className="flex-col items-stretch gap-1.5">
              Duração (minutos)
              <Input type="number" min={1} max={1440} step={1} value={duration} onChange={(event) => setDuration(event.target.value)} placeholder="Ex.: 60" className="max-w-40" />
            </Label>}
            <Label className="flex-col items-stretch gap-1.5">
              Observações do atendimento
              <Textarea value={notes} onChange={(event) => setNotes(event.target.value)} rows={5} placeholder="Evolução, reações, orientações ao paciente…" />
            </Label>
            <div><Button type="submit" disabled={update.isPending}>Salvar atendimento</Button></div>
          </div>
        )}
      />
        : !locked && <p className="section-note" role="status">Os campos personalizados foram preservados. A edição desses campos exige Standard.</p>}
      {!locked && !canUseStandardDetails && (
        <div className="grid gap-4">
          {attendance.appointmentId && <Label className="flex-col items-stretch gap-1.5">Duração (minutos)<Input type="number" min={1} max={1440} step={1} value={duration} onChange={(event) => setDuration(event.target.value)} className="max-w-40" /></Label>}
          <Label className="flex-col items-stretch gap-1.5">Observações do atendimento<Textarea value={notes} onChange={(event) => setNotes(event.target.value)} rows={5} /></Label>
          <div><Button type="button" disabled={update.isPending} onClick={() => update.mutate({ notes: notes.trim() || null, durationMinutes: duration ? Number(duration) : null })}>Salvar atendimento</Button></div>
        </div>
      )}
    </section>
  );
}
