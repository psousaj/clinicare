import { afterEach, describe, expect, test } from 'bun:test';
import { civilDateOf, civilInstant, civilTimeOf } from './civil-date';
import { blockOccurrences, blocksInterval, overlaps, weekdayOf, type BlockSchedule } from './schedule-block-occurrences';
import { blockContent } from './schedule-blocks';

const previous = process.env.CLINIC_TIME_ZONE;
afterEach(() => { if (previous === undefined) delete process.env.CLINIC_TIME_ZONE; else process.env.CLINIC_TIME_ZONE = previous; });
const zone = (name: string) => { process.env.CLINIC_TIME_ZONE = name; };

const at = (value: string) => new Date(`${value}-03:00`);
const interval = (date: string, from: string, to: string) => ({ startsAt: at(`${date}T${from}:00`), endsAt: at(`${date}T${to}:00`) });
/** Almoço das segundas e quartas, das 12h às 13h, sem data para acabar. 2031-05-12 é uma segunda. */
const lunch: BlockSchedule = { startsOn: '2031-05-12', endsOn: null, weekdays: [1, 3], startMinute: 720, endMinute: 780 };
const dates = (block: BlockSchedule, from: string, to: string) => [...blockOccurrences(block, from, to)].map((occurrence) => occurrence.date);

describe('ocorrências do bloqueio', () => {
  test('repete em todas as semanas, só nos dias escolhidos e nunca antes do primeiro dia', () => {
    zone('America/Sao_Paulo');
    expect(weekdayOf('2031-05-12')).toBe(1);
    expect(dates(lunch, '2031-05-01', '2031-05-27')).toEqual(['2031-05-12', '2031-05-14', '2031-05-19', '2031-05-21', '2031-05-26']);
    expect(dates(lunch, '2040-01-02', '2040-01-02')).toEqual(['2040-01-02']);
    expect(dates({ ...lunch, endsOn: '2031-05-19' }, '2031-05-01', '2031-06-30')).toEqual(['2031-05-12', '2031-05-14', '2031-05-19']);
  });

  test('sem repetição vale em cada dia do intervalo, com as duas pontas', () => {
    zone('America/Sao_Paulo');
    const holiday = { startsOn: '2031-12-30', endsOn: '2032-01-02', weekdays: [], startMinute: 0, endMinute: 1440 };
    expect(dates(holiday, '2031-01-01', '2032-12-31')).toEqual(['2031-12-30', '2031-12-31', '2032-01-01', '2032-01-02']);
    const [first] = [...blockOccurrences(holiday, '2031-12-30', '2031-12-30')];
    expect([first!.startsAt, first!.endsAt]).toEqual([at('2031-12-30T00:00:00'), at('2031-12-31T00:00:00')]);
  });

  test('os minutos são os do relógio da clínica, também onde há horário de verão', () => {
    zone('America/New_York');
    // Em 9 de março de 2031 o relógio pula das 2h para as 3h.
    for (const date of ['2031-03-08', '2031-03-09', '2031-03-10']) {
      const start = civilInstant(date, 9 * 60);
      expect([civilDateOf(start), civilTimeOf(start)]).toEqual([date, '09:00']);
    }
    expect(civilInstant('2031-03-10', 540).toISOString()).toBe('2031-03-10T13:00:00.000Z');
    expect(civilInstant('2031-03-08', 540).toISOString()).toBe('2031-03-08T14:00:00.000Z');
    expect(civilInstant('2031-03-08', 1440).toISOString()).toBe('2031-03-09T05:00:00.000Z');
    zone('America/Sao_Paulo');
    expect(civilInstant('2031-05-12', 0).toISOString()).toBe('2031-05-12T03:00:00.000Z');
  });
});

describe('sobreposição', () => {
  test('encostar não é sobrepor', () => {
    const slot = interval('2031-05-12', '10:00', '11:00');
    expect(overlaps(slot, interval('2031-05-12', '11:00', '12:00'))).toBe(false);
    expect(overlaps(slot, interval('2031-05-12', '09:00', '10:00'))).toBe(false);
    expect(overlaps(slot, interval('2031-05-12', '10:59', '11:30'))).toBe(true);
    expect(overlaps(slot, interval('2031-05-12', '09:00', '12:00'))).toBe(true);
  });

  test('o bloqueio alcança só o horário que cruza uma ocorrência', () => {
    zone('America/Sao_Paulo');
    expect(blocksInterval(lunch, interval('2031-05-19', '12:30', '13:30'))).toBe(true);
    expect(blocksInterval(lunch, interval('2031-05-19', '13:00', '14:00'))).toBe(false);
    expect(blocksInterval(lunch, interval('2031-05-19', '11:00', '12:00'))).toBe(false);
    expect(blocksInterval(lunch, interval('2031-05-20', '12:00', '13:00'))).toBe(false);
    // Um horário que atravessa vários dias é conferido dia a dia.
    expect(blocksInterval(lunch, { startsAt: at('2031-05-17T08:00:00'), endsAt: at('2031-05-20T08:00:00') })).toBe(true);
  });
});

describe('corpo do bloqueio', () => {
  const valid = { title: '  Almoço ', startsOn: '2031-05-12', startMinute: 720, endMinute: 780 };

  test('sem repetição é de um dia; com repetição pode não ter fim', () => {
    expect(blockContent(valid)).toEqual({ title: 'Almoço', professionalUserId: null, weekdays: [], startsOn: '2031-05-12', endsOn: '2031-05-12', startMinute: 720, endMinute: 780 });
    expect(blockContent({ ...valid, weekdays: [3, 1, 3] })).toMatchObject({ weekdays: [1, 3], endsOn: null });
    expect(blockContent({ ...valid, endsOn: '2031-05-16' })).toMatchObject({ endsOn: '2031-05-16' });
  });

  test('cada campo inválido é apontado', () => {
    const fields = (input: unknown) => { try { blockContent(input); return []; } catch (error) { return Object.keys((error as { fields: object }).fields); } };
    expect(fields(null)).toEqual(['title', 'startsOn', 'startMinute', 'endMinute']);
    expect(fields({ ...valid, title: 'x'.repeat(121), professionalUserId: 7, weekdays: [7] })).toEqual(['title', 'professionalUserId', 'weekdays']);
    expect(fields({ ...valid, startsOn: '2031-02-30' })).toEqual(['startsOn']);
    expect(fields({ ...valid, endsOn: '2031-05-11' })).toEqual(['endsOn']);
    expect(fields({ ...valid, endMinute: 720 })).toEqual(['endMinute']);
    expect(fields({ ...valid, startMinute: 1440, endMinute: 1441 })).toEqual(['startMinute', 'endMinute']);
    // De segunda a terça não há domingo.
    expect(fields({ ...valid, endsOn: '2031-05-13', weekdays: [0] })).toEqual(['weekdays']);
  });
});
