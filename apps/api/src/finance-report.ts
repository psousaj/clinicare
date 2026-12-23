// Relatório mensal (spec 2.0, bloco E), por mês civil no fuso da clínica. Cálculo puro: o "agora" vem de quem chama.
import { civilDateOf } from './civil-date';

/** Intervalo de datas civis AAAA-MM-DD, com as duas pontas incluídas. */
export type CivilPeriod = { from: string; to: string };
export type MonthPeriods = { current: CivilPeriod; previous: CivilPeriod; inProgress: boolean };

export type ReportPayment = { receivedAt: Date; amountCents: number; deletedAt?: Date | null };
/** `paidOn` é a data civil do pagamento da despesa; null enquanto não foi paga. */
export type ReportExpense = { paidOn: string | null; amountCents: number; deletedAt?: Date | null };

export type MonthTotals = { receivedCents: number; expensesCents: number; balanceCents: number };
export type Variation = { currentCents: number; previousCents: number; changeCents: number; percent: number | null };
export type FinanceReport = MonthTotals & {
  month: string;
  periods: MonthPeriods;
  comparison: { received: Variation; expenses: Variation; balance: Variation };
  series: Array<MonthTotals & { month: string }>;
};

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const HOUR = 3_600_000;

function shiftMonth(month: string, delta: number) {
  if (!MONTH.test(month)) throw Object.assign(new Error('Mês inválido: use AAAA-MM.'), { status: 400 });
  const [year, number] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(year, number - 1 + delta, 1)).toISOString().slice(0, 7);
}

const wholeMonth = (month: string): CivilPeriod => ({
  from: `${month}-01`,
  to: new Date(Date.parse(`${shiftMonth(month, 1)}-01T00:00:00Z`) - 24 * HOUR).toISOString().slice(0, 10),
});

// Primeiro instante do mês no fuso da clínica. Busca pelo dia civil em vez de somar um deslocamento fixo,
// porque o horário de verão muda o deslocamento e pode até pular a meia-noite.
function monthStart(month: string) {
  const first = `${month}-01`;
  const utcMidnight = Date.parse(`${first}T00:00:00Z`);
  let before = utcMidnight - 36 * HOUR;
  let after = utcMidnight + 36 * HOUR;
  while (after - before > 1) {
    const middle = Math.floor((before + after) / 2);
    if (civilDateOf(new Date(middle)) < first) before = middle;
    else after = middle;
  }
  return new Date(after);
}

/** Instantes do mês para consulta ao banco: `start` incluído, `end` excluído. */
export function monthBoundsUtc(month: string) {
  const next = shiftMonth(month, 1);
  return { start: monthStart(month), end: monthStart(next) };
}

/** Os 12 meses que terminam no mês pedido: é o que o relatório precisa ler. */
export function seriesBoundsUtc(month: string) {
  return { start: monthBoundsUtc(shiftMonth(month, -11)).start, end: monthBoundsUtc(month).end };
}

/** O mês corrente é comparado até hoje com os mesmos dias do anterior (até onde ele for); os demais, inteiros. */
export function monthPeriods(month: string, now: Date): MonthPeriods {
  const previousMonth = shiftMonth(month, -1);
  const today = civilDateOf(now);
  const current = wholeMonth(month);
  const previous = wholeMonth(previousMonth);
  const inProgress = today.slice(0, 7) === month;
  if (!inProgress) return { current, previous, inProgress };
  const sameDay = `${previousMonth}-${today.slice(8)}`;
  return { current: { ...current, to: today }, previous: { ...previous, to: sameDay < previous.to ? sameDay : previous.to }, inProgress };
}

// Base zero não tem percentual. O módulo da base mantém o sinal da variação quando a sobra anterior é negativa.
function variation(currentCents: number, previousCents: number): Variation {
  const changeCents = currentCents - previousCents;
  const percent = previousCents === 0 ? null : Math.round((changeCents * 1000) / Math.abs(previousCents)) / 10;
  return { currentCents, previousCents, changeCents, percent };
}

export function buildFinanceReport(input: { month: string; now: Date; payments: readonly ReportPayment[]; expenses: readonly ReportExpense[] }): FinanceReport {
  const { month, now } = input;
  const periods = monthPeriods(month, now);
  const received = input.payments.filter((payment) => !payment.deletedAt)
    .map((payment) => ({ date: civilDateOf(payment.receivedAt), cents: payment.amountCents }));
  const paid = input.expenses.flatMap((expense) => (expense.deletedAt || !expense.paidOn ? [] : [{ date: expense.paidOn, cents: expense.amountCents }]));

  const sum = (rows: typeof received, { from, to }: CivilPeriod) => rows.reduce((total, row) => (row.date >= from && row.date <= to ? total + row.cents : total), 0);
  const totals = (period: CivilPeriod): MonthTotals => {
    const receivedCents = sum(received, period);
    const expensesCents = sum(paid, period);
    return { receivedCents, expensesCents, balanceCents: receivedCents - expensesCents };
  };

  // Cartões e série usam o mês inteiro; só a comparação recorta os dias.
  const series = Array.from({ length: 12 }, (_, index) => shiftMonth(month, index - 11)).map((key) => ({ month: key, ...totals(wholeMonth(key)) }));
  const { month: _, ...selected } = series[11]!;
  const current = totals(periods.current);
  const previous = totals(periods.previous);

  return {
    month,
    periods,
    ...selected,
    comparison: {
      received: variation(current.receivedCents, previous.receivedCents),
      expenses: variation(current.expensesCents, previous.expensesCents),
      balance: variation(current.balanceCents, previous.balanceCents),
    },
    series,
  };
}
