/**
 * Vencimentos (spec 2.1 D, ADR 0021). Cálculo puro, o único usado por quem lê: lista, a receber, radar, painel e
 * exportação. A situação é calculada a cada leitura, nunca gravada.
 */
import { invalidInput, requireCivilDate } from './finance-input';

export const MAX_INSTALLMENTS = 24;

export type ScheduledInstallment = { position: number; dueOn: string; amountCents: number };
/** `void`: o preço atual do acompanhamento já não alcança a parcela, ou ele foi cancelado. Não há o que cobrar. */
export type InstallmentStatus = 'paid' | 'overdue' | 'upcoming' | 'void';
export type SettledInstallment = ScheduledInstallment & { openCents: number; status: InstallmentStatus };

/** O saldo em aberto repartido: `overdueCents + upcomingCents + undatedCents` é sempre `outstandingCents`. */
export type ReceivableParts = { outstandingCents: number; overdueCents: number; upcomingCents: number; undatedCents: number };
export type Settlement = ReceivableParts & {
  /** Vencimento mais antigo em aberto entre os atrasados. */
  overdueSince: string | null;
  /** Próximo vencimento em aberto, de hoje em diante. */
  nextDueOn: string | null;
  installments: SettledInstallment[];
};

export type SettlementInput = {
  priceCents: number;
  /** Soma dos pagamentos não excluídos. */
  paidCents: number;
  cancelled?: boolean;
  installments: readonly ScheduledInstallment[];
  /** Dia civil da clínica, AAAA-MM-DD. */
  today: string;
};

const earliest = (dates: string[]) => dates.reduce<string | null>((first, date) => (first === null || date < first ? date : first), null);

/**
 * Os pagamentos quitam da parcela mais antiga para a mais nova. Cada parcela ocupa a faixa do seu acumulado, e o que
 * está aberto é a parte dela acima do recebido e até o preço atual. Assim o preço que cai encolhe as últimas, e o que
 * passa do cronograma (preço que subiu, ou sem parcelas) fica sem vencimento.
 */
export function settle({ priceCents, paidCents, cancelled = false, installments, today }: SettlementInput): Settlement {
  const price = cancelled ? 0 : priceCents;
  let scheduled = 0;
  const settled = [...installments].sort((one, other) => one.position - other.position).map(({ position, dueOn, amountCents }): SettledInstallment => {
    const before = scheduled;
    scheduled += amountCents;
    const openCents = Math.max(0, Math.min(scheduled, price) - Math.max(before, paidCents));
    const status = openCents ? (dueOn < today ? 'overdue' : 'upcoming') : before >= price ? 'void' : 'paid';
    return { position, dueOn, amountCents, openCents, status };
  });
  const of = (status: InstallmentStatus) => settled.filter((item) => item.status === status);
  const sum = (items: SettledInstallment[]) => items.reduce((total, item) => total + item.openCents, 0);
  const outstandingCents = Math.max(0, price - paidCents);
  const overdueCents = sum(of('overdue'));
  const upcomingCents = sum(of('upcoming'));
  return {
    outstandingCents, overdueCents, upcomingCents, undatedCents: outstandingCents - overdueCents - upcomingCents,
    overdueSince: earliest(of('overdue').map((item) => item.dueOn)),
    nextDueOn: earliest(of('upcoming').map((item) => item.dueOn)),
    installments: settled,
  };
}

const invalid = (message: string) => invalidInput(message, 'INSTALLMENTS_INVALID');

/**
 * O cronograma que vai ser gravado, em ordem de vencimento. Vazio remove; fora isso, de 1 a 24 parcelas cuja soma é o
 * preço atual.
 */
export function requireSchedule(value: unknown, priceCents: number): ScheduledInstallment[] {
  if (!Array.isArray(value)) throw invalid('Informe as parcelas.');
  if (value.length > MAX_INSTALLMENTS) throw invalid(`Use até ${MAX_INSTALLMENTS} parcelas.`);
  const items = value.map((item: unknown) => {
    const { dueOn, amountCents } = (item ?? {}) as { dueOn?: unknown; amountCents?: unknown };
    if (!Number.isSafeInteger(amountCents) || (amountCents as number) <= 0) throw invalid('Cada parcela precisa de um valor maior que zero.');
    return { dueOn: requireCivilDate(dueOn, 'Data de vencimento'), amountCents: amountCents as number };
  });
  if (items.length && items.reduce((total, item) => total + item.amountCents, 0) !== priceCents) {
    throw invalidInput('A soma das parcelas precisa ser igual ao valor do acompanhamento.', 'INSTALLMENTS_SUM_MISMATCH');
  }
  // A ordem de quitação é a do vencimento; no empate, a informada.
  return items.sort((one, other) => one.dueOn.localeCompare(other.dueOn)).map((item, index) => ({ position: index + 1, ...item }));
}

/** O mesmo dia, meses depois; no mês mais curto, o último dia dele. */
function addMonths(date: string, months: number) {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  const lastDay = new Date(Date.UTC(year, month + months, 0)).getUTCDate();
  return new Date(Date.UTC(year, month - 1 + months, Math.min(day, lastDay))).toISOString().slice(0, 10);
}

/** Parcelas mensais iguais a partir da primeira data; os centavos que sobram vão para a última. */
export function splitInstallments(totalCents: number, count: number, firstDueOn: string) {
  const first = requireCivilDate(firstDueOn, 'Data de vencimento');
  if (!Number.isSafeInteger(count) || count < 1 || count > MAX_INSTALLMENTS) throw invalid(`Use de 1 a ${MAX_INSTALLMENTS} parcelas.`);
  if (!Number.isSafeInteger(totalCents) || totalCents < count) throw invalid('O valor é pequeno demais para essa quantidade de parcelas.');
  const share = Math.floor(totalCents / count);
  return Array.from({ length: count }, (_, index) => ({
    dueOn: addMonths(first, index),
    amountCents: index === count - 1 ? totalCents - share * (count - 1) : share,
  }));
}
