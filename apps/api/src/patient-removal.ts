/**
 * Arquivar e apagar paciente (ADR 0025). Arquivar usa `patients.deleted_at`: o cadastro sai das operações correntes, a
 * ficha fica só para leitura e nada é apagado. Apagar remove de verdade, e só cabe a quem não tem registro clínico ou
 * financeiro.
 *
 * Ordem de travas da aplicação: consultiva, paciente, acompanhamento. Toda escrita sobre o paciente trava a linha
 * dele primeiro (`requireActivePatient`), então o que se confere aqui não muda até o fim da transação.
 */
import { and, asc, count, eq, inArray, isNotNull, isNull, ne, notInArray, or, sql, type SQL } from 'drizzle-orm';
import type { PgTable } from 'drizzle-orm/pg-core';
import {
  appliedAnamneses, appointmentConfirmations, appointmentItems, appointments, attendances, clinicalNotes, crmOpportunities, crmOpportunityEvents,
  followupContracts, followups, getDatabase, patientAttachments, patientPendingOperations, patientProblems, patients, payments, publicConsents, quotes,
  recoveryActions, whatsappDeliveries,
} from '@clinicare/db';
import type { ClinicSession } from './auth-routes';
import { recordClinicAudit } from './clinic-audit';
import { lockBoard } from './crm';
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

// O que é do paciente e pode ir embora com ele. Um lugar só, para a tela, as travas e o apagar falarem do mesmo.
const appointmentsOf = (tenantId: string, patientId: string) => and(eq(appointments.tenantId, tenantId), eq(appointments.patientId, patientId))!;
const linkedOpportunities = (tenantId: string, patientId: string) => and(eq(crmOpportunities.tenantId, tenantId), eq(crmOpportunities.patientId, patientId))!;
/** Só as não respondidas: a respondida impede apagar. */
const anamnesesOf = (tenantId: string, patientId: string) => and(
  eq(appliedAnamneses.tenantId, tenantId), eq(appliedAnamneses.patientId, patientId), isNull(appliedAnamneses.submittedAt),
)!;
const appointmentIds = (tx: Transaction, tenantId: string, patientId: string) => tx.select({ id: appointments.id }).from(appointments).where(appointmentsOf(tenantId, patientId));
const opportunitiesOf = (tx: Transaction, tenantId: string, patientId: string) => tx.select({ id: crmOpportunities.id }).from(crmOpportunities).where(linkedOpportunities(tenantId, patientId));
const quotesOf = (tx: Transaction, tenantId: string, patientId: string) => and(eq(quotes.tenantId, tenantId), inArray(quotes.opportunityId, opportunitiesOf(tx, tenantId, patientId)))!;

type Erasure = { key: string; name: string; table: PgTable; where: (tx: Transaction, tenantId: string, patientId: string) => SQL };

/** O que apagar remove, na ordem: o que aponta antes do que é apontado. */
const ERASURES: Erasure[] = [
  {
    // Antes dos agendamentos, das anamneses e das oportunidades que eles referenciam.
    key: 'consents', name: 'public_consents', table: publicConsents,
    where: (tx, tenantId, patientId) => and(eq(publicConsents.tenantId, tenantId), or(
      inArray(publicConsents.appointmentId, appointmentIds(tx, tenantId, patientId)),
      inArray(publicConsents.opportunityId, opportunitiesOf(tx, tenantId, patientId)),
      inArray(publicConsents.appliedAnamnesisId, tx.select({ id: appliedAnamneses.id }).from(appliedAnamneses).where(anamnesesOf(tenantId, patientId))),
    ))!,
  },
  {
    key: 'appointmentConfirmations', name: 'appointment_confirmations', table: appointmentConfirmations,
    where: (tx, tenantId, patientId) => and(eq(appointmentConfirmations.tenantId, tenantId), inArray(appointmentConfirmations.appointmentId, appointmentIds(tx, tenantId, patientId)))!,
  },
  {
    key: 'whatsappDeliveries', name: 'whatsapp_deliveries', table: whatsappDeliveries,
    where: (tx, tenantId, patientId) => and(eq(whatsappDeliveries.tenantId, tenantId), inArray(whatsappDeliveries.appointmentId, appointmentIds(tx, tenantId, patientId)))!,
  },
  {
    key: 'appointmentItems', name: 'appointment_items', table: appointmentItems,
    where: (tx, tenantId, patientId) => and(eq(appointmentItems.tenantId, tenantId), inArray(appointmentItems.appointmentId, appointmentIds(tx, tenantId, patientId)))!,
  },
  {
    key: 'recoveryActions', name: 'recovery_actions', table: recoveryActions,
    where: (tx, tenantId, patientId) => and(eq(recoveryActions.tenantId, tenantId), or(
      eq(recoveryActions.patientId, patientId),
      inArray(recoveryActions.appointmentId, appointmentIds(tx, tenantId, patientId)),
      inArray(recoveryActions.opportunityId, opportunitiesOf(tx, tenantId, patientId)),
    ))!,
  },
  // Só restam os não aceitos: o aceito impede apagar.
  { key: 'quotes', name: 'quotes', table: quotes, where: quotesOf },
  {
    key: 'opportunityEvents', name: 'crm_opportunity_events', table: crmOpportunityEvents,
    where: (tx, tenantId, patientId) => and(eq(crmOpportunityEvents.tenantId, tenantId), inArray(crmOpportunityEvents.opportunityId, opportunitiesOf(tx, tenantId, patientId)))!,
  },
  { key: 'opportunities', name: 'crm_opportunities', table: crmOpportunities, where: (_tx, tenantId, patientId) => linkedOpportunities(tenantId, patientId) },
  { key: 'appointments', name: 'appointments', table: appointments, where: (_tx, tenantId, patientId) => appointmentsOf(tenantId, patientId) },
  { key: 'anamneses', name: 'applied_anamneses', table: appliedAnamneses, where: (_tx, tenantId, patientId) => anamnesesOf(tenantId, patientId) },
  {
    key: 'pendingOperations', name: 'patient_pending_operations', table: patientPendingOperations,
    where: (_tx, tenantId, patientId) => and(eq(patientPendingOperations.tenantId, tenantId), eq(patientPendingOperations.patientId, patientId))!,
  },
];

/**
 * Toda tabela ligada ao paciente por chave estrangeira, direta ou através de outra. Tabela nova precisa entrar numa das
 * listas, ou o teste que lê o catálogo do banco falha. Nenhuma linha apagada aqui tem objeto no storage (anexos, fotos
 * e documentos ficam debaixo do que impede apagar); se alguma passar a ter, o objeto vai para a fila de limpeza, para
 * ser apagado depois do commit.
 */
export const PATIENT_TABLES = {
  /** Um registro do paciente aqui impede apagar, e `recordsOf` o conta. */
  blocking: ['attendances', 'followups', 'payments', 'clinical_notes', 'patient_problems', 'patient_attachments'],
  /** Só existem debaixo do que impede apagar: acompanhamento, atendimento, pagamento ou anamnese respondida. */
  covered: [
    'applied_anamnesis_notes', 'applied_document_revisions', 'applied_documents', 'attendance_applications', 'attendance_photos', 'followup_contracts',
    'followup_installments', 'followup_items', 'followup_snapshots', 'payment_relations', 'pdf_upload_intents', 'signature_events', 'signature_evidence',
    'signature_external_attempts', 'signature_external_receipts', 'signature_operations', 'signature_participants', 'signature_preview_candidates',
    'signature_processes', 'signature_revisions', 'signature_storage_cleanup_jobs', 'signature_tokens', 'whatsapp_contract_deliveries',
  ],
  /** Apagadas junto. A anamnese respondida e o orçamento aceito, porém, impedem. */
  erased: ERASURES.map((erasure) => erasure.name),
};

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
  // Orçamento aceito é compromisso: precisa ser cancelado antes. Os demais saem junto ao apagar (bloco 11).
  const [accepted] = await tx.select({ total: count() }).from(quotes)
    .where(and(eq(quotes.tenantId, tenantId), inArray(quotes.opportunityId, opportunitiesOf(tx, tenantId, patientId)), inArray(quotes.status, ['accepted', 'opened'])));
  return {
    attendances: attended!.total, followups: followed!.total, payments: paid!.total, answeredAnamneses: answered!.total,
    clinicalNotes: noted!.total, problems: listed!.total, attachments: attached!.total, acceptedQuotes: accepted!.total,
  };
}

const erasable = (records: Awaited<ReturnType<typeof recordsOf>>) => Object.values(records).every((total) => total === 0);

/** Quantas linhas apagar removeria, por tipo. */
async function erasableOf(tx: Transaction, tenantId: string, patientId: string) {
  const totals: Record<string, number> = {};
  for (const { key, table, where } of ERASURES) {
    const [row] = await tx.select({ total: count() }).from(table).where(where(tx, tenantId, patientId));
    totals[key] = row!.total;
  }
  return totals;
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
      action: erasable(records) ? 'erase' as const : archived ? 'unarchive' as const : 'archive' as const,
      records,
      // O que a tela mostra antes de apagar.
      ...(erasable(records) ? { removes: await erasableOf(tx, tenantId, patientId) } : {}),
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
    const now = new Date();
    // Os orçamentos ainda não aceitos deixam de valer, e os links com eles.
    const cancelled = await tx.update(quotes).set({ status: 'cancelled', cancelledAt: now, updatedAt: now }).where(and(
      eq(quotes.tenantId, tenantId), inArray(quotes.opportunityId, opportunitiesOf(tx, tenantId, patientId)), inArray(quotes.status, ['draft', 'sent']),
    )).returning({ id: quotes.id });
    const [row] = await tx.update(patients).set({ deletedAt: now, updatedAt: now })
      .where(and(eq(patients.tenantId, tenantId), eq(patients.id, patientId))).returning();
    await recordClinicAudit(tx, {
      tenantId, actorUserId: actor.userId, action: 'patient.archive', targetType: 'patient', targetId: patientId,
      detail: { openBalanceCents, revokedAnamnesisLinks: revoked.length, ...(cancelled.length ? { cancelledQuotes: cancelled.length } : {}) },
    });
    return { patient: patientResponse(row!, actor.userId) };
  });
}

const typedName = (value: string) => value.normalize('NFC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('pt-BR');

/**
 * Apaga o cadastro e tudo o que aponta para ele, numa transação. Sem `ON DELETE CASCADE`: uma tabela esquecida faz a
 * chave estrangeira falhar e nada é apagado. Repetir responde 404.
 */
export async function erasePatient(actor: ClinicSession, patientId: string, body: unknown) {
  const confirmName = (body as { confirmName?: unknown } | null)?.confirmName;
  const { tenantId } = actor;
  const notFound = () => Object.assign(new Error('Paciente não encontrado.'), { status: 404 });
  if (!isUuid(patientId)) throw notFound();
  return getDatabase().transaction(async (tx) => {
    // Quadro do CRM antes do paciente, como nos orçamentos e em quem cria oportunidade ligada a ele.
    await lockBoard(tx, tenantId);
    const where = and(eq(patients.tenantId, tenantId), eq(patients.id, patientId));
    // Arquivado também se apaga, então não é `requireActivePatient`.
    const [patient] = await tx.select({ fullName: patients.fullName }).from(patients).where(where).for('update');
    if (!patient) throw notFound();
    if (typeof confirmName !== 'string' || typedName(confirmName) !== typedName(patient.fullName)) {
      throw Object.assign(new Error('O nome digitado não confere com o do cadastro.'), { status: 400, code: 'CONFIRMATION_MISMATCH' });
    }
    // O link público de confirmação trava o agendamento, não o paciente: travar os registros espera quem está
    // respondendo e impede que entre algo novo debaixo deles.
    await tx.select({ id: appointments.id }).from(appointments).where(appointmentsOf(tenantId, patientId)).for('update');
    await tx.select({ id: crmOpportunities.id }).from(crmOpportunities).where(linkedOpportunities(tenantId, patientId)).for('update');
    await tx.select({ id: appliedAnamneses.id }).from(appliedAnamneses).where(anamnesesOf(tenantId, patientId)).for('update');
    await tx.select({ id: quotes.id }).from(quotes).where(quotesOf(tx, tenantId, patientId)).for('update');
    // Conferido de novo, já com as travas.
    const records = await recordsOf(tx, tenantId, patientId);
    if (!erasable(records)) {
      return { refused: { error: 'Este paciente tem registros que precisam ser guardados. Arquive o cadastro.', code: 'PATIENT_HAS_RECORDS', records } } as const;
    }
    const removed: Record<string, number> = {};
    for (const { key, table, where: of } of ERASURES) removed[key] = (await tx.delete(table).where(of(tx, tenantId, patientId))).rowCount ?? 0;
    await tx.delete(patients).where(where);
    await recordClinicAudit(tx, { tenantId, actorUserId: actor.userId, action: 'patient.erase', targetType: 'patient', targetId: patientId, detail: { removed } });
    return { erased: true as const, removed };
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
