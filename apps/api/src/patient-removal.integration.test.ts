import { LEGAL_VERSION } from '@clinicare/config/legal';
import { afterAll, beforeAll, expect, it } from 'bun:test';
import { ownsObjectKey } from './storage';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import {
  anamneses, anamnesisProcedures, anamnesisVersions, appliedAnamneses, appliedAnamnesisNotes, appliedDocumentRevisions, appliedDocuments,
  appointmentConfirmations, appointmentItems, appointments, attendanceApplications, attendancePhotos, attendances, clinicalNotes, clinicAuditLog,
  closeDatabase, contracts, whatsappDeliveries, contractVersions, crmOpportunities, crmOpportunityEvents, events, followupContracts, followupItems,
  followups, followupSnapshots, getDatabase, migrateDatabase, patientAttachments, patientPendingOperations, patientProblems, patients, payments, procedures, recoveryActions,
  signatureParticipants, signatureProcesses, publicConsents, quotes,
} from '@clinicare/db';
import { app } from './app';
import { civilDateOf } from './civil-date';
import { PATIENT_TABLES } from './patient-removal';
import {
  addIntegrationMember, assertSafeIntegrationDatabase, cleanupIntegrationClinics, grantIntegrationPlan, integration,
  provisionIntegrationClinic, type IntegrationClinic,
} from './integration-support';

type Headers_ = Record<string, string>;

const tenantIds: string[] = [];
const db = () => getDatabase();

async function call(headers: Headers_, method: string, path: string, body?: unknown) {
  const response = await app.request(path, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await response.text();
  return { status: response.status, body: text.startsWith('{') || text.startsWith('[') ? JSON.parse(text) : text };
}

async function ok(headers: Headers_, method: string, path: string, body?: unknown) {
  const response = await call(headers, method, path, body);
  expect({ method, path, status: response.status, body: response.status < 300 ? undefined : response.body }).toEqual({ method, path, status: response.status < 300 ? response.status : 200, body: undefined });
  return response.body;
}

async function clinic(label: string) {
  const created = await provisionIntegrationClinic(app, `removal-${label}`);
  tenantIds.push(created.tenantId);
  await grantIntegrationPlan(created.tenantId, 'pro');
  return created;
}

const newPatient = async (own: IntegrationClinic, fullName: string, data: Record<string, unknown> = {}) =>
  (await ok(own.headers(), 'POST', '/api/patients', { fullName, ...data })).id as string;

async function newProcedure(tenantId: string, priceCents = 10_000) {
  const id = crypto.randomUUID();
  await db().insert(procedures).values({ id, tenantId, name: `Procedimento ${id.slice(0, 8)}`, durationMinutes: 30, priceCents, sessionSchema: { type: 'object', properties: {} } });
  return id;
}

/** Atendimento avulso de hoje (R$ 100,00) com R$ 40,00 pagos: acompanhamento concluído com saldo. */
async function attended(own: IntegrationClinic, patientId: string) {
  const procedureId = await newProcedure(own.tenantId);
  const attendance = await ok(own.headers(), 'POST', '/api/attendances', { patientId, procedureId });
  const followupId = attendance.followupId as string;
  const payment = await ok(own.headers(), 'POST', '/api/payments', { followupId, amountCents: 4_000, method: 'pix', idempotencyKey: crypto.randomUUID() });
  return { procedureId, attendanceId: attendance.id as string, followupId, paymentId: payment.id as string };
}

/** O banco exige motivo e data junto do cancelamento. */
const cancelled = () => ({ status: 'cancelled', cancellationReason: 'teste', cancelledAt: new Date() });

/** Acompanhamento gravado direto, com um contrato aplicado. */
async function followupWithContract(tenantId: string, patientId: string, status: string, contractStatus: string, data: Partial<typeof followups.$inferInsert> = {}) {
  const followupId = crypto.randomUUID(), contractId = crypto.randomUUID(), followupContractId = crypto.randomUUID();
  await db().insert(followups).values({
    id: followupId, tenantId, patientId, offerType: 'combo', offerId: crypto.randomUUID(), offerNameSnapshot: 'Pacote com contrato', priceCents: 0, status,
    ...(status === 'cancelled' ? cancelled() : {}), ...(status === 'completed' ? { completedAt: new Date() } : {}), ...data,
  });
  await db().insert(contracts).values({ id: contractId, tenantId, title: 'Termo', kind: 'standard' });
  await db().insert(contractVersions).values({ tenantId, contractId, version: 1, content: 'Termo' });
  await db().insert(followupContracts).values({ id: followupContractId, tenantId, followupId, contractId, contractVersion: 1, titleSnapshot: 'Termo de consentimento', status: contractStatus });
  return { followupId, followupContractId };
}

async function anamnesisLink(own: IntegrationClinic, patientId: string, procedureId: string) {
  const anamnesisId = crypto.randomUUID();
  await db().insert(anamneses).values({ id: anamnesisId, tenantId: own.tenantId, title: 'Ficha de saúde' });
  await db().insert(anamnesisVersions).values({ tenantId: own.tenantId, anamnesisId, version: 1, schema: { type: 'object', properties: {} } });
  await db().insert(anamnesisProcedures).values({ tenantId: own.tenantId, anamnesisId, procedureId });
  const applied = await ok(own.headers(), 'POST', '/api/patient-anamneses', { patientId, anamnesisId, procedureId });
  const link = await ok(own.headers(), 'POST', '/api/anamnesis-requests', { patientAnamnesisId: applied.id });
  return { appliedId: applied.id as string, anamnesisId, token: (link.url as string).split('/').at(-1)! };
}

async function appointmentAt(tenantId: string, patientId: string, startsAt: Date, status = 'planned') {
  const id = crypto.randomUUID();
  await db().insert(appointments).values({ id, tenantId, patientId, startsAt, endsAt: new Date(startsAt.getTime() + 60_000), status });
  return id;
}

const archive = (headers: Headers_, id: string, body: unknown = { acceptOpenBalance: true }) => call(headers, 'POST', `/api/patients/${id}/archive`, body);
const idsOf = (rows: Array<{ id: string }>) => rows.map((row) => row.id);
const auditOf = (tenantId: string, patientId: string) => db().select().from(clinicAuditLog)
  .where(and(eq(clinicAuditLog.tenantId, tenantId), eq(clinicAuditLog.targetId, patientId))).orderBy(asc(clinicAuditLog.createdAt));
const month = () => civilDateOf(new Date()).slice(0, 7);
const report = (own: IntegrationClinic) => ok(own.headers(), 'GET', `/api/finance/report?month=${month()}`);
const board = async (own: IntegrationClinic) => idsOf((await ok(own.headers(), 'GET', '/api/crm/opportunities')).columns.flatMap((column: any) => column.opportunities));
const radarOpenBalances = async (own: IntegrationClinic) => (await ok(own.headers(), 'GET', '/api/crm/recovery'))
  .lists.find((list: any) => list.type === 'open_balance').items.map((item: any) => item.person.patientId as string);

const erase = (headers: Headers_, id: string, confirmName: unknown) => call(headers, 'POST', `/api/patients/${id}/erase`, { confirmName });

let quoteNumber = 0;
async function newQuote(tenantId: string, opportunityId: string, userId: string, status: 'draft' | 'sent' | 'accepted' | 'cancelled') {
  const id = crypto.randomUUID(), now = new Date();
  await db().insert(quotes).values({
    id, tenantId, number: ++quoteNumber, opportunityId, professionalUserId: userId, createdByUserId: userId, offerKind: 'procedures', offerSnapshot: {},
    subtotalCents: 1000, discountCents: 0, totalCents: 1000, depositCents: 0, paymentPlan: {}, validUntil: '2099-01-01', status,
    ...(status === 'sent' || status === 'accepted' ? { tokenHash: crypto.randomUUID(), sentAt: now } : {}),
    ...(status === 'accepted' ? { acceptedAt: now, consentVersion: LEGAL_VERSION, acceptanceCiphertext: 'x', acceptanceNonce: 'x', acceptanceKeyVersion: 1 } : {}),
    ...(status === 'cancelled' ? { cancelledAt: now } : {}),
  });
  return id;
}

/** Tudo o que um cadastro pode ter e ainda assim ser apagado. */
async function erasablePatient(own: IntegrationClinic, fullName: string) {
  const headers = own.headers();
  const userId = (await ok(headers, 'GET', '/api/auth/me')).user.id as string;
  const id = await newPatient(own, fullName);
  const procedureId = await newProcedure(own.tenantId);
  const startsAt = new Date(`${civilDateOf(new Date(Date.now() + 86_400_000))}T${String(8 + (quoteNumber % 10)).padStart(2, '0')}:00:00-03:00`);
  const appointment = await ok(headers, 'POST', '/api/appointments', { patientId: id, startsAt, endsAt: new Date(startsAt.getTime() + 1_800_000), items: [{ procedureId }], fitIn: true });
  await appointmentAt(own.tenantId, id, new Date(Date.now() - 86_400_000), 'cancelled');
  const link = await ok(headers, 'POST', `/api/appointments/${appointment.id}/confirmation-link`);
  await db().insert(whatsappDeliveries).values({ tenantId: own.tenantId, appointmentId: appointment.id, startsAt, status: 'sent' });
  const confirmationToken = (link.url as string).split('/').at(-1)!;
  const anamnesis = await anamnesisLink(own, id, procedureId);
  await ok({ 'content-type': 'application/json' }, 'PUT', `/public/anamnesis/${anamnesis.token}/draft`, { draft: {}, consent: true, consentVersion: LEGAL_VERSION });
  const opportunity = await ok(headers, 'POST', '/api/crm/opportunities', { name: fullName, origin: 'referral', patientId: id });
  const removed = await ok(headers, 'POST', '/api/crm/opportunities', { name: fullName, origin: 'referral', patientId: id });
  await ok(headers, 'DELETE', `/api/crm/opportunities/${removed.id}`);
  await db().insert(publicConsents).values({ tenantId: own.tenantId, context: 'site', documentVersion: LEGAL_VERSION, opportunityId: opportunity.id });
  await newQuote(own.tenantId, opportunity.id, userId, 'draft');
  await newQuote(own.tenantId, opportunity.id, userId, 'sent');
  await newQuote(own.tenantId, removed.id, userId, 'cancelled');
  await db().insert(recoveryActions).values({
    tenantId: own.tenantId, type: 'no_show_risk', itemKey: `no_show_risk:${appointment.id}`, cycle: '1', patientId: id, appointmentId: appointment.id, action: 'contacted', actorUserId: userId,
  });
  await db().insert(patientPendingOperations).values({ tenantId: own.tenantId, patientId: id, kind: 'followup' });
  return { id, appointmentId: appointment.id as string, confirmationToken, anamnesisToken: anamnesis.token };
}

const ERASED = {
  consents: 2, appointmentConfirmations: 1, appointmentItems: 1, recoveryActions: 1, quotes: 3, opportunityEvents: 2, opportunities: 2, appointments: 2,
  anamneses: 1, pendingOperations: 1, whatsappDeliveries: 1,
};

/** As tabelas em que o id ainda aparece, em qualquer coluna de texto, id ou JSON. */
async function tablesHolding(id: string) {
  const { rows } = await db().execute(sql`select c.table_name as "table", c.column_name as "column" from information_schema.columns c
    join information_schema.tables t using (table_schema, table_name)
    where t.table_type = 'BASE TABLE' and c.data_type in ('uuid', 'text', 'jsonb', 'json', 'ARRAY', 'character varying')
      and c.table_schema = (select n.nspname from pg_class k join pg_namespace n on n.oid = k.relnamespace where k.oid = 'patients'::regclass)`);
  const found = new Set<string>();
  for (const { table, column } of rows as Array<{ table: string; column: string }>) {
    const hit = await db().execute(sql`select 1 from ${sql.identifier(table)} where ${sql.identifier(column)}::text like ${`%${id}%`} limit 1`);
    if (hit.rows.length) found.add(table);
  }
  return [...found].sort();
}

integration('arquivar paciente com PostgreSQL', () => {
  let main: IntegrationClinic;
  let other: IntegrationClinic;

  beforeAll(async () => {
    assertSafeIntegrationDatabase();
    await migrateDatabase();
    main = await clinic('main');
    other = await clinic('other');
  });

  afterAll(async () => {
    await db().transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.purging_applied_document', 'on', true)`);
      await tx.update(appliedDocuments).set({ currentRevisionId: null }).where(inArray(appliedDocuments.tenantId, tenantIds));
      await tx.delete(appliedDocumentRevisions).where(inArray(appliedDocumentRevisions.tenantId, tenantIds));
      await tx.delete(appliedDocuments).where(inArray(appliedDocuments.tenantId, tenantIds));
    });
    for (const table of [
      publicConsents, patientAttachments, clinicalNotes, patientProblems, attendanceApplications, attendancePhotos, recoveryActions, quotes, crmOpportunityEvents, crmOpportunities, appointmentConfirmations, whatsappDeliveries, appointmentItems,
      attendances, appointments, payments, appliedAnamneses, signatureParticipants, signatureProcesses, followupContracts, followupItems,
      followupSnapshots, followups, events, anamnesisProcedures, anamnesisVersions, anamneses, contractVersions, contracts, procedures,
      patientPendingOperations, patients,
    ]) await db().delete(table).where(inArray(table.tenantId, tenantIds));
    await cleanupIntegrationClinics(tenantIds);
    await closeDatabase();
  });

  it('só o administrador da própria clínica arquiva, reativa e vê os arquivados', async () => {
    const id = await newPatient(main, 'Paula Papéis');
    for (const role of ['reception', 'professional'] as const) {
      const member = await addIntegrationMember(app, main.tenantId, role);
      for (const [method, path] of [['GET', `/api/patients/${id}/removal`], ['POST', `/api/patients/${id}/archive`], ['POST', `/api/patients/${id}/unarchive`], ['GET', '/api/patients?archived=true']] as const) {
        expect({ role, path, ...await call(member.headers, method, path) }).toMatchObject({ role, path, status: 403, body: { code: 'CLINIC_PERMISSION_REQUIRED' } });
      }
    }
    for (const patientId of [id, crypto.randomUUID(), 'nao-e-uuid']) {
      expect((await call(other.headers(), 'GET', `/api/patients/${patientId}/removal`)).status).toBe(404);
      expect((await archive(other.headers(), patientId)).status).toBe(404);
      expect((await call(other.headers(), 'POST', `/api/patients/${patientId}/unarchive`)).status).toBe(404);
    }
    expect(await ok(main.headers(), 'GET', `/api/patients/${id}`)).toMatchObject({ active: true });
    // A rota antiga deixou de existir: uma aba antiga recebe erro e nada muda.
    expect((await call(main.headers(), 'DELETE', `/api/patients/${id}`)).status).toBe(403);
    expect(await ok(main.headers(), 'GET', `/api/patients/${id}`)).toMatchObject({ active: true });
  });

  it('diz o que cabe, bloqueia o que está em aberto e pede a confirmação do saldo', async () => {
    const id = await newPatient(main, 'Bruna Bloqueios');
    expect(await ok(main.headers(), 'GET', `/api/patients/${id}/removal`)).toEqual({
      archived: false, action: 'erase', records: { attendances: 0, followups: 0, payments: 0, answeredAnamneses: 0, clinicalNotes: 0, problems: 0, attachments: 0, acceptedQuotes: 0 },
      pending: [], openBalanceCents: 0, anamnesisLinks: 0,
      removes: { consents: 0, appointmentConfirmations: 0, appointmentItems: 0, recoveryActions: 0, quotes: 0, opportunityEvents: 0, opportunities: 0, appointments: 0, anamneses: 0, pendingOperations: 0, whatsappDeliveries: 0 },
    });

    await attended(main, id);
    const { followupId, followupContractId } = await followupWithContract(main.tenantId, id, 'idle', 'pending', { priceCents: 5_000 });
    const appointmentId = await appointmentAt(main.tenantId, id, new Date(Date.now() + 86_400_000));
    const [operation] = await db().insert(patientPendingOperations).values({ tenantId: main.tenantId, patientId: id, kind: 'followup' }).returning();
    const pending = [
      { type: 'followup', id: followupId, label: 'Pacote com contrato' },
      { type: 'contract', id: followupContractId, label: 'Termo de consentimento', followupId },
      { type: 'appointment', id: appointmentId },
      { type: 'operation', id: operation!.id, label: 'followup' },
    ];
    expect(await ok(main.headers(), 'GET', `/api/patients/${id}/removal`)).toMatchObject({
      action: 'archive', records: { attendances: 1, followups: 2, payments: 1, answeredAnamneses: 0, clinicalNotes: 0, problems: 0, attachments: 0, acceptedQuotes: 0 }, openBalanceCents: 11_000, pending,
    });
    expect(await archive(main.headers(), id)).toMatchObject({ status: 409, body: { code: 'PATIENT_HAS_PENDING', pending } });

    await db().update(followups).set(cancelled()).where(eq(followups.id, followupId));
    await db().update(appointments).set({ status: 'cancelled' }).where(eq(appointments.id, appointmentId));
    await db().update(patientPendingOperations).set({ resolvedAt: new Date() }).where(eq(patientPendingOperations.id, operation!.id));
    for (const body of [{}, { acceptOpenBalance: 'true' }, null]) {
      expect(await archive(main.headers(), id, body)).toMatchObject({ status: 409, body: { code: 'PATIENT_HAS_BALANCE', openBalanceCents: 6_000 } });
    }
    expect(await ok(main.headers(), 'GET', `/api/patients/${id}`)).toMatchObject({ active: true });
    expect(await auditOf(main.tenantId, id)).toEqual([]);

    expect(await archive(main.headers(), id)).toMatchObject({ status: 200, body: { id, active: false } });
    expect(await archive(main.headers(), id)).toMatchObject({ status: 409, body: { code: 'PATIENT_ARCHIVED' } });
    const audit = await auditOf(main.tenantId, id);
    expect(audit).toMatchObject([{ action: 'patient.archive', targetType: 'patient', detail: { openBalanceCents: 6_000, revokedAnamnesisLinks: 0 } }]);
    expect(JSON.stringify(audit)).not.toContain('Bruna');
    expect(await ok(main.headers(), 'GET', `/api/patients/${id}/removal`)).toMatchObject({ archived: true, action: 'unarchive' });
  });

  it('evolução e problema, mesmo anulados ou resolvidos, impedem apagar', async () => {
    const headers = main.headers();
    const noted = await newPatient(main, 'Nora Evolução');
    const note = await ok(headers, 'POST', `/api/patients/${noted}/clinical-notes`, { content: 'Avaliação', occurredAt: new Date().toISOString() });
    await ok(headers, 'POST', `/api/clinical-notes/${note.id}/void`, { reason: 'engano' });
    const listed = await newPatient(main, 'Pia Problema');
    const problem = await ok(headers, 'POST', `/api/patients/${listed}/problems`, { kind: 'allergy', content: 'Látex' });
    await ok(headers, 'POST', `/api/patient-problems/${problem.id}/resolve`);

    expect(await ok(headers, 'GET', `/api/patients/${noted}/removal`)).toMatchObject({ action: 'archive', records: { clinicalNotes: 1, problems: 0 } });
    expect(await ok(headers, 'GET', `/api/patients/${listed}/removal`)).toMatchObject({ action: 'archive', records: { clinicalNotes: 0, problems: 1 } });
  });

  it('anexo, mesmo excluído, impede apagar', async () => {
    const adminId = (await ok(main.headers(), 'GET', '/api/auth/me')).user.id as string;
    const id = await newPatient(main, 'Alda Anexo');
    const sealed = { ciphertext: 'x', nonce: 'x', version: 1 };
    await db().insert(patientAttachments).values({
      id: crypto.randomUUID(), tenantId: main.tenantId, patientId: id, category: 'exam', objectKey: crypto.randomUUID(), contentType: 'application/pdf', contentSize: 1, contentHash: 'a'.repeat(64),
      titleCiphertext: sealed.ciphertext, titleNonce: sealed.nonce, titleKeyVersion: sealed.version, uploadedByUserId: adminId,
      deletedAt: new Date(), deletedByUserId: adminId, deleteReasonCiphertext: sealed.ciphertext, deleteReasonNonce: sealed.nonce, deleteReasonKeyVersion: sealed.version,
    });
    expect(await ok(main.headers(), 'GET', `/api/patients/${id}/removal`)).toMatchObject({ action: 'archive', records: { attachments: 1, attendances: 0 } });
  });

  it('o arquivado sai das operações correntes, e o recebido e o produzido ficam', async () => {
    const own = await clinic('readers');
    const headers = own.headers();
    const reception = await addIntegrationMember(app, own.tenantId, 'reception');
    const adminId = (await ok(headers, 'GET', '/api/auth/me')).user.id as string;
    const stays = await newPatient(own, 'Sônia Fica');
    const goes = await newPatient(own, 'Gilda Sai', { phone: '85911112222' });
    await attended(own, stays);
    const { followupId } = await attended(own, goes);
    await appointmentAt(own.tenantId, goes, new Date(), 'confirmed');
    const opportunity = (await ok(headers, 'POST', '/api/crm/opportunities', { patientId: goes })).id as string;
    const eventId = crypto.randomUUID();
    await db().insert(events).values({ id: eventId, tenantId: own.tenantId, name: 'Dia da pele', eventDate: '2026-01-10' });
    await followupWithContract(own.tenantId, goes, 'cancelled', 'cancelled', { offerType: 'event', offerId: eventId, eventId, eventDate: '2026-01-10' });

    const before = await report(own);
    expect(before.receivableCents).toBe(12_000);
    const beforeToday = await ok(headers, 'GET', '/api/dashboard/today');
    expect(beforeToday.payments).toMatchObject({ receivedTodayCents: 8_000, receivableTotalCents: 12_000 });
    expect(beforeToday.agenda.map((item: any) => item.patient.id)).toEqual([goes]);
    expect(await radarOpenBalances(own)).toContain(goes);
    expect(await board(own)).toEqual([opportunity]);

    expect((await archive(headers, goes)).status).toBe(200);

    expect(idsOf(await ok(headers, 'GET', '/api/patients'))).toEqual([stays]);
    for (const query of ['Gilda', '85911112222']) expect(await ok(headers, 'GET', `/api/patients?query=${query}`)).toEqual([]);
    expect(idsOf(await ok(headers, 'GET', '/api/patients?archived=true'))).toEqual([goes]);
    expect(idsOf(await ok(headers, 'GET', '/api/patients?archived=true&query=85911112222'))).toEqual([goes]);
    expect(await ok(headers, 'GET', `/api/patients/${goes}`)).toMatchObject({ active: false });
    expect((await call(reception.headers, 'GET', `/api/patients/${goes}`)).status).toBe(404);

    expect((await ok(headers, 'GET', '/api/followups')).map((row: any) => row.patientId)).toEqual([stays]);
    expect((await ok(headers, 'GET', `/api/followups?patientId=${goes}`)).map((row: any) => row.patientId)).toEqual([goes, goes]);
    expect(await ok(headers, 'GET', '/api/followups?patientId=nao-e-uuid')).toEqual([]);
    expect(await ok(headers, 'GET', `/api/followups/${followupId}`)).toMatchObject({ patientId: goes });
    expect(await ok(headers, 'GET', '/api/appointments')).toEqual([]);

    const after = await report(own);
    expect(after.receivableCents).toBe(6_000);
    expect({ ...after, receivableCents: before.receivableCents }).toEqual(before);
    const today = await ok(headers, 'GET', '/api/dashboard/today');
    expect(today.agenda).toEqual([]);
    expect(today.payments).toMatchObject({ receivedTodayCents: 8_000, receivableTotalCents: 6_000 });
    expect(today.payments.receivables.map((row: any) => row.patientId)).toEqual([stays]);
    expect(await radarOpenBalances(own)).toEqual([stays]);
    expect(await board(own)).toEqual([]);
    expect((await call(headers, 'GET', `/api/crm/opportunities/${opportunity}`)).status).toBe(404);
    expect((await ok(headers, 'GET', '/api/events')).find((event: any) => event.id === eventId).enrolledPatients).toEqual([]);

    // O que já foi produzido e recebido continua no repasse, com o nome.
    const commission = await ok(headers, 'GET', `/api/finance/commissions/${adminId}?month=${month()}`);
    expect(commission.lines.map((line: any) => line.patientName).sort()).toEqual(['Gilda Sai', 'Sônia Fica']);
    expect((await ok(headers, 'GET', `/api/patients/${goes}/history`)).patient).toMatchObject({ id: goes, active: false });
    expect((await call(headers, 'GET', `/api/patients/${goes}/relationship`)).status).toBe(200);
    expect((await app.request(`/api/patients/${goes}/export`, { headers })).status).toBe(200);
  });

  it('pendências de quem foi desativado antes desta versão também saem do painel, da agenda e das assinaturas', async () => {
    const own = await clinic('legacy');
    const headers = own.headers();
    const id = await newPatient(own, 'Antiga Desativada');
    const { followupContractId } = await followupWithContract(own.tenantId, id, 'active', 'pending');
    const [process] = await db().insert(signatureProcesses).values({ tenantId: own.tenantId, followupContractId }).returning();
    await db().insert(signatureParticipants).values({ tenantId: own.tenantId, processId: process!.id, role: 'professional' });
    await appointmentAt(own.tenantId, id, new Date(Date.now() - 3 * 86_400_000));
    await appointmentAt(own.tenantId, id, new Date(Date.now() + 86_400_000));
    const todo = async () => (await ok(headers, 'GET', '/api/dashboard/today')).todo.map((item: any) => item.type);
    expect(await ok(headers, 'GET', '/api/signature-pending')).toHaveLength(1);
    expect(await todo()).toEqual(expect.arrayContaining(['overdue_appointments', 'representative_signatures']));

    await db().update(patients).set({ deletedAt: new Date() }).where(eq(patients.id, id));
    expect(await ok(headers, 'GET', '/api/signature-pending')).toEqual([]);
    expect(await ok(headers, 'GET', '/api/appointments')).toEqual([]);
    expect(await todo()).toEqual([]);
    expect(await ok(headers, 'GET', `/api/patients/${id}/removal`)).toMatchObject({ archived: true, pending: [{ type: 'followup' }, { type: 'contract' }, { type: 'appointment' }, { type: 'appointment' }] });
  });

  it('revoga os links de anamnese, e o de quem já estava desativado também não vale', async () => {
    const id = await newPatient(main, 'Lia Link');
    const legacy = await newPatient(main, 'Legado Link');
    const { token, appliedId } = await anamnesisLink(main, id, await newProcedure(main.tenantId));
    const old = await anamnesisLink(main, legacy, await newProcedure(main.tenantId));
    expect((await call({}, 'GET', `/public/anamnesis/${token}`)).status).toBe(200);
    expect(await ok(main.headers(), 'GET', `/api/patients/${id}/removal`)).toMatchObject({ action: 'erase', anamnesisLinks: 1 });

    expect((await archive(main.headers(), id)).status).toBe(200);
    await db().update(patients).set({ deletedAt: new Date() }).where(eq(patients.id, legacy));

    for (const link of [token, old.token]) {
      expect((await call({}, 'GET', `/public/anamnesis/${link}`)).status).toBe(404);
      expect((await call({ 'content-type': 'application/json' }, 'PUT', `/public/anamnesis/${link}/draft`, { draft: { a: 1 }, consent: true, consentVersion: LEGAL_VERSION })).status).toBe(404);
      expect((await call({ 'content-type': 'application/json' }, 'POST', `/public/anamnesis/${link}/submit`, { answers: { a: 1 }, consent: true, consentVersion: LEGAL_VERSION })).status).toBe(409);
    }
    const [stored] = await db().select().from(appliedAnamneses).where(eq(appliedAnamneses.id, appliedId));
    expect(stored).toMatchObject({ requestTokenHash: null, requestExpiresAt: null, submittedAt: null });
    expect((await auditOf(main.tenantId, id))[0]!.detail).toEqual({ openBalanceCents: 0, revokedAnamnesisLinks: 1 });
  });

  it('a ficha do arquivado é só leitura', async () => {
    const own = await clinic('readonly');
    const headers = own.headers();
    const id = await newPatient(own, 'Leda Leitura', { phone: '85933334444' });
    const { procedureId, attendanceId, followupId, paymentId } = await attended(own, id);
    const link = await anamnesisLink(own, id, procedureId);
    const answered = await anamnesisLink(own, id, await newProcedure(own.tenantId));
    await ok(headers, 'POST', `/api/patient-anamneses/${answered.appliedId}/answers`, { answers: { a: 1 } });
    const upload = await ok(headers, 'POST', '/api/uploads/presign', { attendanceId, contentType: 'image/png', size: 10 });
    expect(ownsObjectKey({ tenantId: own.tenantId, patientId: id, kind: 'fotos-de-atendimento' }, upload.objectKey)).toBe(true);
    // Como a tela: a foto só é salva depois de o arquivo estar no storage.
    expect((await fetch(upload.uploadUrl, { method: 'PUT', headers: { 'content-type': 'image/png' }, body: 'imagem png' })).ok).toBe(true);
    const photo = { objectKey: upload.objectKey, uploadToken: upload.uploadToken, phase: 'before' };
    const photoId = (await ok(headers, 'POST', `/api/attendances/${attendanceId}/photos`, photo)).id;
    const cancelledAppointment = await appointmentAt(own.tenantId, id, new Date(Date.now() + 86_400_000), 'cancelled');
    const { followupContractId } = await followupWithContract(own.tenantId, id, 'completed', 'failed');
    // Como ficava quem a rota antiga desativava: acompanhamento ainda aberto.
    const open = await followupWithContract(own.tenantId, id, 'cancelled', 'cancelled');
    await db().update(followupContracts).set({ renderedPdfObjectKey: crypto.randomUUID(), renderedPdfHash: 'a'.repeat(64), renderedPdfSize: 10, renderedPdfContentType: 'application/pdf' })
      .where(eq(followupContracts.id, followupContractId));
    const documentId = crypto.randomUUID(), revisionId = crypto.randomUUID(), objectKey = crypto.randomUUID();
    await db().transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.constructing_applied_document', 'on', true)`);
      await tx.insert(appliedDocuments).values({ id: documentId, tenantId: own.tenantId, followupContractId, originalObjectKey: objectKey, originalHash: 'a'.repeat(64), originalSize: 10 });
      await tx.insert(appliedDocumentRevisions).values({ id: revisionId, tenantId: own.tenantId, documentId, version: 1, objectKey, contentHash: 'a'.repeat(64), contentSize: 10 });
      await tx.update(appliedDocuments).set({ currentRevisionId: revisionId }).where(eq(appliedDocuments.id, documentId));
    });
    const opportunity = (await ok(headers, 'POST', '/api/crm/opportunities', { patientId: id })).id as string;
    expect((await archive(headers, id)).status).toBe(200);
    await db().update(followups).set({ status: 'active', cancellationReason: null, cancelledAt: null }).where(eq(followups.id, open.followupId));
    const snapshot = async () => ({
      attendances: await db().select().from(attendances).where(eq(attendances.patientId, id)),
      followups: await db().select().from(followups).where(eq(followups.patientId, id)).orderBy(asc(followups.id)),
      payments: await db().select().from(payments).where(eq(payments.tenantId, own.tenantId)),
      appointments: await db().select().from(appointments).where(eq(appointments.patientId, id)),
      anamneses: await db().select().from(appliedAnamneses).where(eq(appliedAnamneses.patientId, id)).orderBy(asc(appliedAnamneses.id)),
      photos: await db().select().from(attendancePhotos).where(eq(attendancePhotos.tenantId, own.tenantId)),
      patient: await db().select().from(patients).where(eq(patients.id, id)),
    });
    const stored = await snapshot();

    const writes: Array<[string, string, unknown?]> = [
      ['PUT', `/api/patients/${id}`, { fullName: 'Outro Nome' }],
      ['POST', '/api/appointments', { patientId: id, startsAt: new Date(Date.now() + 86_400_000), endsAt: new Date(Date.now() + 90_000_000), items: [{ procedureId }] }],
      ['PATCH', `/api/appointments/${cancelledAppointment}`, { startsAt: new Date(Date.now() + 172_800_000), endsAt: new Date(Date.now() + 176_400_000) }],
      ['POST', '/api/attendances', { patientId: id, procedureId }],
      ['PATCH', `/api/attendances/${attendanceId}`, { notes: 'depois de arquivar' }],
      ['PATCH', `/api/attendances/${attendanceId}/cancel`, { reason: 'engano' }],
      ['POST', '/api/uploads/presign', { attendanceId, contentType: 'image/png', size: 10 }],
      ['POST', `/api/attendances/${attendanceId}/photos`, photo],
      ['DELETE', `/api/attendances/${attendanceId}/photos/${photoId}`],
      ['PUT', `/api/attendances/${attendanceId}/applications`, { version: 0, points: [] }],
      ['POST', '/api/followups', { patientId: id, offerType: 'combo', offerId: crypto.randomUUID() }],
      ['PATCH', `/api/followups/${open.followupId}/state`, { status: 'completed' }],
      ['POST', `/api/followups/${open.followupId}/cancel`, { reason: 'engano' }],
      ['POST', `/api/followups/${open.followupId}/items/${crypto.randomUUID()}/cancel`],
      ['POST', '/api/payments', { followupId, amountCents: 100, method: 'pix', idempotencyKey: crypto.randomUUID() }],
      ['DELETE', `/api/payments/${paymentId}`, { reason: 'engano' }],
      ['POST', '/api/payments/pix-charge', { followupId, amountCents: 100 }],
      ['POST', '/api/patient-anamneses', { patientId: id, anamnesisId: link.anamnesisId, procedureId }],
      ['POST', '/api/anamnesis-requests', { patientAnamnesisId: link.appliedId }],
      ['PUT', `/api/anamnesis-requests/${link.appliedId}/refresh`],
      ['POST', `/api/patient-anamneses/${link.appliedId}/answers`, { answers: { a: 1 } }],
      ['POST', `/api/anamnesis-responses/${answered.appliedId}/notes`, { content: 'nota' }],
      ['POST', `/api/followup-contracts/${followupContractId}/generate`],
      ['POST', `/api/followup-contracts/${followupContractId}/retry`],
      ['POST', `/api/followup-contracts/${followupContractId}/reprocess`],
      ['POST', `/api/followup-contracts/${followupContractId}/documents`, {}],
      ['DELETE', `/api/applied-documents/${documentId}`],
      ['POST', '/api/crm/recovery/actions', { key: `open_balance:${followupId}`, action: 'contacted' }],
    ];
    for (const [method, path, body] of writes) {
      expect({ method, path, ...await call(headers, method, path, body) }).toMatchObject({ method, path, status: 409, body: { code: 'PATIENT_ARCHIVED' } });
    }
    // No CRM o vínculo tem código próprio, e a oportunidade que já era dele não muda.
    expect(await call(headers, 'POST', '/api/crm/opportunities', { name: 'Nova', patientId: id })).toMatchObject({ status: 409, body: { code: 'CRM_PATIENT_INACTIVE' } });
    for (const [method, path, body] of [
      ['PATCH', `/api/crm/opportunities/${opportunity}`, { notes: 'x' }], ['POST', `/api/crm/opportunities/${opportunity}/move`, { stage: 'quote' }],
      ['DELETE', `/api/crm/opportunities/${opportunity}`, undefined],
    ] as const) expect({ method, path, status: (await call(headers, method, path, body)).status }).toEqual({ method, path, status: 404 });
    expect(await snapshot()).toEqual(stored);
    // Ler continua: pagamentos, recibo e documento.
    expect(await ok(headers, 'GET', `/api/followups/${followupId}/payments`)).toHaveLength(1);
    await ok(headers, 'GET', `/api/payments/${paymentId}/receipt`);
    expect(await ok(headers, 'GET', `/api/followup-contracts/${followupContractId}/documents`)).toHaveLength(1);
  });

  it('reativa, recusando quando o contato já está em outro cadastro ativo', async () => {
    const own = await clinic('unarchive');
    const headers = own.headers();
    const contacts = { phone: '85955556666', email: 'volta@example.test', cpf: '390.533.447-05' };
    const id = await newPatient(own, 'Vera Volta', contacts);
    await attended(own, id);
    expect((await archive(headers, id)).status).toBe(200);
    expect((await report(own)).receivableCents).toBe(0);
    const unarchive = () => call(headers, 'POST', `/api/patients/${id}/unarchive`);

    const taken = await newPatient(own, 'Nova Dona', { phone: contacts.phone, cpf: contacts.cpf });
    expect(await unarchive()).toMatchObject({ status: 409, body: { code: 'PATIENT_CONTACT_IN_USE', fields: { phone: expect.any(String), cpf: expect.any(String) } } });
    expect((await unarchive()).body.fields).not.toHaveProperty('email');
    expect(await ok(headers, 'GET', `/api/patients/${id}`)).toMatchObject({ active: false });

    expect((await archive(headers, taken)).status).toBe(200);
    expect(await unarchive()).toMatchObject({ status: 200, body: { id, active: true } });
    expect(await unarchive()).toMatchObject({ status: 200, body: { id, active: true } });
    expect((await auditOf(own.tenantId, id)).map((row) => row.action)).toEqual(['patient.archive', 'patient.unarchive']);
    expect(idsOf(await ok(headers, 'GET', '/api/patients'))).toEqual([id]);
    expect((await report(own)).receivableCents).toBe(6_000);
  });

  it('arquivar não corre junto com um agendamento novo', async () => {
    const own = await clinic('race');
    const headers = own.headers();
    const procedureId = await newProcedure(own.tenantId);
    for (let round = 0; round < 5; round++) {
      const id = await newPatient(own, `Corrida ${round}`);
      const startsAt = new Date(Date.now() + 86_400_000);
      const [archived, scheduled] = await Promise.all([
        archive(headers, id),
        call(headers, 'POST', '/api/appointments', { patientId: id, startsAt, endsAt: new Date(startsAt.getTime() + 3_600_000), items: [{ procedureId }] }),
      ]);
      expect([`200 409`, `409 201`]).toContain(`${archived.status} ${scheduled.status}`);
    }
  });

  it('toda tabela ligada ao paciente está classificada: impede apagar ou é apagada junto', async () => {
    const { rows } = await db().execute(sql`with recursive fk as (
        select conrelid as child, confrelid as parent, confdeltype from pg_constraint where contype = 'f'
      ), linked(oid) as (
        select 'patients'::regclass::oid union select fk.child from fk join linked on fk.parent = linked.oid
      )
      select c.relname as child, p.relname as parent, fk.confdeltype as "onDelete"
      from fk join pg_class c on c.oid = fk.child join pg_class p on p.oid = fk.parent
      where fk.child in (select oid from linked) and fk.parent in (select oid from linked)`);
    const edges = rows as Array<{ child: string; parent: string; onDelete: string }>;
    const tables = [...new Set(edges.map((edge) => edge.child))].filter((table) => table !== 'patients').sort();
    const { blocking, covered, erased } = PATIENT_TABLES;
    // Tabela nova ligada ao paciente: classifique em `PATIENT_TABLES` e, se for apagada junto, em que ordem.
    expect(tables).toEqual([...blocking, ...covered, ...erased].sort());
    // O pagamento aponta para o agendamento, que o apagar remove: quem impede é o próprio pagamento.
    expect(edges).toContainEqual({ child: 'payments', parent: 'appointments', onDelete: 'a' });
    // Cascatas que já existiam, as duas debaixo do que impede apagar (e a das observações ainda tem o gatilho de só
    // acrescentar). As dos envios pelo WhatsApp são para uma versão anterior, que não os conhece, ainda apagar depois de
    // um rollback; a do contrato também está debaixo do acompanhamento.
    // O apagar não conta com nenhuma: uma nova precisa ser vista aqui.
    expect(edges.filter((edge) => edge.onDelete !== 'a').map((edge) => `${edge.child}>${edge.parent}`).sort())
      .toEqual(['applied_anamnesis_notes>applied_anamneses', 'applied_document_revisions>applied_documents', 'whatsapp_contract_deliveries>followup_contracts', 'whatsapp_deliveries>appointments']);
    // O que só se diz coberto não pode pender de algo que o apagar remove.
    const holds = new Set([...blocking, ...covered]);
    expect(edges.filter((edge) => covered.includes(edge.child) && !holds.has(edge.parent)).map((edge) => `${edge.child}>${edge.parent}`))
      .toEqual(['applied_anamnesis_notes>applied_anamneses']);
    // Ligada direto ao paciente, não há como estar coberta: ou é contada, ou é apagada.
    expect(edges.filter((edge) => edge.parent === 'patients' && covered.includes(edge.child))).toEqual([]);
    // Nada que é apagado guarda objeto no storage; se passar a guardar, o objeto precisa ir para a fila de limpeza.
    const objects = await db().execute(sql`select table_name from information_schema.columns where column_name like '%object_key%'`);
    expect((objects.rows as Array<{ table_name: string }>).filter((row) => erased.includes(row.table_name))).toEqual([]);
  });

  it('apaga o cadastro e tudo o que aponta para ele, sem deixar o id em nenhuma tabela', async () => {
    const own = await clinic('erase');
    const headers = own.headers();
    const gone = await erasablePatient(own, 'Érica Engano da Silva');
    const kept = await erasablePatient(own, 'Keila Fica');

    const preview = await ok(headers, 'GET', `/api/patients/${gone.id}/removal`);
    expect(preview).toMatchObject({ action: 'erase', archived: false, removes: ERASED });

    for (const role of ['reception', 'professional'] as const) {
      const member = await addIntegrationMember(app, own.tenantId, role);
      expect((await erase(member.headers, gone.id, 'Érica Engano da Silva')).status).toBe(403);
    }
    expect((await erase(other.headers(), gone.id, 'Érica Engano da Silva')).status).toBe(404);
    for (const name of [undefined, '', 'Érica', 'Erica Engano da Silva', 'Keila Fica']) {
      expect(await erase(headers, gone.id, name)).toMatchObject({ status: 400, body: { code: 'CONFIRMATION_MISMATCH' } });
    }
    expect(await tablesHolding(gone.id)).toContain('patients');

    // Caixa e espaços a mais não contam.
    expect(await erase(headers, gone.id, '  érica  engano DA silva ')).toEqual({ status: 200, body: { erased: true, removed: ERASED } });
    expect(await tablesHolding(gone.id)).toEqual(['clinic_audit_log']);
    const [audit] = (await auditOf(own.tenantId, gone.id)).filter((row) => row.action === 'patient.erase');
    expect(audit!.detail).toEqual({ removed: ERASED });
    expect(JSON.stringify(audit)).not.toContain('Engano');

    expect((await erase(headers, gone.id, 'Érica Engano da Silva')).status).toBe(404);
    expect((await call(headers, 'GET', `/api/patients/${gone.id}/removal`)).status).toBe(404);
    expect((await call({ 'content-type': 'application/json' }, 'GET', `/public/appointment-confirmations/${gone.confirmationToken}`)).status).toBe(404);
    expect((await call({ 'content-type': 'application/json' }, 'GET', `/public/anamnesis/${gone.anamnesisToken}`)).status).toBe(404);
    // O outro paciente segue inteiro.
    expect(await ok(headers, 'GET', `/api/patients/${kept.id}/removal`)).toMatchObject({ action: 'erase', removes: ERASED });

    // Arquivado sem registro também se apaga.
    const archived = await newPatient(own, 'Ada Arquivada');
    expect((await archive(headers, archived)).status).toBe(200);
    expect((await erase(headers, archived, 'Ada Arquivada')).status).toBe(200);
    expect(await tablesHolding(archived)).toEqual(['clinic_audit_log']);
  });

  it('qualquer registro clínico ou financeiro, e o orçamento aceito, impedem apagar e nada é removido', async () => {
    const own = await clinic('erase-blocked');
    const headers = own.headers();
    const userId = (await ok(headers, 'GET', '/api/auth/me')).user.id as string;
    const cases: Array<[string, string, (id: string) => Promise<unknown>]> = [
      ['attendances', 'Atendida', (id) => attended(own, id)],
      ['followups', 'Acompanhamento Cancelado', (id) => db().insert(followups).values({
        tenantId: own.tenantId, patientId: id, offerType: 'combo', offerId: crypto.randomUUID(), offerNameSnapshot: 'Pacote', priceCents: 0, ...cancelled(),
      })],
      ['answeredAnamneses', 'Respondeu', async (id) => {
        const { token } = await anamnesisLink(own, id, await newProcedure(own.tenantId));
        await ok({ 'content-type': 'application/json' }, 'POST', `/public/anamnesis/${token}/submit`, { answers: {}, consent: true, consentVersion: LEGAL_VERSION });
      }],
      ['clinicalNotes', 'Evoluiu', (id) => ok(headers, 'POST', `/api/patients/${id}/clinical-notes`, { content: 'Avaliação', occurredAt: new Date().toISOString() })],
      ['problems', 'Alérgica', (id) => ok(headers, 'POST', `/api/patients/${id}/problems`, { kind: 'allergy', content: 'Látex' })],
      ['acceptedQuotes', 'Aceitou', async (id) => {
        const opportunity = await ok(headers, 'POST', '/api/crm/opportunities', { name: 'Aceitou', origin: 'referral', patientId: id });
        await newQuote(own.tenantId, opportunity.id, userId, 'accepted');
      }],
    ];
    for (const [record, name, seed] of cases) {
      const id = await newPatient(own, `${name} Souza`);
      const appointmentId = await appointmentAt(own.tenantId, id, new Date(Date.now() - 86_400_000), 'cancelled');
      await seed(id);
      const refused = await erase(headers, id, `${name} Souza`);
      expect([record, refused.status, refused.body.code]).toEqual([record, 409, 'PATIENT_HAS_RECORDS']);
      expect(refused.body.records[record]).toBeGreaterThan(0);
      expect(await db().select().from(patients).where(eq(patients.id, id))).toHaveLength(1);
      expect(await db().select().from(appointments).where(eq(appointments.id, appointmentId))).toHaveLength(1);
    }
  });

  it('arquivar cancela os orçamentos não aceitos e deixa o aceito', async () => {
    const own = await clinic('archive-quotes');
    const headers = own.headers();
    const userId = (await ok(headers, 'GET', '/api/auth/me')).user.id as string;
    const id = await newPatient(own, 'Quitéria Orçada');
    const statuses = [];
    for (const status of ['draft', 'sent', 'accepted'] as const) {
      const opportunity = await ok(headers, 'POST', '/api/crm/opportunities', { name: status, origin: 'referral', patientId: id });
      statuses.push(await newQuote(own.tenantId, opportunity.id, userId, status));
    }
    expect((await archive(headers, id)).status).toBe(200);
    const rows = await db().select().from(quotes).where(inArray(quotes.id, statuses));
    expect(statuses.map((quoteId) => rows.find((row) => row.id === quoteId)!.status)).toEqual(['cancelled', 'cancelled', 'accepted']);
    expect(await erase(headers, id, 'Quitéria Orçada')).toMatchObject({ status: 409, body: { records: { acceptedQuotes: 1 } } });
  });

  it('tabela desconhecida que aponte para o paciente desfaz tudo', async () => {
    const own = await clinic('erase-unknown');
    const gone = await erasablePatient(own, 'Tereza Desfeita');
    await db().execute(sql`create table erase_probe (tenant_id uuid not null, patient_id uuid not null, foreign key (tenant_id, patient_id) references patients (tenant_id, id))`);
    try {
      await db().execute(sql`insert into erase_probe values (${own.tenantId}, ${gone.id})`);
      expect((await erase(own.headers(), gone.id, 'Tereza Desfeita')).status).toBeGreaterThanOrEqual(400);
      expect(await ok(own.headers(), 'GET', `/api/patients/${gone.id}/removal`)).toMatchObject({ removes: ERASED });
    } finally {
      await db().execute(sql`drop table erase_probe`);
    }
  });

  it('apagar não corre junto com um atendimento, um agendamento, uma oportunidade ou uma confirmação', async () => {
    const own = await clinic('erase-race');
    const headers = own.headers();
    const procedureId = await newProcedure(own.tenantId);
    for (let round = 0; round < 6; round++) {
      const name = `Corrida ${round}`;
      const id = await newPatient(own, name);
      // Tudo amanhã: o link de confirmação só é gerado para o próximo dia com agendamento.
      const startsAt = new Date(`${civilDateOf(new Date(Date.now() + 86_400_000))}T${String(8 + round * 2).padStart(2, '0')}:00:00-03:00`);
      const booking = { patientId: id, startsAt, endsAt: new Date(startsAt.getTime() + 1_800_000), items: [{ procedureId }] };
      const appointment = await ok(headers, 'POST', '/api/appointments', { ...booking, fitIn: true });
      const token = ((await ok(headers, 'POST', `/api/appointments/${appointment.id}/confirmation-link`)).url as string).split('/').at(-1)!;
      const [erased, attendance, ...rest] = await Promise.all([
        erase(headers, id, name),
        // Só em metade das voltas, para o apagar também ganhar.
        round % 2 ? call(headers, 'POST', '/api/attendances', { patientId: id, procedureId }) : Promise.resolve(null),
        call(headers, 'POST', '/api/appointments', { ...booking, startsAt: new Date(startsAt.getTime() + 3_600_000), endsAt: new Date(startsAt.getTime() + 5_400_000) }),
        call(headers, 'POST', '/api/crm/opportunities', { name, origin: 'referral', patientId: id }),
        call({ 'content-type': 'application/json' }, 'POST', `/public/appointment-confirmations/${token}/confirm`, { consent: true, consentVersion: LEGAL_VERSION }),
      ]);
      expect([erased, attendance, ...rest].filter((response) => response && response.status >= 500)).toEqual([]);
      if (erased.status === 200) {
        // Quem perdeu não achou o paciente; o que entrou antes saiu junto. Nada sobra.
        expect(attendance?.status ?? 404).toBe(404);
        expect(await tablesHolding(id)).toEqual(['clinic_audit_log']);
      } else {
        expect([erased.status, erased.body.code, attendance?.status]).toEqual([409, 'PATIENT_HAS_RECORDS', 201]);
        expect(await db().select().from(appointments).where(eq(appointments.patientId, id))).toHaveLength(rest[0]!.status === 201 ? 2 : 1);
      }
    }
  }, 60_000);
});
