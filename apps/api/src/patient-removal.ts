/**
 * Arquivar paciente (ADR 0025). Arquivar usa `patients.deleted_at`: o cadastro sai das operações correntes, a ficha
 * fica só para leitura e nada é apagado. Apagar de verdade ainda não existe (bloco 11); aqui só se diz se caberia.
 *
 * Ordem de travas da aplicação: consultiva, paciente, acompanhamento. Toda escrita sobre o paciente trava a linha
 * dele primeiro (`requireActivePatient`), então o que se confere aqui não muda até o fim da transação.
 */
import { and, asc, count, eq, inArray, isNotNull, isNull, ne, notInArray, or, sql } from 'drizzle-orm';
import {
  appliedAnamneses, appointments, attendances, clinicalNotes, followupContracts, followups, getDatabase, patientAttachments, patientPendingOperations,
  patientProblems, patients, payments,
} from '@clinicare/db';
import type { ClinicSession } from './auth-routes';
import { recordClinicAudit } from './clinic-audit';
import { outstandingCents, paidByFollowup } from './finance-overview';
import { isUuid, patientResponse, requireActivePatient } from './patients';

type Transaction = Parameters<Parameters<ReturnType<typeof getDatabase>['transaction']>[0]>[0];

const OPEN_FOLLOWUPS = ['idle', 'active'];
/** O que ainda espera baixa. `confirmed` já é atendimento realizado. */
const OPEN_APPOINTMENTS = ['planned', 'rescheduled'];

export type PendingItem =
  | { type: 'followup'; id: string; label: string }
  | { type: 'contract'; id: string; label: string; followupId: string }
  | { type: 'appointment'; id: string; startsAt: Date }
  | { type: 'operation'; id: string; label: string };

/** O que impede arquivar. */
async function pendingOf(tx: Transaction, tenantId: string, patientId: string): Promise<PendingItem[]> {
  const openFollowups = await tx.select({ id: followups.id, label: followups.offerNameSnapshot }).from(followups)
    .where(and(eq(followups.tenantId, tenantId), eq(followups.patientId, patientId), inArray(followups.status, OPEN_FOLLOWUPS)))
    .orderBy(asc(followups.createdAt), asc(followups.id));
  // Só de acompanhamento aberto: o de um encerrado não pode mais ser assinado, e travaria o arquivamento para sempre.
  const contracts = openFollowups.length
    ? await tx.select({ id: followupContracts.id, label: followupContracts.titleSnapshot, followupId: followupContracts.followupId }).from(followupContracts)
      .where(and(
        eq(followupContracts.tenantId, tenantId), inArray(followupContracts.followupId, openFollowups.map((row) => row.id)),
        notInArray(followupContracts.status, ['signed', 'cancelled']),
      ))
      .orderBy(asc(followupContracts.createdAt), asc(followupContracts.id))
    : [];
  const openAppointments = await tx.select({ id: appointments.id, startsAt: appointments.startsAt }).from(appointments)
    .where(and(
      eq(appointments.tenantId, tenantId), eq(appointments.patientId, patientId), isNull(appointments.deletedAt),
      inArray(appointments.status, OPEN_APPOINTMENTS),
    ))
    .orderBy(asc(appointments.startsAt), asc(appointments.id));
  const operations = await tx.select({ id: patientPendingOperations.id, label: patientPendingOperations.kind }).from(patientPendingOperations)
    .where(and(eq(patientPendingOperations.tenantId, tenantId), eq(patientPendingOperations.patientId, patientId), isNull(patientPendingOperations.resolvedAt)))
    .orderBy(asc(patientPendingOperations.createdAt), asc(patientPendingOperations.id));
  return [
    ...openFollowups.map((row) => ({ type: 'followup' as const, ...row })),
    ...contracts.map((row) => ({ type: 'contract' as const, ...row })),
    ...openAppointments.map((row) => ({ type: 'appointment' as const, ...row })),
    ...operations.map((row) => ({ type: 'operation' as const, ...row })),
  ];
}

/** Saldo em aberto do paciente, pela mesma conta do "a receber". */
async function openBalanceOf(tx: Transaction, tenantId: string, patientId: string) {
  const paid = paidByFollowup(tx, tenantId);
  const [row] = await tx.select({ total: sql<string>`coalesce(sum(${outstandingCents(paid)}), 0)` }).from(followups)
    .leftJoin(paid, eq(paid.followupId, followups.id))
    .where(and(eq(followups.tenantId, tenantId), eq(followups.patientId, patientId), ne(followups.status, 'cancelled')));
  return Number(row!.total);
}

/**
 * O que impede apagar: qualquer registro clínico ou financeiro, mesmo cancelado, anulado, resolvido ou excluído.
 * Consentimento (`public_consents`) não conta: apagar o remove, antes do registro que ele referencia.
 */
async function recordsOf(tx: Transaction, tenantId: string, patientId: string) {
  const [attended] = await tx.select({ total: count() }).from(attendances)
    .where(and(eq(attendances.tenantId, tenantId), eq(attendances.patientId, patientId)));
  const [followed] = await tx.select({ total: count() }).from(followups)
    .where(and(eq(followups.tenantId, tenantId), eq(followups.patientId, patientId)));
  const [paid] = await tx.select({ total: count() }).from(payments)
    .innerJoin(followups, and(eq(followups.tenantId, payments.tenantId), eq(followups.id, payments.followupId)))
    .where(and(eq(payments.tenantId, tenantId), eq(followups.patientId, patientId)));
  const [answered] = await tx.select({ total: count() }).from(appliedAnamneses)
    .where(and(eq(appliedAnamneses.tenantId, tenantId), eq(appliedAnamneses.patientId, patientId), isNotNull(appliedAnamneses.submittedAt)));
  const [noted] = await tx.select({ total: count() }).from(clinicalNotes)
    .where(and(eq(clinicalNotes.tenantId, tenantId), eq(clinicalNotes.patientId, patientId)));
  const [listed] = await tx.select({ total: count() }).from(patientProblems)
    .where(and(eq(patientProblems.tenantId, tenantId), eq(patientProblems.patientId, patientId)));
  const [attached] = await tx.select({ total: count() }).from(patientAttachments)
    .where(and(eq(patientAttachments.tenantId, tenantId), eq(patientAttachments.patientId, patientId)));
  return {
    attendances: attended!.total, followups: followed!.total, payments: paid!.total, answeredAnamneses: answered!.total,
    clinicalNotes: noted!.total, problems: listed!.total, attachments: attached!.total,
  };
}

/** Links de anamnese que ainda não foram respondidos. */
const unansweredLinks = (tenantId: string, patientId: string) => and(
  eq(appliedAnamneses.tenantId, tenantId), eq(appliedAnamneses.patientId, patientId),
  isNull(appliedAnamneses.submittedAt), isNotNull(appliedAnamneses.requestTokenHash),
);

/** O que cabe fazer com o cadastro, e por quê. */
export async function getPatientRemoval(tenantId: string, patientId: string) {
  if (!isUuid(patientId)) return null;
  return getDatabase().transaction(async (tx) => {
    const [patient] = await tx.select({ deletedAt: patients.deletedAt }).from(patients)
      .where(and(eq(patients.tenantId, tenantId), eq(patients.id, patientId)));
    if (!patient) return null;
    const archived = !!patient.deletedAt;
    const records = await recordsOf(tx, tenantId, patientId);
    const [links] = await tx.select({ total: count() }).from(appliedAnamneses)
      .where(and(unansweredLinks(tenantId, patientId), sql`${appliedAnamneses.requestExpiresAt} > now()`));
    return {
      archived,
      action: Object.values(records).every((total) => total === 0) ? 'erase' as const : archived ? 'unarchive' as const : 'archive' as const,
      records,
      pending: await pendingOf(tx, tenantId, patientId),
      openBalanceCents: await openBalanceOf(tx, tenantId, patientId),
      anamnesisLinks: links!.total,
    };
  }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
}

export async function archivePatient(actor: ClinicSession, patientId: string, body: unknown) {
  const acceptOpenBalance = (body as { acceptOpenBalance?: unknown } | null)?.acceptOpenBalance === true;
  const { tenantId } = actor;
  return getDatabase().transaction(async (tx) => {
    await requireActivePatient(tx, tenantId, patientId);
    const pending = await pendingOf(tx, tenantId, patientId);
    if (pending.length) {
      return { refused: { error: 'Conclua ou cancele o que está em aberto antes de arquivar.', code: 'PATIENT_HAS_PENDING', pending } } as const;
    }
    const openBalanceCents = await openBalanceOf(tx, tenantId, patientId);
    if (openBalanceCents > 0 && !acceptOpenBalance) {
      return { refused: { error: 'O paciente tem saldo em aberto, que sai do a receber. Confirme para arquivar.', code: 'PATIENT_HAS_BALANCE', openBalanceCents } } as const;
    }
    const revoked = await tx.update(appliedAnamneses).set({ requestTokenHash: null, requestExpiresAt: null })
      .where(unansweredLinks(tenantId, patientId)).returning({ id: appliedAnamneses.id });
    // Orçamentos (bloco 9): cancelar aqui, nesta transação, os que não foram aceitos.
    const now = new Date();
    const [row] = await tx.update(patients).set({ deletedAt: now, updatedAt: now })
      .where(and(eq(patients.tenantId, tenantId), eq(patients.id, patientId))).returning();
    await recordClinicAudit(tx, {
      tenantId, actorUserId: actor.userId, action: 'patient.archive', targetType: 'patient', targetId: patientId,
      detail: { openBalanceCents, revokedAnamnesisLinks: revoked.length },
    });
    return { patient: patientResponse(row!, actor.userId) };
  });
}

const contactInUse = (fields: Record<string, string>) => Object.assign(
  new Error('Há outro cadastro ativo com o mesmo contato. Altere o outro cadastro antes de reativar este.'),
  { status: 409, code: 'PATIENT_CONTACT_IN_USE', fields },
);

const CONTACTS = [
  ['email', 'emailSearchHash', 'E-mail'],
  ['phone', 'phoneSearchHash', 'Telefone'],
  ['cpf', 'cpfSearchHash', 'CPF'],
] as const;

/** Volta o cadastro às operações correntes. Repetir é inofensivo. O que foi revogado ao arquivar não volta. */
export async function unarchivePatient(actor: ClinicSession, patientId: string) {
  const { tenantId } = actor;
  const notFound = () => Object.assign(new Error('Paciente não encontrado.'), { status: 404 });
  if (!isUuid(patientId)) throw notFound();
  const where = and(eq(patients.tenantId, tenantId), eq(patients.id, patientId));
  try {
    return await getDatabase().transaction(async (tx) => {
      const [patient] = await tx.select().from(patients).where(where).for('update');
      if (!patient) throw notFound();
      if (!patient.deletedAt) return patientResponse(patient, actor.userId);
      // A mesma unicidade dos índices parciais dos cadastros ativos.
      const same = CONTACTS.flatMap(([, column]) => (patient[column] ? [eq(patients[column], patient[column])] : []));
      const others = same.length
        ? await tx.select().from(patients).where(and(eq(patients.tenantId, tenantId), isNull(patients.deletedAt), or(...same)))
        : [];
      const fields = Object.fromEntries(CONTACTS
        .filter(([, column]) => patient[column] && others.some((other) => other[column] === patient[column]))
        .map(([field, , label]) => [field, `${label} já está em outro cadastro ativo.`]));
      if (others.length) throw contactInUse(fields);
      const [row] = await tx.update(patients).set({ deletedAt: null, updatedAt: new Date() }).where(where).returning();
      await recordClinicAudit(tx, { tenantId, actorUserId: actor.userId, action: 'patient.unarchive', targetType: 'patient', targetId: patientId });
      return patientResponse(row!, actor.userId);
    });
  } catch (error) {
    // Um cadastro novo com o mesmo contato pode entrar entre a conferência e a gravação: o índice segura.
    const code = (error as { cause?: { code?: unknown } }).cause?.code ?? (error as { code?: unknown }).code;
    if (code === '23505') throw contactInUse({});
    throw error;
  }
}
