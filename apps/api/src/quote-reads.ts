/** Leituras de orçamento usadas pelo CRM e pelo painel, sem depender das mudanças (`quotes.ts` usa o CRM). */
import { and, asc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import { crmOpportunities, getDatabase, patients, quotes } from '@clinicare/db';
import { civilDateOf } from './civil-date';

type Executor = Pick<ReturnType<typeof getDatabase>, 'select'>;

/** Vencido: rascunho ou enviado cuja validade passou, no dia civil da clínica. Aceito não vence. */
export const isExpired = (row: { status: string; validUntil: string }, today: string) => (row.status === 'draft' || row.status === 'sent') && row.validUntil < today;

/** O selo do cartão: o orçamento não cancelado mais recente de cada oportunidade. */
export async function quoteBadges(executor: Executor, tenantId: string, opportunityIds: string[]) {
  const rows = opportunityIds.length
    ? await executor.select({
      id: quotes.id, opportunityId: quotes.opportunityId, number: quotes.number, status: quotes.status, validUntil: quotes.validUntil, totalCents: quotes.totalCents,
    }).from(quotes).where(and(eq(quotes.tenantId, tenantId), inArray(quotes.opportunityId, opportunityIds), ne(quotes.status, 'cancelled')))
      .orderBy(asc(quotes.number))
    : [];
  const today = civilDateOf(new Date());
  return new Map(rows.map(({ opportunityId, validUntil, ...row }) => [opportunityId, { ...row, expired: isExpired({ ...row, validUntil }, today) }]));
}

/** Aceitos que ainda não viraram acompanhamento. */
export async function countAcceptedQuotes(tenantId: string) {
  const [row] = await getDatabase().select({ count: sql<string>`count(*)` }).from(quotes)
    .innerJoin(crmOpportunities, and(eq(crmOpportunities.tenantId, quotes.tenantId), eq(crmOpportunities.id, quotes.opportunityId)))
    .leftJoin(patients, and(eq(patients.tenantId, crmOpportunities.tenantId), eq(patients.id, crmOpportunities.patientId)))
    .where(and(eq(quotes.tenantId, tenantId), eq(quotes.status, 'accepted'), isNull(crmOpportunities.deletedAt), isNull(patients.deletedAt)));
  return Number(row!.count);
}
