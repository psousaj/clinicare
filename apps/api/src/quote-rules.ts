/**
 * Regras do orçamento (spec 2.1 B, ADR 0024) que não dependem do banco: entradas, totais, parcelas e prazos. O rateio
 * do desconto entre os itens é o do repasse (`itemShares`).
 */
import { civilDateOf, nextCivilDate } from './civil-date';
import { invalidInput, requireCivilDate } from './finance-input';
import { MAX_INSTALLMENTS, splitInstallments } from './installments';
import { isUuid } from './patients';

export const QUOTE_MAX_PROCEDURES = 20;
const MAX_SESSIONS = 999;
const MAX_CENTS = 2_147_483_647;
const MAX_VALID_DAYS = 365;
/** Depois do aceite, o link continua visível por estes dias. */
export const ACCEPTED_LINK_DAYS = 30;

export type OfferInput =
  | { kind: 'combo'; offerId: string }
  | { kind: 'plan'; offerId: string }
  | { kind: 'procedures'; items: Array<{ procedureId: string; sessions: number }> };

export type PaymentPlan = { count: number; firstDueOn: string | null; installments: Array<{ dueOn: string; amountCents: number }> };

export const quoteInvalid = (message: string) => invalidInput(message, 'QUOTE_INVALID');

const object = (value: unknown, message: string) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw quoteInvalid(message);
  return value as Record<string, unknown>;
};

function cents(value: unknown, label: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0 || (value as number) > MAX_CENTS) throw quoteInvalid(`${label}: informe um valor em centavos.`);
  return value as number;
}

function civil(value: unknown, label: string) {
  try {
    return requireCivilDate(value, label);
  } catch {
    throw quoteInvalid(`${label} inválida: use AAAA-MM-DD.`);
  }
}

const uuid = (value: unknown, label: string) => {
  if (typeof value !== 'string' || !isUuid(value)) throw quoteInvalid(`${label} inválido.`);
  return value;
};

export function requireOffer(value: unknown): OfferInput {
  const offer = object(value, 'Informe o que está sendo orçado.');
  if (offer.kind === 'combo') return { kind: 'combo', offerId: uuid(offer.comboId, 'Combo') };
  if (offer.kind === 'plan') return { kind: 'plan', offerId: uuid(offer.planId, 'Plano') };
  if (offer.kind !== 'procedures') throw quoteInvalid('Escolha um combo, um plano ou procedimentos.');
  if (!Array.isArray(offer.items) || !offer.items.length || offer.items.length > QUOTE_MAX_PROCEDURES) {
    throw quoteInvalid(`Escolha de 1 a ${QUOTE_MAX_PROCEDURES} procedimentos.`);
  }
  const items = offer.items.map((entry: unknown) => {
    const item = object(entry, 'Procedimento inválido.');
    if (!Number.isInteger(item.sessions) || (item.sessions as number) < 1 || (item.sessions as number) > MAX_SESSIONS) {
      throw quoteInvalid(`Informe de 1 a ${MAX_SESSIONS} sessões.`);
    }
    return { procedureId: uuid(item.procedureId, 'Procedimento'), sessions: item.sessions as number };
  });
  if (new Set(items.map((item) => item.procedureId)).size !== items.length) throw quoteInvalid('O mesmo procedimento foi informado duas vezes.');
  return { kind: 'procedures', items };
}

export function addDays(date: string, days: number) {
  let result = date;
  for (let day = 0; day < days; day++) result = nextCivilDate(result);
  return result;
}

/** A vigência do combo: o formulário do catálogo grava só o dia, como meia-noite UTC; um instante vale o dia da clínica. */
export function catalogDay(instant: Date) {
  const iso = instant.toISOString();
  return iso.endsWith('T00:00:00.000Z') ? iso.slice(0, 10) : civilDateOf(instant);
}

/** Combo fora da vigência no dia civil `today`: ainda não começou ou já terminou. O dia do fim ainda vale. */
export function comboOutOfValidity({ validFrom, validUntil }: { validFrom?: Date | null; validUntil?: Date | null }, today: string) {
  return (!!validFrom && catalogDay(validFrom) > today) || (!!validUntil && catalogDay(validUntil) < today);
}

export function requireValidUntil(value: unknown, today: string) {
  const date = civil(value, 'Validade');
  if (date < today) throw quoteInvalid('A validade não pode estar no passado.');
  if (date > addDays(today, MAX_VALID_DAYS)) throw quoteInvalid(`Use uma validade de até ${MAX_VALID_DAYS} dias.`);
  return date;
}

/**
 * Total = subtotal − desconto, maior que zero. Entrada + parcelas = total: a entrada ocupa uma das 24 do cronograma do
 * acompanhamento, e os centavos que sobram da divisão vão para a última parcela.
 */
export function quoteAmounts(subtotalCents: number, input: { discountCents?: unknown; depositCents?: unknown; installments?: unknown }, validUntil: string) {
  if (subtotalCents > MAX_CENTS) throw quoteInvalid('O valor do orçamento passa do limite.');
  const discountCents = cents(input.discountCents ?? 0, 'Desconto');
  const totalCents = subtotalCents - discountCents;
  if (totalCents <= 0) throw quoteInvalid('O total precisa ser maior que zero.');
  const depositCents = cents(input.depositCents ?? 0, 'Entrada');
  if (depositCents > totalCents) throw quoteInvalid('A entrada não pode passar do total.');

  const remainder = totalCents - depositCents;
  const plan = input.installments == null ? {} : object(input.installments, 'Parcelas inválidas.');
  const count = plan.count ?? 0;
  if (!remainder) {
    if (count !== 0) throw quoteInvalid('A entrada já cobre o total: não há parcelas.');
    return { discountCents, totalCents, depositCents, paymentPlan: { count: 0, firstDueOn: null, installments: [] } as PaymentPlan };
  }
  const limit = MAX_INSTALLMENTS - (depositCents ? 1 : 0);
  if (!Number.isInteger(count) || (count as number) < 1 || (count as number) > limit) throw quoteInvalid(`Informe de 1 a ${limit} parcelas.`);
  if ((count as number) > remainder) throw quoteInvalid('O valor é pequeno demais para essa quantidade de parcelas.');
  const firstDueOn = civil(plan.firstDueOn, 'Data da primeira parcela');
  // O aceite pode chegar até o último dia da validade, e a parcela não pode nascer vencida.
  if (firstDueOn < validUntil) throw quoteInvalid('A primeira parcela não pode vencer antes da validade do orçamento.');
  return {
    discountCents, totalCents, depositCents,
    paymentPlan: { count: count as number, firstDueOn, installments: splitInstallments(remainder, count as number, firstDueOn) } as PaymentPlan,
  };
}

/** O cronograma do acompanhamento: a entrada, devida no dia do aceite (ADR 0024), e as parcelas, nenhuma antes dela. */
export function followupSchedule(depositCents: number, plan: PaymentPlan, acceptedOn: string) {
  return [
    ...(depositCents ? [{ dueOn: acceptedOn, amountCents: depositCents }] : []),
    ...plan.installments.map((item) => (item.dueOn < acceptedOn ? { ...item, dueOn: acceptedOn } : item)),
  ];
}
