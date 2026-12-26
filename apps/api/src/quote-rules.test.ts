import { describe, expect, it } from 'bun:test';
import { addDays, catalogDay, followupSchedule, quoteAmounts, requireOffer, requireValidUntil } from './quote-rules';
import { itemShares, sessionValues } from './session-values';

const TODAY = '2026-03-10';
const amounts = (subtotal: number, input: Parameters<typeof quoteAmounts>[1]) => quoteAmounts(subtotal, input, TODAY);
const code = (run: () => unknown) => {
  try { run(); } catch (error) { return (error as { code?: string }).code; }
  return undefined;
};
const id = () => crypto.randomUUID();

describe('totais e parcelas do orçamento', () => {
  it('entrada e parcelas somam o total, com os centavos que sobram na última', () => {
    const result = amounts(100_000, { discountCents: 9_999, depositCents: 10_000, installments: { count: 3, firstDueOn: '2026-04-10' } });
    expect(result).toMatchObject({ discountCents: 9_999, totalCents: 90_001, depositCents: 10_000 });
    expect(result.paymentPlan.installments).toEqual([
      { dueOn: '2026-04-10', amountCents: 26_667 }, { dueOn: '2026-05-10', amountCents: 26_667 }, { dueOn: '2026-06-10', amountCents: 26_667 },
    ]);
    const uneven = amounts(10_000, { installments: { count: 3, firstDueOn: TODAY } });
    expect(uneven.paymentPlan.installments.map((item) => item.amountCents)).toEqual([3_333, 3_333, 3_334]);
  });

  it('a entrada que cobre o total não tem parcelas', () => {
    expect(amounts(5_000, { depositCents: 5_000 }).paymentPlan).toEqual({ count: 0, firstDueOn: null, installments: [] });
    expect(code(() => amounts(5_000, { depositCents: 5_000, installments: { count: 1, firstDueOn: TODAY } }))).toBe('QUOTE_INVALID');
  });

  it('recusa total zero ou negativo, entrada maior que o total, parcelas fora do limite e vencimento passado', () => {
    const one = { count: 1, firstDueOn: TODAY };
    for (const [subtotal, input] of [
      [5_000, { discountCents: 5_000, installments: one }],
      [5_000, { discountCents: 5_001, installments: one }],
      [5_000, { discountCents: -1, installments: one }],
      [5_000, { discountCents: 1.5, installments: one }],
      [5_000, { depositCents: 5_001 }],
      [5_000, {}],
      [5_000, { installments: { count: 25, firstDueOn: TODAY } }],
      // Com entrada, ela ocupa uma das 24.
      [5_000, { depositCents: 100, installments: { count: 24, firstDueOn: TODAY } }],
      [2, { installments: { count: 3, firstDueOn: TODAY } }],
      [5_000, { installments: { count: 1, firstDueOn: '2026-03-09' } }],
      [5_000, { installments: { count: 1, firstDueOn: '2026-02-30' } }],
      [3_000_000_000, { installments: one }],
    ] as const) {
      expect({ subtotal, input, code: code(() => amounts(subtotal, input)) }).toEqual({ subtotal, input, code: 'QUOTE_INVALID' });
    }
    expect(amounts(5_000, { installments: { count: 24, firstDueOn: TODAY } }).paymentPlan.installments).toHaveLength(24);
  });

  it('a validade vai de hoje a um ano', () => {
    expect(requireValidUntil(TODAY, TODAY)).toBe(TODAY);
    expect(requireValidUntil(addDays(TODAY, 365), TODAY)).toBe('2027-03-10');
    for (const value of ['2026-03-09', '2027-03-11', '10/04/2026', undefined]) expect(code(() => requireValidUntil(value, TODAY))).toBe('QUOTE_INVALID');
  });

  it('a vigência do combo é o dia gravado pelo catálogo, ou o dia da clínica quando há hora', () => {
    expect(catalogDay(new Date('2026-03-20'))).toBe('2026-03-20');
    expect(catalogDay(new Date('2026-03-20T23:59:59-03:00'))).toBe('2026-03-20');
  });

  it('a primeira parcela não vence antes da validade do orçamento', () => {
    const input = (firstDueOn: string) => ({ installments: { count: 2, firstDueOn } });
    expect(code(() => quoteAmounts(5_000, input('2026-03-19'), '2026-03-20'))).toBe('QUOTE_INVALID');
    expect(quoteAmounts(5_000, input('2026-03-20'), '2026-03-20').paymentPlan.firstDueOn).toBe('2026-03-20');
  });

  it('o cronograma do acompanhamento começa pela entrada, devida no dia do aceite, e nenhuma parcela vem antes dela', () => {
    const plan = { count: 1, firstDueOn: '2026-04-10', installments: [{ dueOn: '2026-04-10', amountCents: 900 }] };
    expect(followupSchedule(100, plan, '2026-03-12')).toEqual([{ dueOn: '2026-03-12', amountCents: 100 }, { dueOn: '2026-04-10', amountCents: 900 }]);
    expect(followupSchedule(100, plan, '2026-05-01')).toEqual([{ dueOn: '2026-05-01', amountCents: 100 }, { dueOn: '2026-05-01', amountCents: 900 }]);
    expect(followupSchedule(0, plan, '2026-03-12')).toEqual(plan.installments);
  });

  it('a oferta é um combo, um plano ou procedimentos sem repetição', () => {
    const procedureId = id();
    expect(requireOffer({ kind: 'procedures', items: [{ procedureId, sessions: 3 }] })).toEqual({ kind: 'procedures', items: [{ procedureId, sessions: 3 }] });
    for (const offer of [
      null, { kind: 'event', eventId: id() }, { kind: 'combo' }, { kind: 'plan', planId: 'x' }, { kind: 'procedures', items: [] },
      { kind: 'procedures', items: Array.from({ length: 21 }, () => ({ procedureId: id(), sessions: 1 })) },
      { kind: 'procedures', items: [{ procedureId, sessions: 0 }] }, { kind: 'procedures', items: [{ procedureId, sessions: 1.5 }] },
      { kind: 'procedures', items: [{ procedureId, sessions: 1 }, { procedureId, sessions: 2 }] },
    ]) expect({ offer, code: code(() => requireOffer(offer)) }).toEqual({ offer, code: 'QUOTE_INVALID' });
  });
});

describe('rateio do desconto', () => {
  const items = [{ priceCents: 10_000, sessionsTotal: 3 }, { priceCents: 7_001, sessionsTotal: 1 }, { priceCents: 0, sessionsTotal: 2 }];

  it('soma exatamente o total, pelo preço da sessão × sessões', () => {
    for (const total of [1, 99, 33_333, 37_001]) expect(itemShares(total, items).reduce((sum, value) => sum + value, 0)).toBe(total);
    expect(itemShares(18_500, items.slice(0, 2))).toEqual([14_999, 3_501]);
    expect(itemShares(100, [{ priceCents: 0, sessionsTotal: 1 }, { priceCents: 0, sessionsTotal: 3 }])).toEqual([25, 75]);
  });

  it('é a mesma divisão que dá o valor de cada sessão no repasse', () => {
    const totalCents = 33_333;
    const valued = items.slice(0, 2).map((item, index) => ({ id: `item-${index}`, createdAt: new Date(index), ...item }));
    const attendances = valued.flatMap((item) => Array.from({ length: item.sessionsTotal }, (_, index) => (
      { id: `${item.id}-${index}`, followupItemId: item.id, status: 'performed', performedAt: new Date(index) }
    )));
    const values = sessionValues({ priceCents: totalCents } as never, valued as never, attendances as never);
    const perItem = valued.map((item) => attendances.filter((row) => row.followupItemId === item.id).reduce((sum, row) => sum + (values.get(row.id) ?? 0), 0));
    expect(perItem).toEqual(itemShares(totalCents, valued));
  });
});
