// Textos e contas do financeiro da clínica: mês civil, comparação com o mês anterior e percentual de repasse.
import { currency } from '@/lib/format';
import type { FinanceReport } from '@/lib/schemas';

/** O fuso em que a API fecha o dia da clínica (padrão de `CLINIC_TIME_ZONE`): só escolhe o mês e a data iniciais da tela. */
export const CLINIC_TIME_ZONE = 'America/Sao_Paulo';
export const MONTH_PATTERN = /^20\d{2}-(0[1-9]|1[0-2])$/;

/** Hoje, AAAA-MM-DD, no fuso da clínica. */
export const clinicToday = (now = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: CLINIC_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
export const clinicMonth = (now = new Date()) => clinicToday(now).slice(0, 7);

export function shiftMonth(month: string, delta: number) {
  const [year, number] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(year, number - 1 + delta, 1)).toISOString().slice(0, 7);
}

const format = (date: string, options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('pt-BR', { ...options, timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`));
/** `dezembro de 2026`. */
export const monthName = (month: string) => format(`${month}-01`, { month: 'long', year: 'numeric' });
/** `dezembro`, ou `dezembro de 2025` quando o ano não é o de `reference`. */
export const monthNameFrom = (month: string, reference: string) => month.slice(0, 4) === reference.slice(0, 4) ? format(`${month}-01`, { month: 'long' }) : monthName(month);
/** `dez`. */
export const monthAbbreviation = (month: string) => format(`${month}-01`, { month: 'short' }).replace('.', '');
/** `12/12/2026`. */
export const civil = (date: string) => date.split('-').reverse().join('/');
/** `12 de dezembro de 2026`. */
export const longDate = (date: string) => format(date, { day: 'numeric', month: 'long', year: 'numeric' });
export const capitalize = (text: string) => text.charAt(0).toLocaleUpperCase('pt-BR') + text.slice(1);
export const dayAfter = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
export const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
export const count = (amount: number, one: string, many: string) => `${amount} ${amount === 1 ? one : many}`;

type Period = FinanceReport['periods']['current'];
type Variation = FinanceReport['comparison']['received'];

/** `1 a 23 de novembro`, do primeiro dia do mês até `to`. */
export function periodName({ to }: Period, reference: string) {
  const day = Number(to.slice(8)), month = monthNameFrom(to.slice(0, 7), reference);
  return day === 1 ? `1º de ${month}` : `1 a ${day} de ${month}`;
}

/** Com o quê o mês está sendo comparado, em uma frase. */
export function comparisonBasis({ month, periods }: Pick<FinanceReport, 'month' | 'periods'>) {
  if (periods.inProgress) return `${capitalize(monthNameFrom(month, month))} ainda não terminou: a comparação é de ${periodName(periods.current, month)} com ${periodName(periods.previous, month)}.`;
  return `Comparação com ${monthNameFrom(periods.previous.from.slice(0, 7), month)}, mês inteiro.`;
}

const nothingBefore = { received: 'não houve recebimento', expenses: 'não houve despesa paga', balance: 'o saldo foi zero' } as const;
const percentText = (percent: number) => `${new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 1 }).format(Math.abs(percent))}%`;

/** A variação como se fala. Sem percentual quando a base é zero, negativa ou pequena demais para ele dizer algo. */
export function variationText(measure: keyof typeof nothingBefore, { changeCents, previousCents, percent }: Variation, { month, periods }: Pick<FinanceReport, 'month' | 'periods'>) {
  const previous = monthNameFrom(periods.previous.from.slice(0, 7), month);
  const when = periods.inProgress ? `no mesmo trecho de ${previous}` : `em ${previous}`;
  if (previousCents === 0 && changeCents === 0) return `Também ${nothingBefore[measure]} ${when}.`;
  if (changeCents === 0) return `O mesmo que ${when}.`;
  const change = `${currency(Math.abs(changeCents))} a ${changeCents > 0 ? 'mais' : 'menos'}`;
  if (previousCents === 0) return `${change}: ${nothingBefore[measure]} ${when}.`;
  if (previousCents < 0) return `${change} que ${when}, quando o saldo foi ${currency(previousCents)}.`;
  return `${change} que ${when}${percent !== null && Math.abs(percent) < 1000 ? ` (${percentText(percent)})` : ''}.`;
}

/** Percentual digitado (`37,5`, `40%`) em pontos-base, sem ponto flutuante; `null` se não for de 0 a 100 com até 2 casas. */
export function parsePercent(value: string): number | null {
  const match = /^(\d{1,3})(?:[.,](\d{1,2}))?$/.exec(value.replace(/\s/g, '').replace(/%$/, ''));
  if (!match) return null;
  const basisPoints = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
  return basisPoints <= 10_000 ? basisPoints : null;
}
/** Pontos-base como texto de campo: `3750` vira `37,5`. */
export function percentInput(basisPoints: number) {
  const decimals = String(basisPoints % 100).padStart(2, '0').replace(/0+$/, '');
  return `${Math.floor(basisPoints / 100)}${decimals && `,${decimals}`}`;
}
export const formatPercent = (basisPoints: number) => `${percentInput(basisPoints)}%`;

export type Rate = { startsOn: string; basisPoints: number };
/** O percentual que vale num dia: o de início mais recente até ele. */
export const rateOn = (rates: readonly Rate[], date: string) => rates.filter((rate) => rate.startsOn <= date).sort((a, b) => b.startsOn.localeCompare(a.startsOn))[0];

export const expenseCategories = {
  rent: 'Aluguel', supplies: 'Materiais', staff: 'Equipe', equipment: 'Equipamentos', marketing: 'Marketing', taxes: 'Impostos', services: 'Serviços', other: 'Outros',
} as const;
/** Na ordem em que aparecem para escolher. */
export const paymentMethods: Record<string, string> = { pix: 'Pix', cash: 'Dinheiro', debit_card: 'Cartão de débito', credit_card: 'Cartão de crédito' };
/** `Cartão de crédito em 3 parcelas`. */
export const paymentMethodText = (method: string, installments?: number | null) =>
  `${paymentMethods[method] ?? method}${installments && installments > 1 ? ` em ${installments} parcelas` : ''}`;
