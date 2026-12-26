import { Link } from '@tanstack/react-router';
import { CalendarDays, ClipboardList, FileText, Sparkles, Wallet, type LucideIcon } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { count } from '@/lib/finance';
import { dateAndTime } from '@/lib/format';
import type { PatientHistory } from '@/lib/schemas';

type Entry = PatientHistory['events'][number];
/** Quantas sessões do mesmo agendamento viraram uma linha só. */
type GroupedEntry = Entry & { sessions?: number };

const RECENT = 10;
const kinds: Record<string, { label: string; icon: LucideIcon; tone: string }> = {
  followup: { label: 'Acompanhamento', icon: FileText, tone: 'bg-info-soft text-info-ink' },
  appointment: { label: 'Agendamento', icon: CalendarDays, tone: 'bg-warning-soft text-warning-ink' },
  attendance: { label: 'Atendimento', icon: Sparkles, tone: 'bg-accent text-accent-foreground' },
  payment: { label: 'Pagamento', icon: Wallet, tone: 'bg-violet-soft text-violet-ink' },
  anamnesis: { label: 'Anamnese', icon: ClipboardList, tone: 'bg-orange-soft text-orange-ink' },
};
const appointmentOf = (entry: Entry) => entry.type === 'attendance' ? (entry.details as { appointmentId?: string | null } | undefined)?.appointmentId ?? null : null;

/** Sessões seguidas do mesmo agendamento são uma linha; avulso e sessão de plano nunca se misturam, nem realizado e cancelado. */
function group(events: Entry[]): GroupedEntry[] {
  const grouped: GroupedEntry[] = [];
  for (const entry of events) {
    const appointmentId = appointmentOf(entry), previous = grouped.at(-1);
    if (appointmentId && previous && appointmentOf(previous) === appointmentId && previous.details?.standalone === entry.details?.standalone && previous.details?.status === entry.details?.status) {
      previous.sessions = (previous.sessions ?? 1) + 1;
      previous.title = entry.title;
    } else grouped.push({ ...entry });
  }
  return grouped;
}

/** Tudo o que aconteceu com o paciente, do mais recente ao mais antigo. Fotos e mapas ficam na lista de atendimentos. */
export function PatientTimeline({ events, patientId }: { events: Entry[]; patientId: string }) {
  const [all, setAll] = useState(false);
  if (!events.length) return <p className="m-0 text-sm text-foreground-quiet">Nada aconteceu ainda. Agendamentos, atendimentos e anamneses aparecem aqui em ordem.</p>;
  const entries = group(events), hidden = entries.length - RECENT;
  return (
    <>
      <ol className="patient-timeline">
        {(all ? entries : entries.slice(0, RECENT)).map((entry, index) => {
          const { icon: Icon, tone, label } = kinds[entry.type] ?? { ...kinds.attendance!, label: entry.type };
          const title = `${entry.title}${entry.sessions ? ` · ${entry.sessions} sessões` : ''}`;
          return (
            <li key={index}>
              <span className={`patient-timeline-icon ${tone}`}><Icon aria-hidden="true" /></span>
              <div>
                {entry.type === 'attendance' && entry.details?.id
                  ? <Link className="patient-link" to="/pacientes/$patientId/atendimentos/$attendanceId" params={{ patientId, attendanceId: entry.details.id }}>{title}</Link>
                  : <strong>{title}</strong>}
                <small>{entry.title.startsWith(label) ? '' : `${label} · `}{dateAndTime(entry.at)}{entry.type === 'attendance' && entry.details?.standalone === true ? ' · avulso (não abate o plano)' : ''}</small>
              </div>
            </li>
          );
        })}
      </ol>
      {hidden > 0 && <Button type="button" variant="outline" className="mt-4 w-full" aria-expanded={all} onClick={() => setAll(!all)}>{all ? 'Mostrar só o mais recente' : `Ver mais ${count(hidden, 'registro', 'registros')}`}</Button>}
    </>
  );
}
