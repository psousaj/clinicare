import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { buildFinanceReport, monthBoundsUtc, monthPeriods, seriesBoundsUtc, type ReportExpense, type ReportPayment } from './finance-report';

const configured = process.env.CLINIC_TIME_ZONE;
beforeEach(() => { process.env.CLINIC_TIME_ZONE = 'America/Sao_Paulo'; });
afterEach(() => {
  if (configured === undefined) delete process.env.CLINIC_TIME_ZONE;
  else process.env.CLINIC_TIME_ZONE = configured;
});

const noon = (date: string) => new Date(`${date}T12:00:00-03:00`);
const payment = (receivedAt: string | Date, amountCents: number): ReportPayment => ({ receivedAt: typeof receivedAt === 'string' ? noon(receivedAt) : receivedAt, amountCents });
const expense = (paidOn: string | null, amountCents: number): ReportExpense => ({ paidOn, amountCents });
const period = (from: string, to: string) => ({ from, to });
const bounds = (month: string) => { const { start, end } = monthBoundsUtc(month); return [start.toISOString(), end.toISOString()]; };

describe('períodos de comparação', () => {
  it('compara o mês corrente até hoje com os mesmos dias do anterior', () => {
    expect(monthPeriods('2026-12', noon('2026-12-23'))).toEqual({ current: period('2026-12-01', '2026-12-23'), previous: period('2026-11-01', '2026-11-23'), inProgress: true });
  });

  it('para no último dia que o mês anterior tiver', () => {
    expect(monthPeriods('2026-03', noon('2026-03-31')).previous).toEqual(period('2026-02-01', '2026-02-28'));
    expect(monthPeriods('2028-03', noon('2028-03-31')).previous).toEqual(period('2028-02-01', '2028-02-29'));
    expect(monthPeriods('2028-03', noon('2028-03-29')).previous).toEqual(period('2028-02-01', '2028-02-29'));
    expect(monthPeriods('2026-02', noon('2026-02-28')).previous).toEqual(period('2026-01-01', '2026-01-28'));
  });

  it('compara mês fechado inteiro, e janeiro com o dezembro anterior', () => {
    expect(monthPeriods('2026-02', noon('2026-12-23'))).toEqual({ current: period('2026-02-01', '2026-02-28'), previous: period('2026-01-01', '2026-01-31'), inProgress: false });
    expect(monthPeriods('2027-01', noon('2027-01-10')).previous).toEqual(period('2026-12-01', '2026-12-10'));
    expect(monthPeriods('2027-01', noon('2027-05-01')).previous).toEqual(period('2026-12-01', '2026-12-31'));
  });

  it('decide o dia de hoje no fuso da clínica, não em UTC', () => {
    // 01/01/2027 às 02:00 UTC ainda é 31/12/2026 às 23:00 na clínica.
    expect(monthPeriods('2026-12', new Date('2027-01-01T02:00:00Z'))).toMatchObject({ inProgress: true, current: { to: '2026-12-31' } });
  });

  it('recusa mês fora do formato', () => {
    for (const month of ['2026-13', '2026-00', '2026-1', '26-01', '2026-01-01', '']) {
      expect(() => monthPeriods(month, noon('2026-01-01'))).toThrow('AAAA-MM');
      expect(() => monthBoundsUtc(month)).toThrow('AAAA-MM');
    }
  });
});

describe('limites do mês em UTC', () => {
  it('usa a meia-noite da clínica como intervalo semiaberto', () => {
    expect(bounds('2026-12')).toEqual(['2026-12-01T03:00:00.000Z', '2027-01-01T03:00:00.000Z']);
  });

  it('acompanha o horário de verão', () => {
    process.env.CLINIC_TIME_ZONE = 'America/New_York';
    expect(bounds('2026-03')).toEqual(['2026-03-01T05:00:00.000Z', '2026-04-01T04:00:00.000Z']);
    expect(bounds('2026-11')).toEqual(['2026-11-01T04:00:00.000Z', '2026-12-01T05:00:00.000Z']);
  });

  it('começa o mês no primeiro instante existente quando o relógio pula a meia-noite', () => {
    // Paraguai, 1º/10/2017: das 00:00 foi direto para a 01:00.
    process.env.CLINIC_TIME_ZONE = 'America/Asuncion';
    expect(bounds('2017-10')[0]).toBe('2017-10-01T04:00:00.000Z');
  });

  it('funciona a leste de Greenwich e em deslocamento quebrado', () => {
    process.env.CLINIC_TIME_ZONE = 'Pacific/Kiritimati';
    expect(bounds('2026-12')[0]).toBe('2026-11-30T10:00:00.000Z');
    process.env.CLINIC_TIME_ZONE = 'Asia/Kathmandu';
    expect(bounds('2026-12')[0]).toBe('2026-11-30T18:15:00.000Z');
  });

  it('cobre os 12 meses da série', () => {
    const { start, end } = seriesBoundsUtc('2026-12');
    expect([start.toISOString(), end.toISOString()]).toEqual(['2026-01-01T03:00:00.000Z', '2027-01-01T03:00:00.000Z']);
  });
});

describe('relatório', () => {
  const build = (month: string, now: string, payments: ReportPayment[] = [], expenses: ReportExpense[] = []) => buildFinanceReport({ month, now: noon(now), payments, expenses });

  it('põe o pagamento das 23h30 do dia 31 no mês certo', () => {
    const late = new Date('2027-01-01T02:30:00Z');
    expect(build('2026-12', '2027-02-10', [payment(late, 500)]).receivedCents).toBe(500);
    expect(build('2027-01', '2027-02-10', [payment(late, 500)]).receivedCents).toBe(0);
    const { start, end } = monthBoundsUtc('2026-12');
    expect(late >= start && late < end).toBe(true);
  });

  it('soma recebido e despesas pagas, sem excluídos nem não pagas, e a sobra pode ser negativa', () => {
    const report = build('2026-12', '2027-01-05',
      [payment('2026-12-10', 1000), { ...payment('2026-12-11', 9999), deletedAt: noon('2026-12-12') }],
      [expense('2026-12-05', 2500), expense(null, 7000), { ...expense('2026-12-06', 8000), deletedAt: noon('2026-12-07') }]);
    expect(report).toMatchObject({ month: '2026-12', receivedCents: 1000, expensesCents: 2500, balanceCents: -1500 });
  });

  it('compara os dias equivalentes no mês corrente, sem mudar o total do mês', () => {
    const report = build('2026-12', '2026-12-10',
      [payment('2026-12-10', 1500), payment('2026-12-20', 100), payment('2026-11-10', 1000), payment('2026-11-11', 5000)],
      [expense('2026-12-01', 300), expense('2026-11-30', 400)]);
    expect(report.receivedCents).toBe(1600);
    expect(report.comparison).toEqual({
      received: { currentCents: 1500, previousCents: 1000, changeCents: 500, percent: 50 },
      expenses: { currentCents: 300, previousCents: 0, changeCents: 300, percent: null },
      balance: { currentCents: 1200, previousCents: 1000, changeCents: 200, percent: 20 },
    });
  });

  it('compara mês fechado inteiro, com percentual de uma casa e null sobre base zero', () => {
    const report = build('2026-11', '2026-12-23', [payment('2026-11-30', 200), payment('2026-10-31', 300)]);
    expect(report.comparison.received).toEqual({ currentCents: 200, previousCents: 300, changeCents: -100, percent: -33.3 });
    expect(report.comparison.expenses).toEqual({ currentCents: 0, previousCents: 0, changeCents: 0, percent: null });
  });

  it('mantém o sinal da variação quando a sobra anterior é negativa', () => {
    const report = build('2026-11', '2026-12-23', [], [expense('2026-10-10', 100), expense('2026-11-10', 50)]);
    expect(report.comparison.balance).toEqual({ currentCents: -50, previousCents: -100, changeCents: 50, percent: 50 });
  });

  it('monta 12 meses sem buracos, terminando no mês pedido', () => {
    const report = build('2026-02', '2026-12-23',
      [payment('2025-02-28', 111), payment('2025-03-01', 222), payment('2026-02-01', 333), payment('2026-03-01', 444)],
      [expense('2025-07-15', 50)]);
    expect(report.series.map((row) => row.month)).toEqual(['2025-03', '2025-04', '2025-05', '2025-06', '2025-07', '2025-08', '2025-09', '2025-10', '2025-11', '2025-12', '2026-01', '2026-02']);
    expect(report.series[0]).toEqual({ month: '2025-03', receivedCents: 222, expensesCents: 0, balanceCents: 222 });
    expect(report.series[4]).toEqual({ month: '2025-07', receivedCents: 0, expensesCents: 50, balanceCents: -50 });
    expect(report.series[1]).toEqual({ month: '2025-04', receivedCents: 0, expensesCents: 0, balanceCents: 0 });
    expect(report.series.at(-1)).toEqual({ month: '2026-02', receivedCents: 333, expensesCents: 0, balanceCents: 333 });
    expect(report.receivedCents).toBe(333);
  });
});
