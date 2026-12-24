/** Leituras do relatório mensal: só o período de que o cálculo precisa; as posições de hoje são somadas no banco. */
import { and, eq, gte, isNull, lt, lte, sql } from 'drizzle-orm';
import { clinicExpenses, followups, getDatabase, payments } from '@clinicare/db';
import { civilDateOf } from './civil-date';
import { openExpenseTotals } from './expenses';
import { notOfArchivedPatient } from './patients';
import { requireMonth } from './finance-input';
import { buildFinanceReport, seriesBoundsUtc } from './finance-report';

/** Quanto foi recebido de cada acompanhamento da clínica, sem os pagamentos excluídos. */
export const paidByFollowup = (db: Pick<ReturnType<typeof getDatabase>, 'select'>, tenantId: string) => db
  .select({ followupId: payments.followupId, cents: sql<string>`sum(${payments.amountCents})`.as('cents') }).from(payments)
  .where(and(eq(payments.tenantId, tenantId), isNull(payments.deletedAt))).groupBy(payments.followupId).as('paid');

/** Saldo do acompanhamento, para juntar com `paidByFollowup`. É a única definição: o "a receber" e o radar a usam. */
export const outstandingCents = (paid: ReturnType<typeof paidByFollowup>) => sql<string>`greatest(${followups.priceCents} - coalesce(${paid.cents}, 0), 0)`;

/** Posição de hoje: soma dos saldos dos acompanhamentos não cancelados de pacientes não arquivados, sem trazer as linhas. */
async function receivableCents(tenantId: string) {
  const db = getDatabase();
  const paid = paidByFollowup(db, tenantId);
  const [row] = await db.select({ total: sql<string>`coalesce(sum(${outstandingCents(paid)}), 0)` })
    .from(followups).leftJoin(paid, eq(paid.followupId, followups.id))
    .where(and(eq(followups.tenantId, tenantId), sql`${followups.status} <> 'cancelled'`, notOfArchivedPatient(tenantId, followups.patientId)));
  return Number(row!.total);
}

export async function getFinanceReport(tenantId: string, monthInput: unknown, now = new Date()) {
  const month = requireMonth(monthInput);
  const db = getDatabase();
  const { start, end } = seriesBoundsUtc(month);
  const [paymentRows, expenseRows, receivable, openExpenses] = await Promise.all([
    db.select({ receivedAt: payments.receivedAt, amountCents: payments.amountCents }).from(payments)
      .where(and(eq(payments.tenantId, tenantId), isNull(payments.deletedAt), gte(payments.receivedAt, start), lt(payments.receivedAt, end))),
    db.select({ paidOn: clinicExpenses.paidOn, amountCents: clinicExpenses.amountCents }).from(clinicExpenses)
      .where(and(
        eq(clinicExpenses.tenantId, tenantId), isNull(clinicExpenses.deletedAt),
        gte(clinicExpenses.paidOn, civilDateOf(start)), lte(clinicExpenses.paidOn, civilDateOf(new Date(end.getTime() - 1))),
      )),
    receivableCents(tenantId),
    openExpenseTotals(tenantId),
  ]);
  return { ...buildFinanceReport({ month, now, payments: paymentRows, expenses: expenseRows }), receivableCents: receivable, openExpenses };
}
