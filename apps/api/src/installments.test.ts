import { describe, expect, it } from 'bun:test';
import { MAX_INSTALLMENTS, requireSchedule, settle, splitInstallments, type ScheduledInstallment } from './installments';

const TODAY = '2026-06-15';
const schedule = (...items: Array<[string, number]>): ScheduledInstallment[] => items.map(([dueOn, amountCents], index) => ({ position: index + 1, dueOn, amountCents }));
const three = schedule(['2026-05-15', 10_000], ['2026-06-15', 10_000], ['2026-07-15', 10_000]);
const of = (priceCents: number, paidCents: number, installments = three, today = TODAY) => settle({ priceCents, paidCents, installments, today });
const open = (result: ReturnType<typeof settle>) => result.installments.map((item) => [item.status, item.openCents]);
const parts = ({ outstandingCents, overdueCents, upcomingCents, undatedCents }: ReturnType<typeof settle>) => ({ outstandingCents, overdueCents, upcomingCents, undatedCents });

describe('cálculo dos vencimentos', () => {
  it('quita da mais antiga para a mais nova', () => {
    const result = of(30_000, 15_000);
    expect(open(result)).toEqual([['paid', 0], ['upcoming', 5_000], ['upcoming', 10_000]]);
    expect(parts(result)).toEqual({ outstandingCents: 15_000, overdueCents: 0, upcomingCents: 15_000, undatedCents: 0 });
    expect([result.overdueSince, result.nextDueOn]).toEqual([null, '2026-06-15']);
  });

  it('atrasa só o que venceu antes de hoje', () => {
    const result = of(30_000, 0);
    expect(open(result)).toEqual([['overdue', 10_000], ['upcoming', 10_000], ['upcoming', 10_000]]);
    expect([result.overdueSince, result.nextDueOn]).toEqual(['2026-05-15', '2026-06-15']);
    expect(open(of(30_000, 0, three, '2026-06-16')).map(([status]) => status)).toEqual(['overdue', 'overdue', 'upcoming']);
  });

  it('o que passa do cronograma fica sem vencimento, e sem cronograma é tudo', () => {
    expect(parts(of(36_000, 1_000))).toEqual({ outstandingCents: 35_000, overdueCents: 9_000, upcomingCents: 20_000, undatedCents: 6_000 });
    expect(parts(of(36_000, 33_000))).toEqual({ outstandingCents: 3_000, overdueCents: 0, upcomingCents: 0, undatedCents: 3_000 });
    expect(parts(of(36_000, 1_000, []))).toEqual({ outstandingCents: 35_000, overdueCents: 0, upcomingCents: 0, undatedCents: 35_000 });
  });

  it('com o preço menor, encolhe as últimas e nunca cobra mais que o saldo', () => {
    const result = of(15_000, 0);
    expect(open(result)).toEqual([['overdue', 10_000], ['upcoming', 5_000], ['void', 0]]);
    expect(parts(result)).toEqual({ outstandingCents: 15_000, overdueCents: 10_000, upcomingCents: 5_000, undatedCents: 0 });
    expect(open(of(15_000, 15_000))).toEqual([['paid', 0], ['paid', 0], ['void', 0]]);
    expect(open(of(0, 0))).toEqual([['void', 0], ['void', 0], ['void', 0]]);
    expect(parts(of(15_000, 20_000))).toEqual({ outstandingCents: 0, overdueCents: 0, upcomingCents: 0, undatedCents: 0 });
  });

  it('cancelado não tem nada a receber', () => {
    const result = settle({ priceCents: 30_000, paidCents: 0, cancelled: true, installments: three, today: TODAY });
    expect(parts(result)).toEqual({ outstandingCents: 0, overdueCents: 0, upcomingCents: 0, undatedCents: 0 });
    expect(open(result)).toEqual([['void', 0], ['void', 0], ['void', 0]]);
  });

  it('em casos variados, as partes somam o saldo e batem com a conta centavo a centavo', () => {
    // Gerador determinístico: a falha se repete.
    let seed = 20261224;
    const random = (limit: number) => { seed = (seed * 48_271) % 2_147_483_647; return seed % limit; };
    const day = (offset: number) => new Date(Date.parse(`${TODAY}T00:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10);
    for (let round = 0; round < 3_000; round++) {
      let offset = -40 + random(20);
      const installments = schedule(...Array.from({ length: random(7) }, (): [string, number] => [day(offset += random(25)), 1 + random(60)]));
      const priceCents = random(400), paidCents = random(3) === 0 ? 0 : random(450);
      const result = settle({ priceCents, paidCents, installments, today: TODAY });

      // Cada centavo do preço: pago, da primeira parcela cujo acumulado o alcança, ou sem vencimento.
      const expected = { outstandingCents: 0, overdueCents: 0, upcomingCents: 0, undatedCents: 0 };
      const byInstallment = installments.map(() => 0);
      for (let cent = paidCents + 1; cent <= priceCents; cent++) {
        expected.outstandingCents++;
        let reached = 0;
        const index = installments.findIndex((item) => (reached += item.amountCents) >= cent);
        if (index < 0) { expected.undatedCents++; continue; }
        byInstallment[index]!++;
        expected[installments[index]!.dueOn < TODAY ? 'overdueCents' : 'upcomingCents']++;
      }
      const context = { priceCents, paidCents, installments };
      expect({ context, ...parts(result) }).toEqual({ context, ...expected });
      expect({ context, open: result.installments.map((item) => item.openCents) }).toEqual({ context, open: byInstallment });
      expect(result.overdueCents + result.upcomingCents + result.undatedCents).toBe(result.outstandingCents);
    }
  });
});

describe('cronograma a gravar', () => {
  const input = (...items: Array<[string, number]>) => items.map(([dueOn, amountCents]) => ({ dueOn, amountCents }));

  it('ordena por vencimento e numera', () => {
    expect(requireSchedule(input(['2026-08-01', 4], ['2026-07-01', 6]), 10)).toEqual([
      { position: 1, dueOn: '2026-07-01', amountCents: 6 }, { position: 2, dueOn: '2026-08-01', amountCents: 4 },
    ]);
    expect(requireSchedule([], 10)).toEqual([]);
    expect(requireSchedule(input(...Array.from({ length: MAX_INSTALLMENTS }, (): [string, number] => ['2026-07-01', 1])), MAX_INSTALLMENTS)).toHaveLength(MAX_INSTALLMENTS);
  });

  it('recusa soma diferente, parcelas demais, valor e data inválidos', () => {
    const refused = (value: unknown, code: string, price = 10) => expect(() => requireSchedule(value, price)).toThrow(expect.objectContaining({ status: 400, code }));
    refused(input(['2026-07-01', 9]), 'INSTALLMENTS_SUM_MISMATCH');
    refused(input(['2026-07-01', 11]), 'INSTALLMENTS_SUM_MISMATCH');
    refused(input(['2026-07-01', 1]), 'INSTALLMENTS_SUM_MISMATCH', 0);
    for (const value of [undefined, null, {}, 'x', [null], input(['2026-07-01', 0]), input(['2026-07-01', -1]), input(['2026-07-01', 1.5]), [{ dueOn: '2026-07-01', amountCents: '10' }]]) refused(value, 'INSTALLMENTS_INVALID');
    refused(input(...Array.from({ length: 25 }, (): [string, number] => ['2026-07-01', 1])), 'INSTALLMENTS_INVALID', 25);
    for (const dueOn of ['2026-02-30', '01/07/2026', '']) refused(input([dueOn, 10]), 'DATE_INVALID');
  });

  it('divide em meses, com a sobra na última e o fim do mês respeitado', () => {
    expect(splitInstallments(10_000, 3, '2027-01-31')).toEqual([
      { dueOn: '2027-01-31', amountCents: 3_333 }, { dueOn: '2027-02-28', amountCents: 3_333 }, { dueOn: '2027-03-31', amountCents: 3_334 },
    ]);
    expect(splitInstallments(2, 2, '2026-12-15').map((item) => item.dueOn)).toEqual(['2026-12-15', '2027-01-15']);
    for (const [total, count] of [[10, 0], [10, 25], [2, 3], [10, 1.5]] as const) expect(() => splitInstallments(total, count, '2026-12-15')).toThrow();
  });
});
