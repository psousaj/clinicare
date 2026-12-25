/** Recibo de um pagamento registrado (ADR 0013). Montado na leitura; nada é gravado. */
import { and, eq } from 'drizzle-orm';
import { followups, getDatabase, patients, payments, tenants } from '@clinicare/db';
import { civilDateOf } from './civil-date';
import { logoUrl } from './identity-images';
import { centsInWords } from './money-words';
import { isUuid, patientResponse } from './patients';

/** Número curto do recibo: o começo do id do pagamento, que não muda. */
export const receiptNumber = (paymentId: string) => paymentId.replaceAll('-', '').slice(0, 8).toUpperCase();

export async function getReceipt(tenantId: string, paymentId: string, actorId: string) {
  if (!isUuid(paymentId)) return null;
  const [row] = await getDatabase().select({ payment: payments, offerType: followups.offerType, offerName: followups.offerNameSnapshot, patient: patients, clinic: tenants })
    .from(payments)
    .innerJoin(followups, and(eq(followups.tenantId, payments.tenantId), eq(followups.id, payments.followupId)))
    .innerJoin(patients, and(eq(patients.tenantId, followups.tenantId), eq(patients.id, followups.patientId)))
    .innerJoin(tenants, eq(tenants.id, payments.tenantId))
    .where(and(eq(payments.tenantId, tenantId), eq(payments.id, paymentId)));
  if (!row) return null;
  const { payment, clinic } = row;
  if (payment.deletedAt) throw Object.assign(new Error('Pagamento excluído não tem recibo.'), { status: 409, code: 'PAYMENT_DELETED' });
  const patient = patientResponse(row.patient, actorId, false);
  return {
    number: receiptNumber(payment.id),
    paymentId: payment.id,
    clinic: { name: clinic.name, cnpj: clinic.cnpj, address: clinic.address, phone: clinic.phone, logoUrl: logoUrl(clinic.logoObjectKey) },
    patient: { name: patient.fullName, cpf: patient.cpf },
    offer: { type: row.offerType, name: row.offerName },
    amountCents: payment.amountCents,
    amountInWords: centsInWords(payment.amountCents),
    method: payment.method,
    installments: payment.installments,
    receivedAt: payment.receivedAt,
    date: civilDateOf(payment.receivedAt),
  };
}
