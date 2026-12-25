/** Leitura e gravação do cronograma de vencimentos. O cálculo é o de `installments.ts`. */
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { followupInstallments, followups, getDatabase, payments } from '@clinicare/db';
import type { ClinicSession } from './auth-routes';
import { civilDateOf } from './civil-date';
import { invalidInput } from './finance-input';
import { requireSchedule, settle, type ReceivableParts, type ScheduledInstallment } from './installments';
import { isUuid, requireActiveOwner } from './patients';
import { lockFollowup } from './payments';

type Database = ReturnType<typeof getDatabase>;
type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];
type Executor = Pick<Database, 'select'>;

const conflict = (message: string, code: string) => Object.assign(new Error(message), { status: 409, code });

export const receivableParts = ({ outstandingCents, overdueCents, upcomingCents, undatedCents }: ReceivableParts): ReceivableParts =>
  ({ outstandingCents, overdueCents, upcomingCents, undatedCents });

/** Os cronogramas dos acompanhamentos informados, numa consulta só. */
export async function loadSchedules(executor: Executor, tenantId: string, followupIds: string[]) {
  const schedules = new Map<string, ScheduledInstallment[]>();
  const rows = followupIds.length
    ? await executor.select().from(followupInstallments)
      .where(and(eq(followupInstallments.tenantId, tenantId), inArray(followupInstallments.followupId, followupIds)))
      .orderBy(asc(followupInstallments.followupId), asc(followupInstallments.position))
    : [];
  for (const { followupId, position, dueOn, amountCents } of rows) {
    const schedule = schedules.get(followupId) ?? [];
    schedule.push({ position, dueOn, amountCents });
    schedules.set(followupId, schedule);
  }
  return (followupId: string) => schedules.get(followupId) ?? [];
}

/**
 * Troca o cronograma dentro da transação de quem chama, que já travou o paciente e o acompanhamento (ou acabou de
 * criá-lo nela). Confere a soma contra `priceCents`; lista vazia remove. Não confere o plano.
 */
export async function saveInstallments(
  tx: Transaction,
  { tenantId, followupId, priceCents, installments, actorUserId }: { tenantId: string; followupId: string; priceCents: number; installments: unknown; actorUserId: string },
) {
  const schedule = requireSchedule(installments, priceCents);
  await tx.delete(followupInstallments).where(and(eq(followupInstallments.tenantId, tenantId), eq(followupInstallments.followupId, followupId)));
  if (schedule.length) await tx.insert(followupInstallments).values(schedule.map((item) => ({ ...item, tenantId, followupId, createdByUserId: actorUserId })));
  return schedule;
}

export async function setInstallments({ tenantId, userId }: ClinicSession, followupId: string, body: unknown, now = new Date()) {
  const { expectedPriceCents, installments } = (body ?? {}) as { expectedPriceCents?: unknown; installments?: unknown };
  if (!Number.isSafeInteger(expectedPriceCents)) throw invalidInput('Informe o valor atual do acompanhamento.', 'INSTALLMENTS_INVALID');
  if (!isUuid(followupId)) throw Object.assign(new Error('Acompanhamento não encontrado.'), { status: 404 });
  return getDatabase().transaction(async (tx) => {
    await requireActiveOwner(tx, tenantId, followups, followupId);
    const followup = await lockFollowup(tx, tenantId, followupId);
    if (followup.status === 'cancelled') throw conflict('Este registro está cancelado e não recebe vencimentos.', 'FOLLOWUP_CANCELLED');
    const priceCents = Number(followup.price_cents);
    if (priceCents !== expectedPriceCents) throw conflict('O valor mudou. Recarregue e confira as parcelas.', 'FOLLOWUP_PRICE_CHANGED');
    const schedule = await saveInstallments(tx, { tenantId, followupId, priceCents, installments, actorUserId: userId });
    const [paid] = await tx.select({ cents: sql<string>`coalesce(sum(${payments.amountCents}), 0)` }).from(payments)
      .where(and(eq(payments.tenantId, tenantId), eq(payments.followupId, followupId), isNull(payments.deletedAt)));
    const settled = settle({ priceCents, paidCents: Number(paid!.cents), installments: schedule, today: civilDateOf(now) });
    return { followupId, priceCents, receivable: receivableParts(settled), installments: settled.installments };
  });
}
