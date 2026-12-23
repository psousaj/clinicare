import { differenceInCalendarDays } from 'date-fns';
import { OPPORTUNITY_STAGES, type LostReason, type OpportunityBoard, type OpportunityCard, type OpportunityOrigin, type OpportunityStage } from './schemas';

export const stageLabels: Record<OpportunityStage, string> = {
  new: 'Novo', contacted: 'Em contato', evaluation_scheduled: 'Avaliação marcada', quote: 'Orçamento', won: 'Fechado', lost: 'Perdido',
};
export const originLabels: Record<OpportunityOrigin, string> = {
  manual: 'Manual', site: 'Site', whatsapp: 'WhatsApp', instagram: 'Instagram', referral: 'Indicação', other: 'Outro',
};
export const lostReasonLabels: Record<LostReason, string> = {
  price: 'Preço', no_response: 'Sem resposta', competitor: 'Escolheu outro lugar', not_interested: 'Desistiu', timing: 'Momento inadequado', other: 'Outro',
};
export const isClosed = (stage: OpportunityStage) => stage === 'won' || stage === 'lost';

/** Período das colunas encerradas. 3650 é o máximo que a API aceita. */
export const DEFAULT_CLOSED_DAYS = 30;
export const closedPeriods = [
  { days: DEFAULT_CLOSED_DAYS, label: 'Últimos 30 dias' }, { days: 90, label: 'Últimos 90 dias' },
  { days: 365, label: 'Últimos 12 meses' }, { days: 3650, label: 'Últimos 10 anos' },
] as const;

/** `beforeId`: o cartão antes do qual este fica, ou `null` para o fim da coluna. */
export type OpportunityMove = { id: string; stage: OpportunityStage; beforeId: string | null; lostReason?: LostReason; lostNote?: string };
type Column = OpportunityBoard['columns'][number];

const columnWith = (column: Column, opportunities: OpportunityCard[]): Column =>
  ({ ...column, opportunities, count: opportunities.length, valueCents: opportunities.reduce((total, card) => total + (card.valueCents ?? 0), 0) });

const columnOf = (board: OpportunityBoard, id: string) => board.columns.find((column) => column.opportunities.some((card) => card.id === id));
const cardIn = (column: Column | undefined, id: string) => column?.opportunities.find((card) => card.id === id);
/** O cartão logo abaixo deste na coluna, ou `null` se é o último. */
export const nextId = (cards: readonly OpportunityCard[], id: string) => cards[cards.findIndex((card) => card.id === id) + 1]?.id ?? null;

/** Põe o cartão antes do vizinho; se ele não está mais na coluna, no fim, como faz a API. */
function place(board: OpportunityBoard, card: OpportunityCard, beforeId: string | null): OpportunityBoard {
  return {
    ...board,
    columns: board.columns.map((column) => {
      const cards = column.opportunities.filter((other) => other.id !== card.id);
      if (column.stage === card.stage) {
        const index = cards.findIndex((other) => other.id === beforeId);
        cards.splice(index < 0 ? cards.length : index, 0, card);
      } else if (cards.length === column.opportunities.length) return column;
      return columnWith(column, cards);
    }),
  };
}

/** O quadro depois do movimento. Só a troca de etapa zera o tempo parado, como na API. */
export function moveCard(board: OpportunityBoard, { id, stage, beforeId, lostReason }: OpportunityMove, now = new Date()): OpportunityBoard {
  const card = cardIn(columnOf(board, id), id);
  if (!card) return board;
  return place(board, card.stage === stage ? card : { ...card, stage, lastMovedAt: now.toISOString(), lostReason: lostReason ?? null }, beforeId);
}

/** Devolve um cartão ao lugar que tinha em `before`, sem mexer nos outros. */
export function putBack(board: OpportunityBoard, before: OpportunityBoard, id: string): OpportunityBoard {
  const column = columnOf(before, id), card = cardIn(column, id);
  return column && card ? place(board, card, nextId(column.opportunities, id)) : board;
}

const plain = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase('pt-BR').trim();
/** Busca por nome sem acento nem caixa. */
export const matchesName = (name: string, query: string) => plain(name).includes(plain(query));
export function filterBoard(board: OpportunityBoard, { query, origin }: { query: string; origin: string }): OpportunityBoard {
  if (!query.trim() && !origin) return board;
  return { ...board, columns: board.columns.map((column) => columnWith(column, column.opportunities.filter((card) => matchesName(card.name, query) && (!origin || card.origin === origin)))) };
}

/** Dias de calendário desde a última troca de etapa: a mesma conta do radar de recuperação. */
export const idleDays = (card: Pick<OpportunityCard, 'lastMovedAt'>, now = new Date()) => Math.max(0, differenceInCalendarDays(now, new Date(card.lastMovedAt)));
export function idleLabel(days: number) {
  if (days === 0) return 'hoje';
  if (days < 60) return days === 1 ? 'há 1 dia' : `há ${days} dias`;
  return days < 730 ? `há ${Math.floor(days / 30)} meses` : `há ${Math.floor(days / 365)} anos`;
}
const STALE_QUOTE_DAYS = 3;
export const isStaleQuote = (card: Pick<OpportunityCard, 'stage' | 'lastMovedAt'>, now = new Date()) => card.stage === 'quote' && idleDays(card, now) >= STALE_QUOTE_DAYS;

export const stages = OPPORTUNITY_STAGES;
