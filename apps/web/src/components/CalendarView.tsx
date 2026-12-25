import type { DateSelectArg, EventClickArg, EventContentArg, EventInput } from '@fullcalendar/core';
import ptBrLocale from '@fullcalendar/core/locales/pt-br';
import { CircleCheckBig, Lock, UserCheck } from 'lucide-react';
import { useCallback, type MouseEvent } from 'react';
import type { DateClickArg } from '@fullcalendar/interaction';
import interactionPlugin from '@fullcalendar/interaction';
import FullCalendar from '@fullcalendar/react';
import timeGridPlugin from '@fullcalendar/timegrid';
import './calendar.css';
import { clinicToday } from '@/lib/finance';
import type { Tone } from '@/lib/format';
import { blockHours, blockOwner, GRID, type BlockOccurrence, type PlacedBlock } from '@/lib/schedule-blocks';

export type CalendarEntry = EventInput & { extendedProps: { patient: string; procedure: string; statusLabel: string; tone: Tone; performed: boolean; patientConfirmed: boolean; fitIn: boolean } };
export type VisiblePeriod = { from: string; to: string };

const gridTime = (hour: number) => `${String(hour).padStart(2, '0')}:00:00`;
const PATIENT_CONFIRMED = 'Confirmado pelo paciente';

function renderEvent({ event, timeText }: EventContentArg) {
  const { patient, procedure, statusLabel, tone, performed, patientConfirmed, fitIn } = event.extendedProps as CalendarEntry['extendedProps'];
  return (
    <div className={`appt appt-${tone}`} title={[patient, statusLabel, patientConfirmed && PATIENT_CONFIRMED, fitIn && 'Encaixe'].filter(Boolean).join(' · ')}>
      {/* Realizado e confirmado pelo paciente têm ícone e texto próprios: a cor sozinha não os distingue. */}
      <strong><b>{patient}</b>{performed && <CircleCheckBig aria-hidden="true" />}{patientConfirmed && <UserCheck aria-hidden="true" />}</strong>
      {fitIn && <span className="appt-tag">Encaixe</span>}
      {(performed || patientConfirmed) && <span>{performed ? statusLabel : PATIENT_CONFIRMED}</span>}
      <span>{timeText}</span>
      <span>{procedure}</span>
    </div>
  );
}

/** O calendário começa a marcar um horário ao apertar o mouse; o nome do bloqueio só abre o bloqueio. */
function keepFromSelecting(element: HTMLElement | null) {
  for (const type of ['mousedown', 'touchstart']) element?.addEventListener(type, (event) => event.stopPropagation(), { passive: true });
}

/** O fundo listrado continua livre para marcar um encaixe por cima; só o nome é botão. */
function BlockMark({ placed: { block, left, width }, onOpen }: { placed: PlacedBlock; onOpen: (block: BlockOccurrence) => void }) {
  const hours = blockHours(block), owner = blockOwner(block);
  return (
    <div className="agenda-block" style={{ left: `${left}%`, width: `${width}%` }}>
      <button ref={keepFromSelecting} type="button" title={`${block.title} · ${owner} · ${hours}`} aria-label={`Bloqueio ${block.title}, ${owner}, ${hours}. Editar`} onClick={() => onOpen(block)}>
        <Lock aria-hidden="true" /><span>{block.title}</span>
      </button>
    </div>
  );
}

type CalendarViewProps = {
  events: CalendarEntry[];
  blocks: PlacedBlock[];
  /** Faltam dados do período à vista: a grade esmaece, para um horário vazio não parecer livre. */
  loading: boolean;
  incomplete: boolean;
  onOpenBlock: (block: BlockOccurrence) => void;
  /** Os dias da semana ou do dia à vista, com o fim de semana, que a grade não desenha. */
  onPeriodChange: (period: VisiblePeriod) => void;
  onSelect: (selection: DateSelectArg) => void;
  onDateClick: (click: DateClickArg) => void;
  onSlotClick: (date: Date) => void;
  onOpen: (event: EventClickArg) => void;
};

export function CalendarView({ events, blocks, loading, incomplete, onOpenBlock, onPeriodChange, onSelect, onDateClick, onSlotClick, onOpen }: CalendarViewProps) {
  const handleFallbackSlotClick = useCallback((event: MouseEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    const lane = target.closest<HTMLElement>('.fc-timegrid-slot-lane[data-time]');
    if (!lane) return;
    const column = target.closest<HTMLElement>('.fc-timegrid-col[data-date]');
    const date = column?.dataset.date;
    const time = lane.dataset.time;
    if (!date || !time) return;
    const slot = new Date(`${date}T${time}`);
    if (!Number.isNaN(slot.getTime())) onSlotClick(slot);
  }, [onSlotClick]);

  const blockEvents: EventInput[] = blocks.map((placed) => ({ id: `bloqueio-${placed.block.id}-${placed.block.date}`, display: 'background', start: placed.block.startsAt, end: placed.block.endsAt, extendedProps: { placed } }));
  return (
    <div className="calendar-wrap" data-blocks={blocks.length > 0 || undefined} data-incomplete={loading || incomplete || undefined} aria-busy={loading} onClick={handleFallbackSlotClick}>
      {/* Por cima da grade, sem empurrar os botões de avançar e voltar. */}
      <div className="calendar-loading"><p role="status">{loading && <span>Carregando a agenda…</span>}</p></div>
      <FullCalendar
        plugins={[timeGridPlugin, interactionPlugin]}
        initialView="timeGridWeek"
        locale={ptBrLocale}
        buttonText={{ today: 'Hoje', week: 'Semana', day: 'Dia' }}
        headerToolbar={{ left: 'prev,next today', center: 'title', right: 'timeGridWeek,timeGridDay' }}
        dayHeaderFormat={{ weekday: 'short', day: '2-digit', month: '2-digit' }}
        slotLabelFormat={{ hour: '2-digit', minute: '2-digit', hour12: false }}
        eventTimeFormat={{ hour: '2-digit', minute: '2-digit', hour12: false }}
        slotDuration="01:00:00"
        snapDuration="01:00:00"
        slotMinTime={gridTime(GRID.start)}
        slotMaxTime={gridTime(GRID.end)}
        allDaySlot={false}
        selectable
        selectMirror
        events={[...events, ...blockEvents]}
        eventContent={(content) => content.event.display === 'background' ? <BlockMark placed={content.event.extendedProps.placed as PlacedBlock} onOpen={onOpenBlock} /> : renderEvent(content)}
        datesSet={({ view }) => onPeriodChange({ from: clinicToday(view.currentStart), to: clinicToday(new Date(view.currentEnd.getTime() - 1)) })}
        select={onSelect}
        dateClick={onDateClick}
        eventClick={(click) => { if (click.event.display !== 'background') onOpen(click); }}
        height="auto"
        nowIndicator
        weekends={false}
      />
    </div>
  );
}
