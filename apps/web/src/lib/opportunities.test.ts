import { describe, expect, it } from 'vitest';
import { filterBoard, idleDays, idleLabel, isStaleQuote, moveCard, putBack, stages } from './opportunities';
import type { OpportunityBoard, OpportunityCard, OpportunityStage } from './schemas';

const now = new Date('2026-12-23T12:00:00');
const card = (id: string, stage: OpportunityStage, extra: Partial<OpportunityCard> = {}): OpportunityCard => ({
  id, name: id, stage, origin: 'manual', interest: null, procedureId: null, procedureName: null, valueCents: 100, patientId: null, lostReason: null,
  lastMovedAt: '2026-12-10T12:00:00', createdAt: '2026-12-01T12:00:00', ...extra,
});
const board = (...cards: OpportunityCard[]): OpportunityBoard => ({
  closedDays: 30,
  columns: stages.map((stage) => { const own = cards.filter((item) => item.stage === stage); return { stage, count: own.length, valueCents: own.reduce((total, item) => total + (item.valueCents ?? 0), 0), opportunities: own }; }),
});
const ids = (value: OpportunityBoard, stage: OpportunityStage) => value.columns.find((column) => column.stage === stage)!.opportunities.map((item) => item.id);
const start = board(card('a', 'new'), card('b', 'new'), card('c', 'new'), card('d', 'quote', { valueCents: null }));

describe('movimento no quadro', () => {
  it('põe antes do vizinho, soma de novo as duas colunas e zera o tempo parado', () => {
    const moved = moveCard(start, { id: 'b', stage: 'quote', beforeId: 'd' }, now);
    expect(ids(moved, 'new')).toEqual(['a', 'c']);
    expect(ids(moved, 'quote')).toEqual(['b', 'd']);
    expect(moved.columns[0]).toMatchObject({ count: 2, valueCents: 200 });
    expect(moved.columns[3]).toMatchObject({ count: 2, valueCents: 100 });
    expect(idleDays(moved.columns[3]!.opportunities[0]!, now)).toBe(0);
  });

  it('reordenar não conta como movimentação, e vizinho que saiu da coluna leva ao fim', () => {
    const moved = moveCard(start, { id: 'c', stage: 'new', beforeId: 'a' }, now);
    expect(ids(moved, 'new')).toEqual(['c', 'a', 'b']);
    expect(moved.columns[0]!.opportunities[0]!.lastMovedAt).toBe('2026-12-10T12:00:00');
    expect(ids(moveCard(start, { id: 'a', stage: 'new', beforeId: 'd' }, now), 'new')).toEqual(['b', 'c', 'a']);
    expect(moveCard(start, { id: 'x', stage: 'new', beforeId: null }, now)).toBe(start);
  });

  it('sair de Perdido limpa o motivo; entrar o guarda', () => {
    const lost = moveCard(start, { id: 'a', stage: 'lost', beforeId: null, lostReason: 'price' }, now);
    expect(lost.columns[5]!.opportunities[0]!.lostReason).toBe('price');
    expect(moveCard(lost, { id: 'a', stage: 'new', beforeId: null }, now).columns[0]!.opportunities.at(-1)!.lostReason).toBeNull();
  });

  it('desfaz só o cartão que falhou, sem perder o movimento seguinte', () => {
    const first = moveCard(start, { id: 'a', stage: 'quote', beforeId: null }, now);
    const second = moveCard(first, { id: 'c', stage: 'won', beforeId: null }, now);
    const undone = putBack(second, start, 'a');
    expect(ids(undone, 'new')).toEqual(['a', 'b']);
    expect(ids(undone, 'won')).toEqual(['c']);
    expect(undone.columns[0]!.opportunities[0]).toEqual(start.columns[0]!.opportunities[0]);
  });
});

it('busca sem acento e filtra por origem, com contagem e soma do que ficou', () => {
  const value = board(card('1', 'new', { name: 'Sílvia Rocha', origin: 'site' }), card('2', 'new', { name: 'Paulo' }));
  expect(filterBoard(value, { query: ' silvia', origin: '' }).columns[0]).toMatchObject({ count: 1, valueCents: 100 });
  expect(ids(filterBoard(value, { query: '', origin: 'manual' }), 'new')).toEqual(['2']);
  expect(ids(filterBoard(value, { query: 'paulo', origin: 'site' }), 'new')).toEqual([]);
  expect(filterBoard(value, { query: ' ', origin: '' })).toBe(value);
});

it('conta o tempo parado em dias de calendário e só destaca o orçamento', () => {
  // 23h de domingo para a manhã de quarta: 3 dias de calendário, como no radar da API.
  expect(isStaleQuote(card('q', 'quote', { lastMovedAt: '2026-12-20T23:00:00' }), now)).toBe(true);
  expect(isStaleQuote(card('q', 'quote', { lastMovedAt: '2026-12-21T00:10:00' }), now)).toBe(false);
  expect(isStaleQuote(card('q', 'contacted'), now)).toBe(false);
  expect([0, 1, 59, 60, 800].map(idleLabel)).toEqual(['hoje', 'há 1 dia', 'há 59 dias', 'há 2 meses', 'há 2 anos']);
});
