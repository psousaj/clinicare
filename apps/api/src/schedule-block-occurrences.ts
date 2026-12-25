/** Quando um bloqueio de agenda vale (ADR 0020). Puro: dia civil e fuso da clínica, sem banco. */
import { civilDateOf, civilInstant, nextCivilDate } from './civil-date';

export type BlockSchedule = {
  startsOn: string;
  /** Nulo só com repetição: vale sem data para acabar. */
  endsOn: string | null;
  /** 0 é domingo. Vazio: todos os dias do intervalo. */
  weekdays: readonly number[];
  startMinute: number;
  endMinute: number;
};
export type Interval = { startsAt: Date; endsAt: Date };
export type Occurrence = Interval & { date: string };

/** Terminar às 10h e começar às 10h não é sobreposição. */
export const overlaps = (one: Interval, other: Interval) => one.startsAt < other.endsAt && one.endsAt > other.startsAt;

export const weekdayOf = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();

/** As ocorrências entre dois dias civis, os dois incluídos, em ordem. Sob demanda: quem só quer a primeira para nela. */
export function* blockOccurrences(block: BlockSchedule, from: string, to: string): Generator<Occurrence> {
  const last = block.endsOn !== null && block.endsOn < to ? block.endsOn : to;
  for (let date = block.startsOn > from ? block.startsOn : from; date <= last; date = nextCivilDate(date)) {
    if (block.weekdays.length && !block.weekdays.includes(weekdayOf(date))) continue;
    yield { date, startsAt: civilInstant(date, block.startMinute), endsAt: civilInstant(date, block.endMinute) };
  }
}

export function blocksInterval(block: BlockSchedule, interval: Interval) {
  for (const occurrence of blockOccurrences(block, civilDateOf(interval.startsAt), civilDateOf(interval.endsAt))) {
    if (overlaps(occurrence, interval)) return true;
  }
  return false;
}
