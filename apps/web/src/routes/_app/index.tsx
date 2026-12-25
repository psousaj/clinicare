import { useQuery } from '@tanstack/react-query';
import { createFileRoute, Link } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { FirstSteps } from '@/components/dashboard/FirstSteps';
import { TodayAgenda } from '@/components/dashboard/TodayAgenda';
import { TodayMoney } from '@/components/dashboard/TodayMoney';
import { TodayTodo } from '@/components/dashboard/TodayTodo';
import { QueryError } from '@/components/QueryState';
import { splitAgenda } from '@/lib/dashboard';
import { shortDate } from '@/lib/format';
import { usePermissions } from '@/lib/permissions';
import { appointmentsQuery, attendancesQuery, dashboardQuery, patientsQuery, proceduresQuery } from '@/lib/queries';
import type { Dashboard } from '@/lib/schemas';
import '@/components/crm/crm.css';
import '@/components/dashboard/dashboard.css';

export const Route = createFileRoute('/_app/')({ staticData: { access: 'patients.read' }, component: Today });

const CLOCK_MS = 30_000;
/** O "agora" da agenda anda com o relógio, não só quando a consulta volta. */
function useNow() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => { const timer = setInterval(() => setNow(new Date()), CLOCK_MS); return () => clearInterval(timer); }, []);
  return now;
}

/** O que dizer quando não há pendência: o próximo paciente, se houver. */
function calmText({ agenda }: Dashboard, now: Date) {
  if (!agenda) return 'Nada pendente agora.';
  const { current, next } = splitAgenda(agenda, now);
  if (current[0]) return `Nada pendente. ${current[0].patient.name} está no horário agora.`;
  if (next[0]) return `Nada pendente. O próximo horário é às ${next[0].time}, com ${next[0].patient.name}.`;
  return agenda.length ? 'Nada pendente, e a agenda de hoje terminou.' : 'Nada pendente, e hoje não há horário marcado.';
}

function Today() {
  const clinical = usePermissions().can('clinical');
  const day = useQuery(dashboardQuery);
  const patients = useQuery(patientsQuery), procedures = useQuery(proceduresQuery), appointments = useQuery(appointmentsQuery);
  const attendances = useQuery({ ...attendancesQuery, enabled: clinical });
  const now = useNow();
  const { data } = day;

  // Agendamentos só cobrem três semanas: sem eles, quem já atendeu também não é clínica nova.
  const known = patients.isSuccess && procedures.isSuccess && appointments.isSuccess && (!clinical || attendances.isSuccess);
  const started = { procedures: !!procedures.data?.length, patients: !!patients.data?.length, appointments: !!appointments.data?.length || !!attendances.data?.length };
  const isNew = known && !attendances.data?.length && (!started.procedures || !started.patients || (clinical && !started.appointments));

  return (
    <>
      {data && day.isError && <p className="crm-notice" role="status">Estes dados podem estar desatualizados. {day.error.message} <button type="button" className="text-button" onClick={() => void day.refetch()}>Tentar de novo</button></p>}
      <div className="today">
        <div className="today-main">
          {isNew && <FirstSteps {...started} />}
          {data
            ? !(isNew && data.todo.length === 0 && data.unavailable.length === 0) && <TodayTodo data={data} retrying={day.isFetching} onRetry={() => void day.refetch()} calm={calmText(data, now)} />
            : day.isError ? <section className="panel"><QueryError query={day} /></section>
              : <section className="today-todo" role="status" aria-label="Carregando o dia"><h2 className="today-heading">O que fazer agora</h2><div className="today-loading" /></section>}
          {data?.payments && !isNew && <TodayMoney payments={data.payments} />}
          {clinical && !isNew && <RecentPatients />}
        </div>
        {data?.agenda ? <TodayAgenda agenda={data.agenda} now={now} />
          : data || day.isError ? <section className="panel today-agenda" aria-labelledby="agenda-title"><h2 id="agenda-title" className="today-heading">Agenda de hoje</h2><p className="today-quiet">Não foi possível carregar os horários de hoje. <Link className="text-button" to="/agenda">Abrir agenda</Link></p></section>
            : day.isPending && <section className="panel today-agenda" role="status" aria-label="Carregando a agenda"><h2 className="today-heading">Agenda de hoje</h2><div className="today-loading" /></section>}
      </div>
    </>
  );
}

const RECENT = 5;
/** Quem foi atendido por último, uma vez cada, para voltar à ficha. */
function RecentPatients() {
  const attendances = useQuery(attendancesQuery), patients = useQuery(patientsQuery);
  // A lista já vem da sessão mais recente para a mais antiga.
  const last = new Map<string, NonNullable<typeof attendances.data>[number]>();
  for (const attendance of attendances.data ?? []) if (!last.has(attendance.patientId)) last.set(attendance.patientId, attendance);
  const recent = [...last.values()].flatMap((attendance) => { const patient = patients.data?.find(({ id }) => id === attendance.patientId); return patient ? [{ attendance, patient }] : []; }).slice(0, RECENT);
  if (attendances.isError) return <QueryError query={attendances} />;
  if (!recent.length) return null;
  return (
    <section className="today-recent" aria-labelledby="recent-title">
      <h2 id="recent-title" className="today-subheading">Atendidos recentemente</h2>
      <ul className="today-days">
        {recent.map(({ attendance, patient }) => (
          <li key={patient.id}><Link to="/pacientes/$patientId" params={{ patientId: patient.id }}>{patient.fullName}</Link><small>{attendance.procedureName}, {shortDate(attendance.performedAt)}</small></li>
        ))}
      </ul>
    </section>
  );
}
