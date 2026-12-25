import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { ApplicationSummaryButton } from '@/components/application-map/ApplicationSummaryButton';
import { PatientTimeline } from '@/components/PatientTimeline';
import { AnsweredAnamneses } from '@/components/PendingRequirements';
import { StandaloneAnamnesisPanel } from '@/components/StandaloneAnamnesisPanel';
import { StatusBadge } from '@/components/StatusBadge';
import { Button } from '@/components/ui/button';
import { useEntitlements } from '@/lib/entitlements';
import { count } from '@/lib/finance';
import { dateAndTime } from '@/lib/format';
import type { PatientHistory } from '@/lib/schemas';
import { attendancesOf, isCancelled, isStandalone, procedureOf, usePatientFollowups, usePatientRecord, type AttendanceEntry, type PatientTabProps } from './record';

const RECENT = 10, THUMBS = 4;

/** Tudo o que foi feito: uma lista só, com fotos e mapa, a linha do tempo ao lado e as anamneses. */
export function AttendancesTab({ patientId, openDialog }: PatientTabProps) {
  const { history } = usePatientRecord(patientId);
  const { followups } = usePatientFollowups(patientId);
  return (
    <div className="patient-columns" data-wide="true">
      <div className="patient-stack">
        <AttendanceList attendances={attendancesOf(history)} patientId={patientId} onRegister={() => openDialog('register')} />
        <AnsweredAnamneses followups={followups} patientId={patientId} />
        <StandaloneAnamnesisPanel patientId={patientId} applied={standaloneAnamnesesOf(history)} />
      </div>
      <section className="panel" aria-labelledby="ficha-historico">
        <div className="panel-header"><h2 id="ficha-historico">Histórico</h2></div>
        <PatientTimeline events={history?.events ?? []} patientId={patientId} />
      </section>
    </div>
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

function AttendanceList({ attendances, patientId, onRegister }: { attendances: AttendanceEntry[]; patientId: string; onRegister: () => void }) {
  const { has, isPending } = useEntitlements();
  const canUsePhotos = has('patient.session_photos');
  const [all, setAll] = useState(false);
  const hidden = attendances.length - RECENT;
  return (
    <section className="panel" aria-labelledby="ficha-atendimentos">
      <div className="panel-header"><h2 id="ficha-atendimentos">Atendimentos realizados</h2></div>
      {attendances.length === 0 && (
        <div className="patient-empty"><p>Nenhum atendimento registrado. O registro guarda observações, fotos e o mapa de aplicações.</p><Button type="button" size="sm" variant="outline" onClick={onRegister}>Registrar o primeiro</Button></div>
      )}
      {attendances.length > 0 && !isPending && !canUsePhotos && <p className="m-0 mb-2 text-sm text-[#5b6862]" role="status">As fotos existentes foram preservadas; consulta e envio de fotos exigem Standard.</p>}
      {attendances.length > 0 && (
        <ul className="patient-rows">
          {(all ? attendances : attendances.slice(0, RECENT)).map((entry) => <AttendanceRow key={entry.details!.id} entry={entry} patientId={patientId} canUsePhotos={canUsePhotos} />)}
        </ul>
      )}
      {hidden > 0 && <Button type="button" variant="outline" className="mt-4 w-full" aria-expanded={all} onClick={() => setAll(!all)}>{all ? 'Mostrar só os últimos' : `Ver mais ${count(hidden, 'atendimento', 'atendimentos')}`}</Button>}
    </section>
  );
}

function AttendanceRow({ entry, patientId, canUsePhotos }: { entry: AttendanceEntry; patientId: string; canUsePhotos: boolean }) {
  const details = entry.details!, name = procedureOf(entry), when = dateAndTime(entry.at);
  const standalone = isStandalone(entry), cancelled = isCancelled(entry);
  const photos = details.photos ?? [], total = details.photoCount ?? photos.length;
  const thumbs = canUsePhotos ? photos.filter((photo) => photo.url).slice(0, THUMBS) : [];
  const target = { to: '/pacientes/$patientId/atendimentos/$attendanceId', params: { patientId, attendanceId: details.id! } } as const;
  return (
    <li>
      <div className="patient-row-main">
        <span className="flex flex-wrap items-center gap-2">
          <Link className="patient-link" {...target}>{name}</Link>
          <StatusBadge tone={standalone ? 'warning' : 'neutral'}>{standalone ? 'Avulso' : 'Plano'}</StatusBadge>
          {cancelled && <StatusBadge tone="danger">Cancelado</StatusBadge>}
        </span>
        <small>{when} · {total === 0 ? 'sem fotos' : count(total, 'foto', 'fotos')}{standalone ? ' · não abate o plano' : ''}</small>
        {typeof details.notes === 'string' && details.notes && <p className="patient-notes">{details.notes}</p>}
        {thumbs.length > 0 && (
          <span className="patient-thumbs">
            {thumbs.map((photo) => <img key={photo.id ?? photo._id ?? photo.url} src={photo.url!} alt="" loading="lazy" />)}
            {total > thumbs.length && <span>+{total - thumbs.length}</span>}
          </span>
        )}
        {!!details.applicationMap?.points && <ApplicationSummaryButton attendanceId={details.id!} session={`${entry.title} · ${when}`} summary={details.applicationMap} />}
      </div>
      {canUsePhotos && !cancelled && <Link className="text-button shrink-0" aria-label={`Anexar fotos: ${name}, ${when}`} {...target}>Anexar fotos</Link>}
    </li>
  );
}
