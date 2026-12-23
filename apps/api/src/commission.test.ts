import { describe, expect, it } from 'bun:test';
import { commissionReport, type CommissionAttendance, type CommissionRate } from './commission';

const done = (id: string, performedByUserId: string | null, date: string, valueCents: number | null): CommissionAttendance => ({ id, performedByUserId, date, valueCents });
const rate = (userId: string, startsOn: string, basisPoints: number): CommissionRate => ({ userId, startsOn, basisPoints });

describe('repasse', () => {
  it('arredonda por sessão, meio centavo para cima, e a soma das linhas bate com o total', () => {
    const report = commissionReport([done('1', 'ana', '2026-12-01', 101), done('2', 'ana', '2026-12-02', 101), done('3', 'ana', '2026-12-03', 101)], [rate('ana', '2026-01-01', 5000)]);
    // 50,5 → 51 em cada sessão: 153, e não 152 (50% de 303).
    expect(report.lines.map((line) => line.commissionCents)).toEqual([51, 51, 51]);
    expect(report.totals).toEqual([{ userId: 'ana', attendances: 3, withoutValue: 0, valueCents: 303, commissionCents: 153 }]);
  });

  it('desce abaixo de meio centavo e aceita 0 e 10000 pontos-base', () => {
    const report = commissionReport(
      [done('1', 'ana', '2026-12-01', 4999), done('2', 'bia', '2026-12-01', 12345), done('3', 'caio', '2026-12-01', 12345)],
      [rate('ana', '2026-01-01', 1), rate('bia', '2026-01-01', 0), rate('caio', '2026-01-01', 10000)],
    );
    expect(report.lines.map((line) => line.commissionCents)).toEqual([0, 0, 12345]);
    expect(report.withoutRate).toEqual([]);
  });

  it('usa o percentual de início mais recente até o dia do atendimento, mesmo dentro do mês', () => {
    const rates = [rate('ana', '2026-12-15', 4000), rate('ana', '2026-12-01', 3000)];
    const report = commissionReport([done('3', 'ana', '2026-12-16', 1000), done('1', 'ana', '2026-12-14', 1000), done('2', 'ana', '2026-12-15', 1000), done('0', 'ana', '2026-11-30', 1000)], rates);
    expect(report.lines.map((line) => [line.date, line.basisPoints, line.commissionCents])).toEqual([
      ['2026-11-30', null, null], ['2026-12-14', 3000, 300], ['2026-12-15', 4000, 400], ['2026-12-16', 4000, 400],
    ]);
    expect(report.totals).toEqual([{ userId: 'ana', attendances: 3, withoutValue: 0, valueCents: 3000, commissionCents: 1100 }]);
    expect(report.withoutRate).toEqual([{ userId: 'ana', attendances: 1, withoutValue: 0, valueCents: 1000 }]);
  });

  it('separa sem profissional e sem percentual, e conta sem somar o atendimento sem valor', () => {
    const report = commissionReport(
      [done('1', null, '2026-12-01', 500), done('2', null, '2026-12-01', null), done('3', 'bia', '2026-12-01', 700), done('4', 'ana', '2026-12-01', null), done('5', 'ana', '2026-12-02', 1000)],
      [rate('ana', '2026-01-01', 2500)],
    );
    expect(report.withoutProfessional).toEqual({ attendances: 2, withoutValue: 1, valueCents: 500 });
    expect(report.withoutRate).toEqual([{ userId: 'bia', attendances: 1, withoutValue: 0, valueCents: 700 }]);
    expect(report.totals).toEqual([{ userId: 'ana', attendances: 2, withoutValue: 1, valueCents: 1000, commissionCents: 250 }]);
    expect(report.lines).toHaveLength(5);
    expect(report.lines.find((line) => line.attendanceId === '4')).toMatchObject({ valueCents: null, basisPoints: 2500, commissionCents: null });
    expect(report.lines.reduce((sum, line) => sum + (line.commissionCents ?? 0), 0)).toBe(report.totals.reduce((sum, row) => sum + row.commissionCents, 0));
  });

  it('não depende da ordem de entrada', () => {
    const attendances = [done('b', 'bia', '2026-12-02', 10), done('a', 'ana', '2026-12-02', 10), done('c', 'ana', '2026-12-01', 10)];
    const rates = [rate('ana', '2026-01-01', 1000), rate('bia', '2026-01-01', 1000), rate('ana', '2026-12-02', 2000)];
    expect(commissionReport([...attendances].reverse(), [...rates].reverse())).toEqual(commissionReport(attendances, rates));
    expect(commissionReport(attendances, rates).lines.map((line) => line.attendanceId)).toEqual(['c', 'a', 'b']);
  });

  it('recusa percentual fora de 0 a 10000 e data de início repetida', () => {
    for (const basisPoints of [-1, 10001, 12.5, Number.NaN]) expect(() => commissionReport([], [rate('ana', '2026-01-01', basisPoints)])).toThrow(RangeError);
    expect(() => commissionReport([], [rate('ana', '2026-01-01', 1), rate('ana', '2026-01-01', 2)])).toThrow('mesma data');
  });
});
