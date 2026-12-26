// A receber com vencimento (ADR 0021): o cronograma combinado com o paciente e a lista de quem deve, por situação.
import { infiniteQueryOptions } from '@tanstack/react-query';
import { z } from 'zod';
import { api } from '@/lib/api';
import { civil, count } from '@/lib/finance';
import { currency } from '@/lib/format';
import { followupBalance } from '@/lib/payments';
import { keys, paymentRefresh, useApiMutation } from '@/lib/queries';
import { followupSchema, installmentSchema, receivableSchema, type Followup, type Installment } from '@/lib/schemas';

export const MAX_INSTALLMENTS = 24;

export const receivableViews = ['overdue', 'upcoming', 'undated'] as const;
export type ReceivableView = (typeof receivableViews)[number];

const receivablesSchema = z.looseObject({
  status: z.enum(receivableViews),
  /** Dia civil da clínica. */
  today: z.string(),
  nextCursor: z.string().nullable(),
  items: z.array(z.looseObject({
    patient: z.looseObject({ id: z.string(), name: z.string() }), amountCents: z.number(), dueOn: z.string().nullable(),
    followups: z.array(z.looseObject({ id: z.string(), offerType: followupSchema.shape.offerType, offerName: z.string(), amountCents: z.number(), dueOn: z.string().nullable() })),
  })),
  // Só para quem tem `finance`: ausente não é zero.
  totals: receivableSchema.optional(),
});
export type ReceivableItem = z.output<typeof receivablesSchema>['items'][number];

/** Sob `finance`: tudo o que mexe em dinheiro ou arquiva um paciente já relê esta lista. */
export const receivablesQuery = (status: ReceivableView) => infiniteQueryOptions({
  queryKey: [...keys.finance, 'receivables', status] as const,
  queryFn: ({ pageParam }) => api(`/api/receivables?${new URLSearchParams({ status, ...(pageParam && { cursor: pageParam }) })}`, { schema: receivablesSchema, fallbackError: 'Não foi possível carregar o a receber.' }),
  initialPageParam: null as string | null,
  getNextPageParam: (last) => last.nextCursor,
  staleTime: 0,
  refetchOnWindowFocus: true,
});

export const FOLLOWUP_PRICE_CHANGED = 'FOLLOWUP_PRICE_CHANGED';
type ScheduleInput = { followupId: string; expectedPriceCents: number; installments: Array<{ dueOn: string; amountCents: number }> };
const scheduleSchema = z.looseObject({ followupId: z.string(), installments: z.array(installmentSchema) });

/** Troca o cronograma inteiro; lista vazia remove. A recusa pode ser por algo que mudou em outro computador: a cobrança é relida também na falha. */
export const useSaveSchedule = (handledErrors?: readonly string[]) => useApiMutation({
  mutationFn: ({ followupId, ...body }: ScheduleInput) => api(`/api/followups/${followupId}/installments`, { method: 'PUT', body, schema: scheduleSchema, fallbackError: 'Não foi possível salvar os vencimentos.' }),
  invalidate: paymentRefresh,
  invalidateOnError: [keys.followups],
  handledErrors,
  success: (_, { installments }) => installments.length ? 'Vencimentos salvos.' : 'Vencimentos removidos.',
});

/** O mesmo dia, meses depois; no mês mais curto, o último dia dele. */
export function addMonths(date: string, months: number) {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  const lastDay = new Date(Date.UTC(year, month + months, 0)).getUTCDate();
  return new Date(Date.UTC(year, month - 1 + months, Math.min(day, lastDay))).toISOString().slice(0, 10);
}

/** Parcelas mensais iguais a partir da primeira data; os centavos que sobram vão para a última. */
export function splitMonthly(totalCents: number, parts: number, firstDueOn: string) {
  const share = Math.floor(totalCents / parts);
  return Array.from({ length: parts }, (_, index) => ({ dueOn: addMonths(firstDueOn, index), amountCents: index === parts - 1 ? totalCents - share * (parts - 1) : share }));
}

/** O cronograma em uma linha. `late` é a parte que merece destaque. */
export function scheduleSummary(installments: readonly Installment[]): { late: string | null; text: string } {
  const due = installments.filter(({ status }) => status !== 'void');
  if (!due.length) return { late: null, text: 'nada a cobrar' };
  const paid = due.filter(({ status }) => status === 'paid').length, overdue = due.filter(({ status }) => status === 'overdue'), next = due.find(({ status }) => status === 'upcoming');
  const progress = `${paid} de ${count(due.length, 'paga', 'pagas')}`;
  if (overdue.length) return { late: `${count(overdue.length, 'atrasada', 'atrasadas')} desde ${civil(overdue[0]!.dueOn)}, ${currency(overdue.reduce((sum, { openCents }) => sum + openCents, 0))}`, text: progress };
  return { late: null, text: next ? `${progress}, próxima em ${civil(next.dueOn)}, ${currency(next.openCents)}` : progress };
}

/** Por onde começar uma cobrança: o que está atrasado; sem atraso, a próxima parcela; sem cronograma, tudo o que falta. */
export function suggestedAmount(followup: Followup): { cents: number; reason: 'overdue' | 'next' | 'all' } {
  const due = followupBalance(followup)?.due ?? 0;
  const overdue = followup.receivable?.overdueCents ?? 0, next = followup.installments?.find(({ status }) => status === 'upcoming')?.openCents ?? 0;
  const cents = overdue || next;
  return cents > 0 && cents < due ? { cents, reason: overdue ? 'overdue' : 'next' } : { cents: due, reason: 'all' };
}
