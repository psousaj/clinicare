import { describe, expect, it } from 'bun:test';
import { commissionReport, type CommissionAttendance, type CommissionFollowup, type CommissionRate } from './commission';
import { monthBoundsUtc } from './finance-report';

const at = (date: string) => new Date(date.length === 10 ? `${date}T15:00:00Z` : date);
const done = (id: string, performedByUserId: string | null, date: string, valueCents: number | null, followupId: string | null = 'f'): CommissionAttendance =>
  ({ id, followupId, performedByUserId, performedAt: at(date), valueCents });
const followup = (totalDueCents: number, payments: Array<[string, number]> = [], id = 'f'): CommissionFollowup =>
  ({ id, totalDueCents, payments: payments.map(([date, amountCents]) => ({ receivedAt: at(date), amountCents })) });
const rate = (userId: string, startsOn: string, basisPoints: number): CommissionRate => ({ userId, startsOn, basisPoints });
const NOW = at('2030-01-01');
const report = (month: string, attendances: CommissionAttendance[], followups: CommissionFollowup[], rates: CommissionRate[], now = NOW) =>
  commissionReport({ period: monthBoundsUtc(month), now, attendances, followups, rates });
const half = [rate('ana', '2025-01-01', 5000)];
/** [atendimento, liberado, falta pagar, repasse] */
const money = (result: ReturnType<typeof report>) => result.lines.map((line) => [line.attendanceId, line.releasedCents, line.pendingCents, line.commissionCents]);

describe('repasse pelo recebido', () => {
  it('pago adiantado libera no mês da sessão', () => {
    const sessions = [done('1', 'ana', '2026-03-10', 1000)], paid = [followup(1000, [['2026-01-05', 1000]])];
    expect(report('2026-01', sessions, paid, half).lines).toEqual([]);
    expect(money(report('2026-03', sessions, paid, half))).toEqual([['1', 1000, 0, 500]]);
    expect(money(report('2026-04', sessions, paid, half))).toEqual([]);
  });

  it('pago depois libera no mês do pagamento, e a sessão aparece no mês dela mesmo sem nada liberado', () => {
    const sessions = [done('1', 'ana', '2026-01-10', 1000)], paid = [followup(1000, [['2026-03-05', 1000]])];
    expect(money(report('2026-01', sessions, paid, half))).toEqual([['1', 0, 1000, 0]]);
    expect(money(report('2026-02', sessions, paid, half))).toEqual([]);
    expect(money(report('2026-03', sessions, paid, half))).toEqual([['1', 1000, 0, 500]]);
    expect(report('2026-03', sessions, paid, half).lines[0]!.date).toBe('2026-01-10');
  });

  it('pagamento parcial vale na mesma proporção em todas as sessões feitas, de outros meses e profissionais', () => {
    // Combo de 4 sessões de 1000, três feitas; metade paga em março.
    const sessions = [done('1', 'ana', '2026-01-10', 1000), done('2', 'bia', '2026-02-10', 1000), done('3', 'ana', '2026-03-10', 1000)];
    const paid = [followup(4000, [['2026-03-20', 2000]])];
    const rates = [...half, rate('bia', '2025-01-01', 1000)];
    const march = report('2026-03', sessions, paid, rates);
    expect(money(march)).toEqual([['1', 500, 500, 250], ['2', 500, 500, 50], ['3', 500, 500, 250]]);
    expect(march.totals).toEqual([
      { userId: 'ana', attendances: 2, withoutValue: 0, valueCents: 2000, releasedCents: 1000, pendingCents: 1000, commissionCents: 500 },
      { userId: 'bia', attendances: 1, withoutValue: 0, valueCents: 1000, releasedCents: 500, pendingCents: 500, commissionCents: 50 },
    ]);
  });

  it('usa o percentual do dia do atendimento, não o do pagamento', () => {
    const rates = [rate('ana', '2026-01-15', 4000), rate('ana', '2026-01-01', 3000)];
    const sessions = [done('0', 'ana', '2025-12-31', 1000), done('1', 'ana', '2026-01-14', 1000), done('2', 'ana', '2026-01-15', 1000)];
    const result = report('2026-03', sessions, [followup(3000, [['2026-03-01', 3000]])], rates);
    expect(result.lines.map((line) => [line.basisPoints, line.releasedCents, line.commissionCents])).toEqual([[null, 1000, null], [3000, 1000, 300], [4000, 1000, 400]]);
    expect(result.withoutRate).toEqual([{ userId: 'ana', attendances: 1, withoutValue: 0, valueCents: 1000, releasedCents: 1000, pendingCents: 0 }]);
  });

  it('arredonda o acumulado uma vez, meio centavo para cima, e os meses somam o repasse cheio', () => {
    const sessions = [done('1', 'ana', '2026-01-10', 101)], paid = [followup(101, [['2026-01-20', 34], ['2026-02-20', 33], ['2026-03-20', 34]])];
    const months = ['2026-01', '2026-02', '2026-03'].map((month) => report(month, sessions, paid, half).lines[0]!);
    // Acumulado exato do repasse: 17 → 33,5 → 50,5.
    expect(months.map((line) => line.releasedCents)).toEqual([34, 33, 34]);
    expect(months.map((line) => line.pendingCents)).toEqual([67, 34, 0]);
    expect(months.map((line) => line.commissionCents)).toEqual([17, 17, 17]);
  });

  it('lista a sessão antiga quando só o centavo do repasse vira no mês', () => {
    const sessions = [done('1', 'ana', '2026-01-10', 10)];
    // Liberado acumulado 4,8 → 5,2 (5 → 5 centavos); repasse 2,4 → 2,6 (2 → 3).
    const paid = [followup(100, [['2026-01-20', 48], ['2026-02-20', 4]])];
    expect(money(report('2026-02', sessions, paid, half))).toEqual([['1', 0, 5, 1]]);
  });

  it('mês corrente vai até agora: o que é datado depois não conta', () => {
    const now = at('2026-03-15');
    const sessions = [done('1', 'ana', '2026-03-10', 1000), done('2', 'ana', '2026-03-20', 1000)];
    const paid = [followup(2000, [['2026-03-15', 1000], ['2026-03-25', 1000]])];
    expect(money(report('2026-03', sessions, paid, half, now))).toEqual([['1', 500, 500, 250]]);
    expect(report('2026-04', sessions, paid, half, now).lines).toEqual([]);
    expect(money(report('2026-03', sessions, paid, half, at('2026-04-01')))).toEqual([['1', 1000, 0, 500], ['2', 1000, 0, 500]]);
  });

  it('respeita a virada do mês no fuso da clínica', () => {
    // São Paulo está três horas atrás: 02h59 de 1º de abril em UTC ainda é março.
    const sessions = [done('1', 'ana', '2026-04-01T02:59:00Z', 1000)], paid = [followup(1000, [['2026-04-01T03:00:00Z', 1000]])];
    expect(money(report('2026-03', sessions, paid, half))).toEqual([['1', 0, 1000, 0]]);
    expect(money(report('2026-04', sessions, paid, half))).toEqual([['1', 1000, 0, 500]]);
  });

  it('não divide por zero nem passa do total quando há mais recebido que o devido', () => {
    const sessions = [done('1', 'ana', '2026-01-10', 0, 'zero'), done('2', 'ana', '2026-01-11', 700)];
    const result = report('2026-01', sessions, [followup(0, [['2026-01-01', 100]], 'zero'), followup(700, [['2026-01-01', 9000]])], half);
    expect(money(result)).toEqual([['1', 0, 0, 0], ['2', 700, 0, 350]]);
  });

  it('separa sem profissional e conta o atendimento sem valor só no mês dele', () => {
    const sessions = [done('1', null, '2026-01-01', 500), done('2', null, '2026-01-02', null, null), done('3', 'ana', '2026-01-03', null)];
    const january = report('2026-01', sessions, [followup(500, [['2026-02-01', 500]])], half);
    expect(january.withoutProfessional).toEqual({ attendances: 2, withoutValue: 1, valueCents: 500, releasedCents: 0, pendingCents: 500 });
    expect(january.totals).toEqual([{ userId: 'ana', attendances: 1, withoutValue: 1, valueCents: 0, releasedCents: 0, pendingCents: 0, commissionCents: 0 }]);
    expect(january.lines[2]).toMatchObject({ valueCents: null, releasedCents: null, pendingCents: null, basisPoints: 5000, commissionCents: null });
    const february = report('2026-02', sessions, [followup(500, [['2026-02-01', 500]])], half);
    expect(february.lines.map((line) => line.attendanceId)).toEqual(['1']);
    expect(february.withoutProfessional).toEqual({ attendances: 1, withoutValue: 0, valueCents: 500, releasedCents: 500, pendingCents: 0 });
  });

  it('propriedade: nada é negativo e, quitado, a soma dos meses é o repasse cheio de cada sessão', () => {
    // Gerador determinístico, para a falha se repetir.
    let seed = 20261223;
    const random = (limit: number) => {
      seed = (seed * 48271) % 2147483647;
      return seed % limit;
    };
    const day = () => `2026-${String(1 + random(12)).padStart(2, '0')}-${String(1 + random(28)).padStart(2, '0')}`;
    const users = ['ana', 'bia', 'caio'];
    const months = Array.from({ length: 12 }, (_, index) => `2026-${String(index + 1).padStart(2, '0')}`);

    for (let round = 0; round < 200; round++) {
      const sessions = Array.from({ length: 1 + random(6) }, (_, index) => done(String(index), users[random(3)]!, day(), 1 + random(round % 2 ? 100 : 100_000)));
      const due = sessions.reduce((sum, session) => sum + session.valueCents!, 0) + random(3) * random(1000);
      // Pagamentos que quitam o total, fora de ordem.
      const payments: Array<[string, number]> = [];
      for (let left = due; left > 0;) {
        const amount = payments.length === 7 ? left : 1 + random(left);
        payments.splice(random(payments.length + 1), 0, [day(), amount]);
        left -= amount;
      }
      const rates = users.map((userId) => rate(userId, '2025-01-01', random(10_001)));
      const lines = months.flatMap((month) => report(month, sessions, [followup(due, payments)], rates).lines);
      for (const line of lines) {
        expect(Math.min(line.releasedCents!, line.pendingCents!, line.commissionCents!)).toBeGreaterThanOrEqual(0);
        expect(line.releasedCents! + line.pendingCents!).toBeLessThanOrEqual(line.valueCents!);
      }
      for (const session of sessions) {
        const own = lines.filter((line) => line.attendanceId === session.id);
        const basisPoints = rates.find((row) => row.userId === session.performedByUserId)!.basisPoints;
        expect(own.reduce((sum, line) => sum + line.releasedCents!, 0)).toBe(session.valueCents!);
        expect(own.reduce((sum, line) => sum + line.commissionCents!, 0)).toBe(Math.floor((session.valueCents! * basisPoints + 5000) / 10_000));
      }
    }
  });

  it('não depende da ordem de entrada', () => {
    const sessions = [done('b', 'bia', '2026-01-02', 10), done('a', 'ana', '2026-01-02', 10), done('c', 'ana', '2026-01-01', 10)];
    const rates = [rate('ana', '2026-01-01', 1000), rate('bia', '2026-01-01', 1000), rate('ana', '2026-01-02', 2000)];
    const payments: Array<[string, number]> = [['2026-01-05', 7], ['2026-01-03', 11]];
    const result = report('2026-01', sessions, [followup(30, payments)], rates);
    expect(report('2026-01', [...sessions].reverse(), [followup(30, [...payments].reverse())], [...rates].reverse())).toEqual(result);
    expect(result.lines.map((line) => line.attendanceId)).toEqual(['c', 'a', 'b']);
  });

  it('recusa percentual fora de 0 a 10000 e data de início repetida', () => {
    for (const basisPoints of [-1, 10001, 12.5, Number.NaN]) expect(() => report('2026-01', [], [], [rate('ana', '2026-01-01', basisPoints)])).toThrow(RangeError);
    expect(() => report('2026-01', [], [], [rate('ana', '2026-01-01', 1), rate('ana', '2026-01-01', 2)])).toThrow('mesma data');
  });
});
