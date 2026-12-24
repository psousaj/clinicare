import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import { appointments, attendances, followupItems, followups, getDatabase, patients, payments } from '@clinicare/db';
import { buildRelationship } from './relationship';
import { paymentResponse } from './payments';

const response = (row: any) => ({ ...row, _id: row.id });

export async function getRelationalRelationship(tenantId: string, patientId: string, includePayments = false) {
  const db = getDatabase();
  // A ficha do arquivado continua legível.
  const patient = (await db.select().from(patients).where(and(eq(patients.tenantId, tenantId), eq(patients.id, patientId))))[0];
  if (!patient) return null;
  const followupRows = await db.select().from(followups).where(and(eq(followups.tenantId, tenantId), eq(followups.patientId, patientId)));
  const followupIds = followupRows.map((row) => row.id);
  const [attendanceRows, appointmentRows, paymentRows] = await Promise.all([
    db.select().from(attendances).where(and(eq(attendances.tenantId, tenantId), eq(attendances.patientId, patientId), eq(attendances.status, 'performed'))).orderBy(asc(attendances.performedAt)),
    db.select().from(appointments).where(and(eq(appointments.tenantId, tenantId), eq(appointments.patientId, patientId), isNull(appointments.deletedAt))),
    includePayments && followupIds.length ? db.select().from(payments).where(and(eq(payments.tenantId, tenantId), inArray(payments.followupId, followupIds), isNull(payments.deletedAt))) : [],
  ]);
  const itemRows = followupIds.length ? await db.select().from(followupItems).where(and(eq(followupItems.tenantId, tenantId), inArray(followupItems.followupId, followupIds))) : [];
  const followupViews = followupRows.map((row) => ({ ...response(row), offerName: row.offerNameSnapshot, items: itemRows.filter((item) => item.followupId === row.id).map(response) }));
  const report = buildRelationship(followupViews, attendanceRows.map(response), paymentRows.map(paymentResponse), appointmentRows.map(response));
  return includePayments ? report : withoutMoney(report);
}

// Sem a permissão de pagamentos os campos de dinheiro saem da resposta (zero pareceria saldo). O preço da oferta continua.
function withoutMoney(report: ReturnType<typeof buildRelationship>) {
  const { contractedCents: _contracted, paidCents: _paid, pendingCents: _pending, dueForPerformedCents: _due, ...totals } = report.totals;
  return {
    ...report,
    totals,
    monthly: report.monthly.map(({ paidCents: _monthPaid, ...month }) => month),
    followups: report.followups.map(({ paidCents: _rowPaid, pendingCents: _rowPending, dueForPerformedCents: _rowDue, ...row }) => row),
  };
}
