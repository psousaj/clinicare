import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import {
  appointmentItems,
  appointments,
  buildProtectedAad,
  decryptValue,
  encryptValue,
  followups,
  getDatabase,
  payments,
} from '@clinicare/db';
import { requireActiveOwner } from './patients';

const invalid = (message: string) => Object.assign(new Error(message), { status: 400 });
const notFound = (message: string) => Object.assign(new Error(message), { status: 404 });
const conflict = (message: string) => Object.assign(new Error(message), { status: 409 });

export function paymentResponse(row: any) {
  let notes: string | null = null;
  if (row.notesCiphertext) {
    if (!row.notesNonce || !row.notesKeyVersion) throw new Error('Invalid encrypted payment notes value.');
    notes = decryptValue(
      { ciphertext: row.notesCiphertext, nonce: row.notesNonce, keyVersion: row.notesKeyVersion },
      buildProtectedAad(row.tenantId, 'payments', row.id, 'notes', row.notesKeyVersion),
    );
  }
  return {
    id: row.id,
    _id: row.id,
    followupId: row.followupId,
    appointmentId: row.appointmentId,
    amountCents: row.amountCents,
    method: row.method,
    installments: row.installments,
    receivedAt: row.receivedAt,
    notes,
    deletedAt: row.deletedAt,
    deletionReason: row.deletionReason,
    createdAt: row.createdAt,
  };
}

function protectedNotes(tenantId: string, id: string, value: unknown) {
  if (value == null || (typeof value === 'string' && !value.trim())) {
    return { notesCiphertext: null, notesNonce: null, notesKeyVersion: null };
  }
  if (typeof value !== 'string') throw invalid('Notas do pagamento inválidas.');
  const encrypted = encryptValue(value.trim(), buildProtectedAad(tenantId, 'payments', id, 'notes'));
  return { notesCiphertext: encrypted.ciphertext, notesNonce: encrypted.nonce, notesKeyVersion: encrypted.keyVersion };
}

async function readPayment(executor: any, tenantId: string, id: string) {
  const row = (await executor.select().from(payments).where(and(eq(payments.tenantId, tenantId), eq(payments.id, id), isNull(payments.deletedAt))))[0];
  return row ? paymentResponse(row) : null;
}

export const PAYMENT_METHODS = ['cash', 'pix', 'credit_card', 'debit_card'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export type PaymentInput = {
  followupId: string;
  amountCents: number;
  method: PaymentMethod;
  installments?: number;
  notes?: string | null;
  idempotencyKey?: string | null;
  receivedAt?: string | Date;
  /** Agendamento em cuja confirmação o dinheiro entrou. */
  appointmentId?: string | null;
};

type Transaction = Parameters<Parameters<ReturnType<typeof getDatabase>['transaction']>[0]>[0];

/** Trava o acompanhamento da clínica: é o que põe em fila quem lê o saldo para receber ou cobrar. */
export async function lockFollowup(tx: Transaction, tenantId: string, followupId: string) {
  const locked = await tx.execute(sql`select id, status, price_cents, offer_type from followups where tenant_id = ${tenantId} and id = ${followupId} for update`);
  if (!locked.rows?.length) throw notFound('Acompanhamento não encontrado.');
  return locked.rows[0] as { id: string; status: string; price_cents: number; offer_type: string };
}

/** O estado do acompanhamento travado aceita receber este valor? Vale para o registro do pagamento e para a cobrança. */
export async function assertPaymentAllowed(tx: Transaction, tenantId: string, followup: { id: string; status: string; price_cents: number; offer_type: string }, amountCents: number) {
  // O registro do avulso não é acompanhamento (ADR 0018): a recusa não o chama assim.
  const standalone = followup.offer_type === 'procedure';
  if (followup.status === 'cancelled') throw conflict(standalone ? 'Atendimento avulso cancelado não aceita pagamentos.' : 'Acompanhamento cancelado não aceita pagamentos.');
  if (!['idle', 'active', 'completed'].includes(followup.status)) throw conflict('Estado do acompanhamento não aceita pagamentos.');

  const paidRows = await tx.select({ total: sql<number>`coalesce(sum(${payments.amountCents}), 0)` }).from(payments).where(and(
    eq(payments.tenantId, tenantId), eq(payments.followupId, followup.id), isNull(payments.deletedAt),
  ));
  const balance = Number(followup.price_cents) - Number(paidRows[0]?.total ?? 0);
  if (balance <= 0) throw conflict(standalone ? 'Atendimento avulso não possui saldo disponível.' : 'Acompanhamento não possui saldo disponível.');
  if (amountCents > balance) throw conflict('O pagamento excede o saldo disponível.');
}

/** O agendamento é da clínica, do paciente do acompanhamento pago, e tem um procedimento dele. */
async function assertAppointmentOfFollowup(tx: Transaction, tenantId: string, appointmentId: string, followupId: string) {
  const appointment = (await tx.select({ patientId: appointments.patientId }).from(appointments)
    .where(and(eq(appointments.tenantId, tenantId), eq(appointments.id, appointmentId)))).at(0);
  if (!appointment) throw notFound('Agendamento não encontrado.');
  const linked = (await tx.select({ id: appointmentItems.id }).from(appointmentItems)
    .innerJoin(followups, and(eq(followups.tenantId, appointmentItems.tenantId), eq(followups.id, appointmentItems.followupId)))
    .where(and(eq(appointmentItems.tenantId, tenantId), eq(appointmentItems.appointmentId, appointmentId), eq(followups.id, followupId), eq(followups.patientId, appointment.patientId)))
    .limit(1)).at(0);
  if (!linked) throw Object.assign(invalid('Este agendamento não tem procedimento deste acompanhamento.'), { code: 'PAYMENT_APPOINTMENT_MISMATCH' });
}

/** Os pagamentos ainda válidos de cada agendamento, numa consulta só e sem as observações. */
export async function paymentsByAppointment(tenantId: string, appointmentIds: string[]) {
  const rows = appointmentIds.length ? await getDatabase().select({
    appointmentId: payments.appointmentId, id: payments.id, followupId: payments.followupId,
    amountCents: payments.amountCents, method: payments.method, receivedAt: payments.receivedAt,
  }).from(payments)
    .where(and(eq(payments.tenantId, tenantId), inArray(payments.appointmentId, appointmentIds), isNull(payments.deletedAt)))
    .orderBy(asc(payments.receivedAt), asc(payments.createdAt)) : [];
  const grouped = new Map(appointmentIds.map((id) => [id, [] as Array<Omit<(typeof rows)[number], 'appointmentId'>>]));
  for (const { appointmentId, ...payment } of rows) grouped.get(appointmentId!)!.push(payment);
  return grouped;
}

/**
 * Records a payment while holding the followup row lock. The balance is read
 * only after that lock, so concurrent requests cannot both spend the same
 * outstanding amount.
 */
export async function createPayment(tenantId: string, input: PaymentInput, actorUserId: string, transaction?: Transaction) {
  if (!Number.isSafeInteger(input.amountCents) || input.amountCents <= 0) throw invalid('Pagamento inválido.');
  if (!PAYMENT_METHODS.includes(input.method)) throw invalid('Pagamento inválido.');
  const installments = input.installments ?? 1;
  if (!Number.isSafeInteger(installments) || installments < 1) throw invalid('Pagamento inválido.');
  if (input.method === 'debit_card' && installments !== 1) throw invalid('Pagamento no débito é sempre em 1 parcela.');
  const key = input.idempotencyKey?.trim() || null;
  if (key && key.length > 200) throw invalid('Chave de idempotência inválida.');
  const appointmentId = input.appointmentId?.toLowerCase() ?? null;

  const record = async (tx: Transaction) => {
    // Arquivado não recebe: o saldo dele saiu do "a receber". O paciente é travado antes do acompanhamento.
    await requireActiveOwner(tx, tenantId, followups, input.followupId);
    // The followup lock is the serialization point for all payment attempts.
    const followup = await lockFollowup(tx, tenantId, input.followupId);

    if (key) {
      const existing = (await tx.select().from(payments).where(and(eq(payments.tenantId, tenantId), eq(payments.idempotencyKey, key))).orderBy(desc(payments.createdAt)))[0];
      if (existing) {
        if (existing.followupId !== input.followupId || existing.amountCents !== input.amountCents || existing.method !== input.method || existing.installments !== installments || existing.appointmentId !== appointmentId) {
          throw conflict('A chave de idempotência já foi usada para outro pagamento.');
        }
        return paymentResponse(existing);
      }
    }

    if (appointmentId) await assertAppointmentOfFollowup(tx, tenantId, appointmentId, input.followupId);
    // Um segundo pagamento para o mesmo agendamento não é recusado: entrada e complemento são legítimos, e o
    // saldo já limita o total. A tela mostra o que entrou por GET /api/appointments.
    await assertPaymentAllowed(tx, tenantId, followup, input.amountCents);

    const id = crypto.randomUUID();
    const receivedAt = input.receivedAt instanceof Date ? input.receivedAt : input.receivedAt ? new Date(input.receivedAt) : new Date();
    if (!Number.isFinite(receivedAt.getTime())) throw invalid('Data do pagamento inválida.');
    const [created] = await tx.insert(payments).values({
      id, tenantId, followupId: input.followupId, amountCents: input.amountCents, method: input.method,
      installments, receivedAt, idempotencyKey: key, recordedByUserId: actorUserId, appointmentId, ...protectedNotes(tenantId, id, input.notes),
    }).returning();
    return paymentResponse(created);
  };
  // Com a transação de quem chama, o pagamento entra junto com o que ela grava.
  return transaction ? record(transaction) : getDatabase().transaction(record);
}

export async function deletePayment(tenantId: string, id: string, reason: string, actorUserId: string) {
  if (!reason.trim()) throw invalid('Motivo da exclusão é obrigatório.');
  return getDatabase().transaction(async (tx) => {
    const payment = (await tx.select({ followupId: payments.followupId }).from(payments).where(and(eq(payments.tenantId, tenantId), eq(payments.id, id)))).at(0);
    if (!payment) return null;
    await requireActiveOwner(tx, tenantId, followups, payment.followupId);
    await tx.execute(sql`select id from followups where tenant_id = ${tenantId} and id = ${payment.followupId} for update`);
    const row = (await tx.select().from(payments).where(and(eq(payments.tenantId, tenantId), eq(payments.id, id)))).at(0);
    if (!row) return null;
    if (row.deletedAt) return paymentResponse(row);
    const [updated] = await tx.update(payments).set({ deletedAt: new Date(), deletionReason: reason.trim(), deletedByUserId: actorUserId }).where(and(eq(payments.tenantId, tenantId), eq(payments.id, id), isNull(payments.deletedAt))).returning();
    return paymentResponse(updated ?? row);
  });
}

export async function listPayments(tenantId: string, followupId: string) {
  const rows = await getDatabase().select().from(payments).where(and(eq(payments.tenantId, tenantId), eq(payments.followupId, followupId), isNull(payments.deletedAt))).orderBy(desc(payments.receivedAt));
  return rows.map(paymentResponse);
}
