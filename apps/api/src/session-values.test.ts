import { describe, expect, it } from 'bun:test';
import { sessionValues, type ValuedAttendance, type ValuedItem } from './session-values';

const at = (day: number) => new Date(Date.UTC(2026, 0, day, 12));
const item = (id: string, priceCents: number, sessionsTotal: number, extra: Partial<ValuedItem> = {}): ValuedItem => ({ id, createdAt: at(1), priceCents, sessionsTotal, ...extra });
const done = (id: string, followupItemId: string | null, day: number, status = 'performed'): ValuedAttendance => ({ id, followupItemId, performedAt: at(day), status });
/** `count` sessões do item, em dias seguidos: A1, A2, … */
const sessions = (itemId: string, count: number) => Array.from({ length: count }, (_, index) => done(`${itemId}${index + 1}`, itemId, index + 2));
const combo = (priceCents: number) => ({ offerType: 'combo', priceCents });
const values = (...args: Parameters<typeof sessionValues>) => Object.fromEntries(sessionValues(...args));
const total = (result: Map<string, number | null>) => [...result.values()].reduce<number>((sum, value) => sum + (value ?? 0), 0);

describe('rateio de procedimento, combo e plano', () => {
  it('rateia por preço da sessão × sessões e divide o item em partes iguais', () => {
    expect(values(combo(100000), [item('A', 10000, 2), item('B', 30000, 1)], [...sessions('A', 2), ...sessions('B', 1)]))
      .toEqual({ A1: 20000, A2: 20000, B1: 60000 });
  });

  it('manda os centavos que sobram para o último item e para a última sessão', () => {
    const items = [item('A', 100, 3), item('B', 100, 3)];
    const result = sessionValues(combo(1001), items, [...sessions('A', 3), ...sessions('B', 3)]);
    expect(Object.fromEntries(result)).toEqual({ A1: 166, A2: 166, A3: 168, B1: 167, B2: 167, B3: 167 });
    expect(total(result)).toBe(1001);
  });

  it('não antecipa o resto enquanto a última sessão contratada não foi feita', () => {
    expect(values(combo(100), [item('A', 100, 3)], sessions('A', 2))).toEqual({ A1: 33, A2: 33 });
  });

  it('não depende da ordem de entrada: itens por createdAt e id, sessões por performedAt e id', () => {
    // O item mais novo é o último, mesmo com id menor.
    const items = [item('z', 100, 1), item('a', 100, 1, { createdAt: at(2) })];
    const attendances = [done('a1', 'a', 5), done('z1', 'z', 6)];
    const expected = { a1: 51, z1: 50 };
    expect(values(combo(101), items, attendances)).toEqual(expected);
    expect(values(combo(101), [...items].reverse(), [...attendances].reverse())).toEqual(expected);

    // Sessões no mesmo instante desempatam pelo id; a mais antiga vem antes, qualquer que seja o id.
    const same = [done('y', 'A', 3), done('x', 'A', 3), done('w', 'A', 4)];
    expect(values(combo(100), [item('A', 1, 3)], same)).toEqual({ x: 33, y: 33, w: 34 });
    expect(values(combo(100), [item('A', 1, 3)], [...same].reverse())).toEqual({ x: 33, y: 33, w: 34 });
  });

  it('usa o número de sessões quando todos os preços são zero', () => {
    expect(values(combo(1000), [item('A', 0, 1), item('B', 0, 3)], [...sessions('A', 1), ...sessions('B', 3)]))
      .toEqual({ A1: 250, B1: 250, B2: 250, B3: 250 });
  });

  it('dá peso zero ao item sem preço, que ainda recebe o resto quando é o último', () => {
    const items = [item('A', 1, 1), item('B', 1, 1), item('C', 1, 1), item('D', 0, 1)];
    expect(values(combo(100), items, items.flatMap((row) => sessions(row.id, 1)))).toEqual({ A1: 33, B1: 33, C1: 33, D1: 1 });
    expect(values(combo(90), [item('A', 0, 1), item('B', 5, 1)], [...sessions('A', 1), ...sessions('B', 1)])).toEqual({ A1: 0, B1: 90 });
  });

  it('vale zero, e não null, quando o preço contratado é zero', () => {
    expect(values(combo(0), [item('A', 500, 2)], sessions('A', 2))).toEqual({ A1: 0, A2: 0 });
  });

  it('não perde centavo quando preço × peso passa de 2^53', () => {
    // Com Number, a parte de A sairia 1058823530.
    expect(values(combo(2_000_000_001), [item('A', 2_117_647_069, 1), item('B', 1_882_352_950, 1)], [...sessions('A', 1), ...sessions('B', 1)]))
      .toEqual({ A1: 1_058_823_529, B1: 941_176_472 });
  });

  it('ignora atendimento cancelado, que não ocupa posição de sessão', () => {
    const attendances = [done('c', 'A', 2, 'cancelled'), done('s1', 'A', 3), done('s2', 'A', 4)];
    expect(values(combo(101), [item('A', 1, 2)], attendances)).toEqual({ s1: 50, s2: 51 });
  });

  it('mantém o valor das sessões feitas em acompanhamento cancelado', () => {
    const cancelled = { offerType: 'plan', priceCents: 900, status: 'cancelled' };
    expect(values(cancelled, [item('A', 100, 3)], sessions('A', 1))).toEqual({ A1: 300 });
  });

  it('devolve null, nunca zero, para atendimento sem acompanhamento', () => {
    expect(values(null, [], [done('avulso', null, 2)])).toEqual({ avulso: null });
    expect(values(combo(100), [item('A', 1, 1)], [done('avulso', null, 2), done('A1', 'A', 3), done('orfao', 'X', 4)]))
      .toEqual({ avulso: null, A1: 100, orfao: null });
  });

  it('não inventa valor para atendimentos além das sessões contratadas', () => {
    const result = sessionValues(combo(101), [item('A', 1, 2)], sessions('A', 4));
    expect(Object.fromEntries(result)).toEqual({ A1: 50, A2: 51, A3: null, A4: null });
    expect(total(result)).toBe(101);
    expect(values(combo(101), [], sessions('A', 1))).toEqual({ A1: null });
  });
});

describe('evento', () => {
  const event = { offerType: 'event', priceCents: 0 };
  const pack = { comboId: 'K', packagePriceCents: 9000 };
  const items = [item('P', 5000, 2), item('C', 8000, 1, pack), item('D', 4000, 1, pack)];

  it('soma o mesmo que eventRealizedCents: 2 × 5000 do avulso + 9000 do pacote', () => {
    const result = sessionValues(event, items, [...sessions('P', 2), ...sessions('C', 1), ...sessions('D', 1)]);
    expect(Object.fromEntries(result)).toEqual({ P1: 5000, P2: 5000, C1: 6000, D1: 3000 });
    expect(total(result)).toBe(19000);
  });

  it('vale zero no pacote incompleto', () => {
    const result = sessionValues(event, items, [...sessions('P', 1), ...sessions('C', 1), done('D1', 'D', 9, 'cancelled')]);
    expect(Object.fromEntries(result)).toEqual({ P1: 5000, C1: 0 });
    expect(total(result)).toBe(5000);
  });

  it('não conta o item que deixou de ser realizado', () => {
    const cancelled = { ...item('E', 7000, 1), cancelledAt: at(2) };
    const result = sessionValues(event, [...items, cancelled], sessions('P', 2));
    expect(total(result)).toBe(10000);
    expect(result.size).toBe(2);
  });

  it('rateia o pacote como um combo, com os centavos no último item e na última sessão', () => {
    const uneven = { comboId: 'K', packagePriceCents: 1001 };
    const result = sessionValues(event, [item('C', 100, 3, uneven), item('D', 100, 3, uneven)], [...sessions('C', 3), ...sessions('D', 3)]);
    expect(Object.fromEntries(result)).toEqual({ C1: 166, C2: 166, C3: 168, D1: 167, D2: 167, D3: 167 });
    expect(total(result)).toBe(1001);
  });

  it('não paga o pacote duas vezes quando há atendimentos a mais', () => {
    const result = sessionValues(event, items, [...sessions('P', 3), ...sessions('C', 2), ...sessions('D', 1)]);
    expect(Object.fromEntries(result)).toEqual({ P1: 5000, P2: 5000, P3: null, C1: 6000, C2: null, D1: 3000 });
    expect(total(result)).toBe(19000);
  });
});
