import type { DateSelectArg, EventClickArg, EventContentArg, EventInput } from '@fullcalendar/core';
import ptBrLocale from '@fullcalendar/core/locales/pt-br';
import { CircleCheckBig, UserCheck } from 'lucide-react';
import { useCallback, type MouseEvent } from 'react';
import type { DateClickArg } from '@fullcalendar/interaction';
import interactionPlugin from '@fullcalendar/interaction';
import FullCalendar from '@fullcalendar/react';
import timeGridPlugin from '@fullcalendar/timegrid';
import './calendar.css';
import type { Tone } from '@/lib/format';

export type CalendarEntry = EventInput & { extendedProps: { patient: string; procedure: string; statusLabel: string; tone: Tone; performed: boolean; patientConfirmed: boolean } };

const PATIENT_CONFIRMED = 'Confirmado pelo paciente';

function renderEvent({ event, timeText }: EventContentArg) {
  const { patient, procedure, statusLabel, tone, performed, patientConfirmed } = event.extendedProps as CalendarEntry['extendedProps'];
  return (
    <div className={`appt appt-${tone}`} title={[patient, statusLabel, patientConfirmed && PATIENT_CONFIRMED].filter(Boolean).join(' · ')}>
      {/* Realizado e confirmado pelo paciente têm ícone e texto próprios: a cor sozinha não os distingue. */}
      <strong><b>{patient}</b>{performed && <CircleCheckBig aria-hidden="true" />}{patientConfirmed && <UserCheck aria-hidden="true" />}</strong>
      {(performed || patientConfirmed) && <span>{performed ? statusLabel : PATIENT_CONFIRMED}</span>}
      <span>{timeText}</span>
      <span>{procedure}</span>
    </div>
  );
}

export function CalendarView({ events, onSelect, onDateClick, onSlotClick, onOpen }: { events: CalendarEntry[]; onSelect: (selection: DateSelectArg) => void; onDateClick: (click: DateClickArg) => void; onSlotClick: (date: Date) => void; onOpen: (event: EventClickArg) => void }) {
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

  return (
    <div className="calendar-wrap" onClick={handleFallbackSlotClick}>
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
        slotMinTime="07:00:00"
        slotMaxTime="21:00:00"
        allDaySlot={false}
        selectable
        selectMirror
        events={events}
        eventContent={renderEvent}
        select={onSelect}
        dateClick={onDateClick}
        eventClick={onOpen}
        height="auto"
        nowIndicator
        weekends={false}
      />
    </div>
  );
}
