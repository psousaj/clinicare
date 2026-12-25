import { Link } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { StatusBadge } from '@/components/StatusBadge';
import { Button } from '@/components/ui/button';
import { timeIn } from '@/lib/civilDate';
import { CLINIC_TIME_ZONE } from '@/lib/finance';
import { currency, duration, statusLabel } from '@/lib/format';
import { NO_PROFESSIONAL } from '@/lib/professionals';
import { useRegisterArrival, useUndoArrival, type QueueItem } from '@/lib/reception';

const time = (instant: string) => timeIn(instant, CLINIC_TIME_ZONE);
const waited = (arrivedAt: string, now: Date) => { const minutes = Math.floor((now.getTime() - Date.parse(arrivedAt)) / 60_000); return minutes < 1 ? 'agora' : duration(minutes); };

const linkOf = (id: string) => `fila-${id}`;
/** A linha é refeita ao trocar de grupo, e o botão some ao quitar: quem usa o teclado continua na mesma pessoa. */
export const focusQueueItem = (id: string) => requestAnimationFrame(() => { if (document.activeElement === document.body) document.getElementById(linkOf(id))?.focus({ preventScroll: true }); });

type QueueGroupProps = { id?: string; title?: string; items: QueueItem[]; now: Date; onReceive: (item: QueueItem) => void; empty?: ReactNode };

/** Um grupo da fila. Sem `title`, quem o envolve já o nomeia. */
export function QueueGroup({ id, title, items, now, onReceive, empty }: QueueGroupProps) {
  return (
    <>
      {title && <h2 id={id} className="reception-title">{title} {items.length > 0 && <span>{items.length}</span>}</h2>}
      {items.length === 0 ? <p className="reception-quiet">{empty}</p> : <ul className="reception-rows">{items.map((item) => <QueueRow key={item.id} item={item} now={now} onReceive={() => onReceive(item)} />)}</ul>}
    </>
  );
}

function QueueRow({ item, now, onReceive }: { item: QueueItem; now: Date; onReceive: () => void }) {
  const { id, patient, professional, status, arrivedAt, openBalanceCents = 0 } = item;
  const arrive = useRegisterArrival(), undo = useUndoArrival();
  const open = status === 'planned' || status === 'rescheduled', waiting = open && !!arrivedAt;
  const name = patient.name || 'Paciente', who = professional ? `com ${professional.name || 'profissional da clínica'}` : NO_PROFESSIONAL.toLocaleLowerCase('pt-BR');
  const move = (mutation: typeof arrive) => { mutation.mutateAsync(id).then(() => focusQueueItem(id), () => undefined); };
  return (
    <li className="reception-row">
      {waiting ? <p className="reception-lead"><span className="sr-only">Esperando há </span>{waited(arrivedAt, now)}</p> : <time className="reception-lead" dateTime={item.startsAt}>{time(item.startsAt)}</time>}
      <div className="reception-who">
        <Link id={linkOf(id)} to="/pacientes/$patientId" params={{ patientId: patient.id }}>{name}</Link>
        {item.fitIn && <StatusBadge tone="neutral">Encaixe</StatusBadge>}
        <small>{waiting ? `Chegou às ${time(arrivedAt)} para as ${time(item.startsAt)}, ${who}` : `${open || status === 'confirmed' ? '' : `${statusLabel(status)}, `}${who}`}</small>
        {item.chargeOnAttendance && <small className="reception-note">A cobrança nasce ao registrar o atendimento</small>}
      </div>
      <div className="reception-actions">
        {openBalanceCents > 0 && <Button type="button" variant={status === 'confirmed' ? 'default' : 'outline'} aria-label={`Receber ${currency(openBalanceCents)} de ${name}`} onClick={onReceive}>Receber <span className="tabular-nums">{currency(openBalanceCents)}</span></Button>}
        {waiting && <Button type="button" variant="outline" className="reception-arrival" aria-label={`Desfazer chegada de ${name}`} disabled={undo.isPending} onClick={() => move(undo)}>Desfazer</Button>}
        {open && !waiting && <Button type="button" className="reception-arrival" aria-label={`Chegou: ${name}`} disabled={arrive.isPending} onClick={() => move(arrive)}>Chegou</Button>}
      </div>
    </li>
  );
}
