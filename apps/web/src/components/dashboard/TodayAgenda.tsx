import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { UserCheck } from 'lucide-react';
import { useState } from 'react';
import { StatusBadge } from '@/components/StatusBadge';
import { fullDate, timeIn } from '@/lib/civilDate';
import { appointmentNote, splitAgenda, untilText, type Appointment } from '@/lib/dashboard';
import { useEntitlements } from '@/lib/entitlements';
import { capitalize, clinicToday, count } from '@/lib/finance';
import { NO_PROFESSIONAL } from '@/lib/professionals';
import { appointmentsQuery, patientsQuery } from '@/lib/queries';

const FEW_PAST = 2, UPCOMING = 3;
const procedureText = (procedures: Appointment['procedures']) => procedures.map(({ name, quantity }) => quantity > 1 ? `${name} ×${quantity}` : name).join(', ');

export function TodayAgenda({ agenda, now }: { agenda: Appointment[]; now: Date }) {
  const asksConfirmation = useEntitlements().has('appointments.patient_confirmation');
  const [showPast, setShowPast] = useState(false);
  const { current, next, past, remaining } = splitAgenda(agenda, now);
  const collapsed = !showPast && past.length > FEW_PAST && remaining.length > 0;
  const shown = collapsed ? remaining : [...past, ...remaining];
  const attended = agenda.filter(({ status }) => status === 'confirmed').length, active = agenda.filter(({ status }) => status !== 'cancelled').length;
  const over = agenda.length > 0 && current.length === 0 && next.length === 0;
  return (
    <section className="panel today-agenda" aria-labelledby="agenda-title">
      <div className="today-agenda-head">
        <h2 id="agenda-title" className="today-heading">Agenda de hoje</h2>
        <Link className="text-button" to="/agenda">Abrir agenda</Link>
      </div>
      {agenda.length === 0
        ? <p className="today-quiet">Nenhum horário marcado para hoje.</p>
        : <p className="today-quiet">{count(active, 'horário', 'horários')}{attended > 0 && `, ${count(attended, 'já atendido', 'já atendidos')}`}{over && '. Não há mais ninguém para hoje'}.</p>}
      {past.length > FEW_PAST && remaining.length > 0 && <button type="button" className="text-button today-past" aria-expanded={showPast} onClick={() => setShowPast(!showPast)}>{showPast ? 'Esconder os que já passaram' : `Ver os ${past.length} que já passaram`}</button>}
      {shown.length > 0 && (
        <ol className="today-times">
          {shown.map((item) => {
            const mark = current.includes(item) ? 'now' : next.includes(item) ? 'next' : undefined;
            const note = appointmentNote(item, now, asksConfirmation);
            return (
              <li key={item.appointmentId} data-mark={mark} data-off={note.tone === 'off' || undefined} aria-current={mark === 'now' ? 'time' : undefined}>
                <time dateTime={item.startsAt}>{item.time}</time>
                <div>
                  {mark && <span className="today-mark">{mark === 'now' ? 'Agora' : `Próximo, ${untilText(item.startsAt, now)}`}</span>}
                  <Link to="/pacientes/$patientId" params={{ patientId: item.patient.id }}>{item.patient.name || 'Paciente'}</Link>
                  {item.fitIn && <span><StatusBadge tone="neutral">Encaixe</StatusBadge></span>}
                  <small>{[procedureText(item.procedures), item.professional ? item.professional.name || 'Profissional' : NO_PROFESSIONAL].filter(Boolean).join(', com ').replace(`com ${NO_PROFESSIONAL}`, NO_PROFESSIONAL.toLocaleLowerCase('pt-BR'))}</small>
                  <span className="today-note" data-tone={note.tone}>{note.tone === 'sure' && <UserCheck aria-hidden="true" />}{note.text}</span>
                </div>
              </li>
            );
          })}
        </ol>
      )}
      {(agenda.length === 0 || over) && <NextDays />}
    </section>
  );
}

/** Com o dia livre ou encerrado, os próximos horários marcados. */
function NextDays() {
  const appointments = useQuery(appointmentsQuery), patients = useQuery(patientsQuery);
  const today = clinicToday();
  const upcoming = (appointments.data ?? [])
    .filter(({ status, startsAt }) => ['planned', 'rescheduled'].includes(status) && clinicToday(new Date(startsAt)) > today)
    .sort((a, b) => a.startsAt.localeCompare(b.startsAt)).slice(0, UPCOMING);
  if (!upcoming.length || !patients.data) return null;
  return (
    <>
      <h3 className="today-subheading">Próximos dias</h3>
      <ul className="today-days">
        {upcoming.map((item) => (
          <li key={item.id}>
            <Link to="/pacientes/$patientId" params={{ patientId: item.patientId }}>{patients.data.find(({ id }) => id === item.patientId)?.fullName ?? 'Paciente'}</Link>
            <small>{capitalize(fullDate(clinicToday(new Date(item.startsAt))))}, às {timeIn(item.startsAt, 'America/Sao_Paulo')}</small>
          </li>
        ))}
      </ul>
    </>
  );
}
