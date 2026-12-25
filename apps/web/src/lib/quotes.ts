// Orçamento online (ADR 0024): o que a equipe monta, envia e abre, e o que o paciente vê e aceita pelo link.
import { LEGAL_VERSION } from '@clinicare/config/legal';
import { queryOptions, useMutation, useQueryClient, type QueryKey } from '@tanstack/react-query';
import { z } from 'zod';
import { api, ApiError } from '@/lib/api';
import { civil, clinicToday, parsePercent } from '@/lib/finance';
import { currency, type Tone } from '@/lib/format';
import { parseReais } from '@/lib/money';
import { keys, paymentRefresh } from '@/lib/queries';
import { addMonths, MAX_INSTALLMENTS, splitMonthly } from '@/lib/receivables';
import { QUOTE_STATUSES } from '@/lib/schemas';

const instant = z.string().nullable();
const person = z.looseObject({ userId: z.string(), name: z.string() });
const dueSchema = z.looseObject({ dueOn: z.string(), amountCents: z.number() });
export const quoteSchema = z.looseObject({
  id: z.string(), number: z.number(), status: z.enum(QUOTE_STATUSES), expired: z.boolean(), opportunityId: z.string(), patientId: z.string().nullable(), professional: person,
  offer: z.looseObject({
    kind: z.enum(['combo', 'plan', 'procedures']), id: z.string().nullable(), name: z.string(),
    items: z.array(z.looseObject({ procedureId: z.string(), name: z.string(), sessions: z.number(), unitPriceCents: z.number() })),
  }),
  subtotalCents: z.number(), discountCents: z.number(), totalCents: z.number(), depositCents: z.number(),
  installments: z.looseObject({ count: z.number(), firstDueOn: z.string().nullable(), items: z.array(dueSchema) }),
  validUntil: z.string(), message: z.string().nullable(), sentAt: instant, acceptedAt: instant, cancelledAt: instant,
  acceptance: z.looseObject({ fullName: z.string() }).nullable(), followupId: z.string().nullable(), depositRecorded: z.boolean(), createdAt: z.string(),
});
export type Quote = z.output<typeof quoteSchema>;
export type QuoteKind = Quote['offer']['kind'];

/** De quem é o orçamento: do cartão do quadro ou, pela ficha, do paciente. A API aceita um dos dois. */
export type QuoteOwner = { opportunityId: string } | { patientId: string };
export type QuoteOffer = { kind: 'combo'; comboId: string } | { kind: 'plan'; planId: string } | { kind: 'procedures'; items: Array<{ procedureId: string; sessions: number }> };
export type QuoteInput = {
  offer: QuoteOffer; discountCents: number; depositCents: number; installments: { count: number; firstDueOn: string | null };
  validUntil: string; professionalUserId: string; message: string | null;
};
export type DepositReceived = { method: string; receivedAt: string };

const quoteKeys = ['quotes'] as const;
export const quotesQuery = (owner: QuoteOwner) => queryOptions({
  queryKey: [...quoteKeys, owner] as const,
  queryFn: () => api(`/api/quotes?${new URLSearchParams(owner)}`, { schema: z.array(quoteSchema), fallbackError: 'Não foi possível carregar os orçamentos.' }),
  // O paciente aceita de fora: quem volta para a aba precisa ver.
  staleTime: 0,
  refetchOnWindowFocus: true,
});

const quoteRefresh: QueryKey[] = [quoteKeys, keys.opportunities, keys.dashboard, keys.recovery];
/** Sem aviso flutuante na falha: quem chama explica no próprio diálogo. A lista é relida também na recusa, que costuma vir de algo que mudou. */
function useQuoteMutation<V, R>(mutationFn: (variables: V) => Promise<R>, refresh: readonly QueryKey[] = quoteRefresh) {
  const client = useQueryClient();
  return useMutation({ mutationFn, networkMode: 'always', onSettled: () => { for (const queryKey of refresh) void client.invalidateQueries({ queryKey }); } });
}

export const useSaveQuote = (owner: QuoteOwner) => useQuoteMutation(({ id, input }: { id: string | null; input: QuoteInput }) => id
  ? api(`/api/quotes/${id}`, { method: 'PUT', body: input, schema: quoteSchema, fallbackError: 'Não foi possível salvar o orçamento.' })
  : api('/api/quotes', { method: 'POST', body: { ...owner, ...input }, schema: quoteSchema, fallbackError: 'Não foi possível salvar o orçamento.' }));

// O endereço só existe nesta resposta: a API guarda apenas o hash do token.
const sentSchema = z.looseObject({ url: z.string(), validUntil: z.string(), quote: quoteSchema });
export const useSendQuote = () => useQuoteMutation((id: string) =>
  api(`/api/quotes/${id}/send`, { method: 'POST', schema: sentSchema, fallbackError: 'Não foi possível gerar o link.' }));

export const ACCEPTED_MEANWHILE = 'Este orçamento mudou de situação enquanto você olhava, e nada foi cancelado. Confira na lista antes de tentar de novo.';
/** A API também cancela um aceito, então vai junto a situação que a pessoa via: se o aceite chegou depois, ela recusa. */
export const useCancelQuote = () => useQuoteMutation(({ id, status }: Pick<Quote, 'id' | 'status'>) =>
  api(`/api/quotes/${id}/cancel`, { method: 'POST', body: { expectedStatus: status }, schema: quoteSchema, fallbackError: 'Não foi possível cancelar o orçamento.' })
    .catch((error: unknown) => { throw errorCode(error) === 'QUOTE_STATUS_CHANGED' ? new Error(ACCEPTED_MEANWHILE) : error; }));
/** Repetir é seguro: a API devolve o mesmo acompanhamento. */
export const useOpenQuote = () => useQuoteMutation(({ id, depositReceived }: { id: string; depositReceived: DepositReceived | null }) =>
  api(`/api/quotes/${id}/open`, { method: 'POST', body: depositReceived ? { depositReceived } : {}, schema: quoteSchema, fallbackError: 'Não foi possível abrir o acompanhamento.' }), [quoteKeys, keys.opportunities, ...paymentRefresh]);

export const errorCode = (error: unknown) => error instanceof ApiError ? error.code : undefined;

// Situação

export type QuoteState = Quote['status'] | 'expired';
export const stateOf = ({ status, expired }: Pick<Quote, 'status' | 'expired'>): QuoteState => expired ? 'expired' : status;
export const quoteStates: Record<QuoteState, { label: string; tone: Tone }> = {
  draft: { label: 'Rascunho', tone: 'neutral' }, sent: { label: 'Enviado', tone: 'neutral' }, expired: { label: 'Vencido', tone: 'warning' },
  accepted: { label: 'Aceito', tone: 'success' }, opened: { label: 'Em acompanhamento', tone: 'success' }, cancelled: { label: 'Cancelado', tone: 'danger' },
};

// Montagem

export const MAX_PROCEDURES = 20, MESSAGE_MAX = 1000;
export const DEFAULT_VALID_DAYS = 15, MAX_VALID_DAYS = 365;

/** Valor digitado em reais ou em porcentagem de `baseCents` (`10%`). Vazio é zero; `null` se não der para entender. */
export function parseAmount(text: string, baseCents: number): number | null {
  if (!text.trim()) return 0;
  if (!text.trim().endsWith('%')) return parseReais(text);
  const basisPoints = parsePercent(text);
  return basisPoints === null ? null : Math.round((baseCents * basisPoints) / 10_000);
}

/** Primeira parcela sugerida: sem entrada, até o fim da validade; com entrada, um mês depois. Nunca antes de o orçamento vencer. */
export function suggestedFirstDue(validUntil: string, hasDeposit: boolean, today = clinicToday()) {
  const nextMonth = addMonths(today, 1);
  return hasDeposit && nextMonth > validUntil ? nextMonth : validUntil;
}

/** A entrada ocupa uma das parcelas do cronograma do acompanhamento. */
export const installmentLimit = (depositCents: number) => MAX_INSTALLMENTS - (depositCents ? 1 : 0);

/** `3 parcelas de R$ 100,00`; quando sobram centavos, eles vão para a última. */
export function installmentsText(items: ReadonlyArray<{ dueOn: string; amountCents: number }>) {
  const [first] = items, last = items.at(-1);
  if (!first || !last) return '';
  if (items.length === 1) return `${currency(first.amountCents)} em ${civil(first.dueOn)}`;
  return `${items.length} parcelas de ${currency(first.amountCents)}${last.amountCents === first.amountCents ? '' : ` (a última, ${currency(last.amountCents)})`}`;
}

/** Como se paga, em uma linha. */
export function paymentText(depositCents: number, items: ReadonlyArray<{ dueOn: string; amountCents: number }>) {
  const rest = installmentsText(items);
  if (!depositCents) return rest;
  return rest ? `Entrada de ${currency(depositCents)} e ${items.length === 1 ? `mais ${rest}` : rest}` : `${currency(depositCents)} no aceite`;
}
export const previewInstallments = (cents: number, count: number, firstDueOn: string) => cents >= count && count > 0 ? splitMonthly(cents, count, firstDueOn) : [];

// O que o paciente vê

/** O conteúdo como o paciente lê: é o que a prévia da equipe e a página pública mostram. */
export type QuoteContent = {
  number: number; offerName: string; items: Array<{ name: string; sessions: number; totalCents?: number | undefined }>;
  subtotalCents: number; discountCents: number; totalCents: number; depositCents: number;
  installments: Array<{ dueOn: string; amountCents: number }>; validUntil: string; message: string | null;
};
export const contentOf = ({ offer, installments, ...quote }: Quote): QuoteContent => ({
  ...quote, offerName: offer.name, installments: installments.items,
  // Em combo e plano o preço é do pacote: o de cada item não soma o total.
  items: offer.items.map(({ name, sessions, unitPriceCents }) => ({ name, sessions, ...(offer.kind === 'procedures' && { totalCents: unitPriceCents * sessions }) })),
});

const publicQuoteSchema = z.looseObject({
  clinicName: z.string(), logoUrl: z.string().nullish(), number: z.number(), patientFirstName: z.string(), status: z.enum(['sent', 'accepted']), offerName: z.string(),
  items: z.array(z.looseObject({ name: z.string(), sessions: z.number(), totalCents: z.number().optional() })),
  subtotalCents: z.number(), discountCents: z.number(), totalCents: z.number(), depositCents: z.number(), installments: z.array(dueSchema),
  validUntil: z.string(), message: z.string().nullable(), acceptedAt: instant,
  deposit: z.looseObject({ status: z.enum(['pending', 'received']), pix: z.looseObject({ payload: z.string(), amountCents: z.number(), merchantName: z.string() }).nullable() }).nullable(),
  privacyPath: z.string(),
});
export type PublicQuote = z.output<typeof publicQuoteSchema>;

// Página do paciente: sem rede, responde na hora em vez de esperar a conexão voltar.
export const publicQuoteQuery = (token: string) => queryOptions({
  queryKey: ['public-quote', token] as const,
  queryFn: () => api(`/public/quotes/${encodeURIComponent(token)}`, { schema: publicQuoteSchema, fallbackError: 'Não foi possível abrir o orçamento.' }),
  retry: false,
  networkMode: 'always',
  gcTime: 0,
});
export const acceptPublicQuote = (token: string, fullName: string) =>
  api(`/public/quotes/${encodeURIComponent(token)}/accept`, { method: 'POST', body: { fullName, consent: true, consentVersion: LEGAL_VERSION }, schema: publicQuoteSchema, fallbackError: 'Não foi possível aceitar.' });
