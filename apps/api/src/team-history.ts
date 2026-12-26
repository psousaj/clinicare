import { and, eq, inArray, ne, sql } from 'drizzle-orm';
import {
  appointments, attendanceApplications, attendances, clinicalNotes, clinicAuditLog, clinicExpenses, clinicInvitations, crmOpportunities, crmOpportunityEvents, followupInstallments, getDatabase, payments, patientAttachments, patientProblems, professionalCommissions, professionals,
  quotes, recoveryActions, saasPlanRequests, saasSubscriptionEvents, scheduleBlocks, signatureOperations, signatureParticipants,
} from '@clinicare/db';

/**
 * Quem, entre `userIds`, tem histórico na clínica: tudo o que aponta para a pessoa, salvo o que o próprio aceite
 * do convite grava. Referência nova à pessoa (coluna ou snapshot) precisa entrar aqui.
 */
export async function membersWithHistory(executor: Pick<ReturnType<typeof getDatabase>, 'select'>, tenantId: string, userIds: string[]) {
  const found = new Set<string>();
  if (!userIds.length) return found;
  const operationUser = sql<string>`${signatureOperations.identitySnapshot}->>'userId'`;
  const participantUser = sql<string>`${signatureParticipants.identitySnapshot}->>'userId'`;
  const queries = [
    executor.select({ userId: appointments.professionalUserId }).from(appointments)
      .where(and(eq(appointments.tenantId, tenantId), inArray(appointments.professionalUserId, userIds))),
    executor.select({ userId: appointments.arrivedByUserId }).from(appointments)
      .where(and(eq(appointments.tenantId, tenantId), inArray(appointments.arrivedByUserId, userIds))),
    executor.select({ userId: scheduleBlocks.professionalUserId }).from(scheduleBlocks)
      .where(and(eq(scheduleBlocks.tenantId, tenantId), inArray(scheduleBlocks.professionalUserId, userIds))),
    executor.select({ userId: scheduleBlocks.createdByUserId }).from(scheduleBlocks)
      .where(and(eq(scheduleBlocks.tenantId, tenantId), inArray(scheduleBlocks.createdByUserId, userIds))),
    executor.select({ userId: payments.recordedByUserId }).from(payments)
      .where(and(eq(payments.tenantId, tenantId), inArray(payments.recordedByUserId, userIds))),
    executor.select({ userId: payments.deletedByUserId }).from(payments)
      .where(and(eq(payments.tenantId, tenantId), inArray(payments.deletedByUserId, userIds))),
    executor.select({ userId: followupInstallments.createdByUserId }).from(followupInstallments)
      .where(and(eq(followupInstallments.tenantId, tenantId), inArray(followupInstallments.createdByUserId, userIds))),
    executor.select({ userId: quotes.professionalUserId }).from(quotes)
      .where(and(eq(quotes.tenantId, tenantId), inArray(quotes.professionalUserId, userIds))),
    executor.select({ userId: quotes.createdByUserId }).from(quotes)
      .where(and(eq(quotes.tenantId, tenantId), inArray(quotes.createdByUserId, userIds))),
    executor.select({ userId: quotes.discountByUserId }).from(quotes)
      .where(and(eq(quotes.tenantId, tenantId), inArray(quotes.discountByUserId, userIds))),
    executor.select({ userId: attendances.performedByUserId }).from(attendances)
      .where(and(eq(attendances.tenantId, tenantId), inArray(attendances.performedByUserId, userIds))),
    executor.select({ userId: attendanceApplications.createdByUserId }).from(attendanceApplications)
      .where(and(eq(attendanceApplications.tenantId, tenantId), inArray(attendanceApplications.createdByUserId, userIds))),
    executor.select({ userId: clinicalNotes.authorUserId }).from(clinicalNotes)
      .where(and(eq(clinicalNotes.tenantId, tenantId), inArray(clinicalNotes.authorUserId, userIds))),
    executor.select({ userId: clinicalNotes.voidedByUserId }).from(clinicalNotes)
      .where(and(eq(clinicalNotes.tenantId, tenantId), inArray(clinicalNotes.voidedByUserId, userIds))),
    executor.select({ userId: patientProblems.createdByUserId }).from(patientProblems)
      .where(and(eq(patientProblems.tenantId, tenantId), inArray(patientProblems.createdByUserId, userIds))),
    executor.select({ userId: patientProblems.resolvedByUserId }).from(patientProblems)
      .where(and(eq(patientProblems.tenantId, tenantId), inArray(patientProblems.resolvedByUserId, userIds))),
    executor.select({ userId: patientAttachments.uploadedByUserId }).from(patientAttachments)
      .where(and(eq(patientAttachments.tenantId, tenantId), inArray(patientAttachments.uploadedByUserId, userIds))),
    executor.select({ userId: patientAttachments.deletedByUserId }).from(patientAttachments)
      .where(and(eq(patientAttachments.tenantId, tenantId), inArray(patientAttachments.deletedByUserId, userIds))),
    executor.select({ userId: professionals.userId }).from(professionals)
      .where(and(eq(professionals.tenantId, tenantId), inArray(professionals.userId, userIds))),
    executor.select({ userId: clinicAuditLog.actorUserId }).from(clinicAuditLog)
      .where(and(eq(clinicAuditLog.tenantId, tenantId), inArray(clinicAuditLog.actorUserId, userIds), ne(clinicAuditLog.action, 'team.invitation.accept'))),
    executor.select({ userId: clinicInvitations.invitedByUserId }).from(clinicInvitations)
      .where(and(eq(clinicInvitations.tenantId, tenantId), inArray(clinicInvitations.invitedByUserId, userIds))),
    executor.select({ userId: saasPlanRequests.requestedByUserId }).from(saasPlanRequests)
      .where(and(eq(saasPlanRequests.tenantId, tenantId), inArray(saasPlanRequests.requestedByUserId, userIds))),
    executor.select({ userId: saasSubscriptionEvents.actorUserId }).from(saasSubscriptionEvents)
      .where(and(eq(saasSubscriptionEvents.tenantId, tenantId), inArray(saasSubscriptionEvents.actorUserId, userIds))),
    executor.select({ userId: clinicExpenses.createdByUserId }).from(clinicExpenses)
      .where(and(eq(clinicExpenses.tenantId, tenantId), inArray(clinicExpenses.createdByUserId, userIds))),
    executor.select({ userId: professionalCommissions.userId }).from(professionalCommissions)
      .where(and(eq(professionalCommissions.tenantId, tenantId), inArray(professionalCommissions.userId, userIds))),
    executor.select({ userId: professionalCommissions.createdByUserId }).from(professionalCommissions)
      .where(and(eq(professionalCommissions.tenantId, tenantId), inArray(professionalCommissions.createdByUserId, userIds))),
    executor.select({ userId: crmOpportunities.createdByUserId }).from(crmOpportunities)
      .where(and(eq(crmOpportunities.tenantId, tenantId), inArray(crmOpportunities.createdByUserId, userIds))),
    executor.select({ userId: crmOpportunityEvents.actorUserId }).from(crmOpportunityEvents)
      .where(and(eq(crmOpportunityEvents.tenantId, tenantId), inArray(crmOpportunityEvents.actorUserId, userIds))),
    executor.select({ userId: recoveryActions.actorUserId }).from(recoveryActions)
      .where(and(eq(recoveryActions.tenantId, tenantId), inArray(recoveryActions.actorUserId, userIds))),
    executor.select({ userId: recoveryActions.undoneByUserId }).from(recoveryActions)
      .where(and(eq(recoveryActions.tenantId, tenantId), inArray(recoveryActions.undoneByUserId, userIds))),
    executor.select({ userId: operationUser }).from(signatureOperations)
      .where(and(eq(signatureOperations.tenantId, tenantId), inArray(operationUser, userIds))),
    executor.select({ userId: participantUser }).from(signatureParticipants)
      .where(and(eq(signatureParticipants.tenantId, tenantId), inArray(participantUser, userIds))),
  ];
  // Em série: dentro de uma transação há uma só conexão.
  for (const query of queries) for (const row of await query) if (row.userId) found.add(row.userId);
  return found;
}
