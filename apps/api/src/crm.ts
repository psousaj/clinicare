/**
 * CRM em Kanban (ADR 0014): etapas fixas, posição por vizinho e conversão que reaproveita o cadastro.
 * Telefone e texto livre sobre a pessoa são cifrados; a auditoria guarda só ids, estados e valores.
 */
import { and, asc, eq, gte, inArray, isNull, ne, or, sql, type SQL } from 'drizzle-orm';
import {
  buildPatientAad, buildProtectedAad, crmOpportunities, crmOpportunityEvents, decryptValue, encryptValue, getDatabase, normalizePhone, patients, procedures, quotes,
} from '@clinicare/db';
import type { ClinicSession } from './auth-routes';
import { recordClinicAudit } from './clinic-audit';
import { invalidInput } from './finance-input';
import { recordConsent } from './consents';
import { createPatient, findPatientsByContact, isUuid, validatePatientInput, type PatientInput, notOfArchivedPatient } from './patients';
import { quoteBadges } from './quote-reads';
import { memberNames } from './professionals';

export const OPPORTUNITY_STAGES = ['new', 'contacted', 'evaluation_scheduled', 'quote', 'won', 'lost'] as const;
export type OpportunityStage = (typeof OPPORTUNITY_STAGES)[number];
export const OPPORTUNITY_ORIGINS = ['manual', 'site', 'whatsapp', 'instagram', 'referral', 'other'] as const;
export type OpportunityOrigin = (typeof OPPORTUNITY_ORIGINS)[number];
export const LOST_REASONS = ['price', 'no_response', 'competitor', 'not_interested', 'timing', 'other'] as const;
export type LostReason = (typeof LOST_REASONS)[number];

/** As colunas encerradas mostram só o que foi movido nos últimos dias. */
const CLOSED_STAGES: readonly OpportunityStage[] = ['won', 'lost'];
const DEFAULT_CLOSED_DAYS = 30;
const MAX_CLOSED_DAYS = 3650;
const LIMITS = { name: 120, interest: 200, notes: 2000, lostNote: 500 };
const MAX_VALUE_CENTS = 2_147_483_647;

type Row = typeof crmOpportunities.$inferSelect;
type Database = ReturnType<typeof getDatabase>;
type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];
type ProtectedColumn = 'phone' | 'interest' | 'notes' | 'lost_note';
type ProtectedKey = 'phone' | 'interest' | 'notes' | 'lostNote';

const notFound = (message = 'Oportunidade não encontrada.', code?: string) => Object.assign(new Error(message), { status: 404, ...(code ? { code } : {}) });
const conflict = (message: string, code: string) => Object.assign(new Error(message), { status: 409, code });
const asRecord = (body: unknown) => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw invalidInput('Dados da oportunidade inválidos.');
  return body as Record<string, unknown>;
};

// Campos protegidos

const columnNames: Record<ProtectedKey, ProtectedColumn> = { phone: 'phone', interest: 'interest', notes: 'notes', lostNote: 'lost_note' };

function protect(tenantId: string, id: string, key: ProtectedKey, value: string | null) {
  const encrypted = value === null ? null : encryptValue(value, buildProtectedAad(tenantId, 'crm_opportunities', id, columnNames[key]));
  return {
    [`${key}Ciphertext`]: encrypted?.ciphertext ?? null,
    [`${key}Nonce`]: encrypted?.nonce ?? null,
    [`${key}KeyVersion`]: encrypted?.keyVersion ?? null,
  };
}

/** Telefone, interesse, observação ou observação da perda, decifrados. O radar usa o telefone na mensagem pronta. */
export function revealOpportunityField(row: Row, key: ProtectedKey): string | null {
  const ciphertext = row[`${key}Ciphertext`];
  if (ciphertext === null) return null;
  const keyVersion = row[`${key}KeyVersion`]!;
  return decryptValue({ ciphertext, nonce: row[`${key}Nonce`]!, keyVersion }, buildProtectedAad(row.tenantId, 'crm_opportunities', row.id, columnNames[key], keyVersion));
}

// Entradas

function requireName(value: unknown): string {
  const name = typeof value === 'string' ? value.trim() : '';
  if (name.length < 2 || name.length > LIMITS.name) throw invalidInput(`Nome é obrigatório e aceita de 2 a ${LIMITS.name} caracteres.`, 'CRM_NAME_INVALID');
  return name;
}

function optionalText(value: unknown, label: string, max: number): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || value.trim().length > max) throw invalidInput(`${label}: texto de até ${max} caracteres.`, 'CRM_TEXT_INVALID');
  return value.trim() || null;
}

function optionalPhone(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  const phone = normalizePhone(value);
  if (!phone || phone.length < 8 || phone.length > 15) throw invalidInput('Telefone inválido.', 'CRM_PHONE_INVALID');
  return phone;
}

function requireOrigin(value: unknown): OpportunityOrigin {
  const origin = OPPORTUNITY_ORIGINS.find((item) => item === value);
  if (!origin) throw invalidInput('Origem inválida.', 'CRM_ORIGIN_INVALID');
  return origin;
}

function requireStage(value: unknown): OpportunityStage {
  const stage = OPPORTUNITY_STAGES.find((item) => item === value);
  if (!stage) throw invalidInput('Etapa inválida.', 'CRM_STAGE_INVALID');
  return stage;
}

function optionalValue(value: unknown): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > MAX_VALUE_CENTS) {
    throw invalidInput('Valor estimado inválido.', 'CRM_VALUE_INVALID');
  }
  return value;
}

async function findActiveProcedure(tx: Pick<Database, 'select'>, tenantId: string, id: unknown) {
  if (typeof id !== 'string' || !isUuid(id)) return null;
  const [procedure] = await tx.select({ id: procedures.id }).from(procedures)
    .where(and(eq(procedures.tenantId, tenantId), eq(procedures.id, id), eq(procedures.active, true)));
  return procedure?.id ?? null;
}

async function optionalProcedure(tx: Transaction, tenantId: string, value: unknown) {
  if (value === undefined || value === null) return null;
  const id = await findActiveProcedure(tx, tenantId, value);
  if (!id) throw invalidInput('Procedimento não encontrado no catálogo ativo da clínica.', 'CRM_PROCEDURE_NOT_FOUND');
  return id;
}

/** Paciente da própria clínica que pode receber vínculo: o arquivado não entra nas operações correntes. */
async function requireLinkablePatient(tx: Transaction, tenantId: string, id: unknown) {
  if (typeof id !== 'string' || !isUuid(id)) throw notFound('Paciente não encontrado.', 'CRM_PATIENT_NOT_FOUND');
  const [patient] = await tx.select({ id: patients.id, fullName: patients.fullName, deletedAt: patients.deletedAt }).from(patients)
    .where(and(eq(patients.tenantId, tenantId), eq(patients.id, id))).for('update');
  if (!patient) throw notFound('Paciente não encontrado.', 'CRM_PATIENT_NOT_FOUND');
  if (patient.deletedAt) throw conflict('Este paciente está arquivado e não pode ser vinculado.', 'CRM_PATIENT_INACTIVE');
  return patient;
}

// Leituras

/** Colunas do cartão. Das protegidas só o interesse é lido, e sai decifrado por `toCard`. */
const cardColumns = {
  id: crmOpportunities.id, tenantId: crmOpportunities.tenantId,
  interestCiphertext: crmOpportunities.interestCiphertext, interestNonce: crmOpportunities.interestNonce, interestKeyVersion: crmOpportunities.interestKeyVersion,
  name: crmOpportunities.name, stage: crmOpportunities.stage, origin: crmOpportunities.origin,
  procedureId: crmOpportunities.procedureId, procedureName: procedures.name, valueCents: crmOpportunities.valueCents,
  patientId: crmOpportunities.patientId, lostReason: crmOpportunities.lostReason,
  lastMovedAt: crmOpportunities.lastMovedAt, createdAt: crmOpportunities.createdAt,
};

type CardRow = Awaited<ReturnType<typeof readCardRows>>[number];
const readCardRows = (executor: Pick<Database, 'select'>, where: SQL) => executor.select(cardColumns).from(crmOpportunities)
  .leftJoin(procedures, procedureJoin).where(where).orderBy(asc(crmOpportunities.position), asc(crmOpportunities.id));

function toCard(row: CardRow) {
  const { tenantId: _tenantId, interestCiphertext: _ciphertext, interestNonce: _nonce, interestKeyVersion: _keyVersion, ...card } = row;
  return { ...card, interest: revealOpportunityField(row as unknown as Row, 'interest') };
}

/** `quote` só aparece em quem tem um orçamento não cancelado. */
function withQuote<T extends { id: string }>(card: T, badges: Awaited<ReturnType<typeof quoteBadges>>) {
  const quote = badges.get(card.id);
  return quote ? { ...card, quote } : card;
}

const procedureJoin = and(eq(procedures.tenantId, crmOpportunities.tenantId), eq(procedures.id, crmOpportunities.procedureId));
const byId = (tenantId: string, id: string) => and(eq(crmOpportunities.tenantId, tenantId), eq(crmOpportunities.id, id));
/** A oportunidade de paciente arquivado sai do CRM: não aparece, não abre e não muda. */
const inPipeline = (tenantId: string) => notOfArchivedPatient(tenantId, crmOpportunities.patientId);
const live = (tenantId: string, id: string) => and(byId(tenantId, id), isNull(crmOpportunities.deletedAt), inPipeline(tenantId));

async function readCard(executor: Pick<Database, 'select'>, tenantId: string, id: string) {
  const [row] = await readCardRows(executor, live(tenantId, id)!);
  return withQuote(toCard(row!), await quoteBadges(executor, tenantId, [id]));
}

function closedSince(value: unknown) {
  if (value === undefined || value === '') return DEFAULT_CLOSED_DAYS;
  const days = typeof value === 'string' && /^\d{1,4}$/.test(value) ? Number(value) : 0;
  if (days < 1 || days > MAX_CLOSED_DAYS) throw invalidInput(`Período inválido: informe de 1 a ${MAX_CLOSED_DAYS} dias.`, 'CRM_PERIOD_INVALID');
  return days;
}

/** Quadro: duas consultas na mesma fotografia, os cartões e os totais por coluna somados no banco. */
export async function getOpportunityBoard(tenantId: string, closedDaysInput?: unknown) {
  const closedDays = closedSince(closedDaysInput);
  const since = new Date(Date.now() - closedDays * 86_400_000);
  const visible: SQL = and(
    eq(crmOpportunities.tenantId, tenantId), isNull(crmOpportunities.deletedAt), inPipeline(tenantId),
    or(...OPPORTUNITY_STAGES.filter((stage) => !CLOSED_STAGES.includes(stage)).map((stage) => eq(crmOpportunities.stage, stage)), gte(crmOpportunities.lastMovedAt, since)),
  )!;
  return getDatabase().transaction(async (tx) => {
    const rows = await readCardRows(tx, visible);
    const badges = await quoteBadges(tx, tenantId, rows.map((row) => row.id));
    const cards = rows.map((row) => withQuote(toCard(row), badges));
    const totals = await tx.select({
      stage: crmOpportunities.stage,
      count: sql<string>`count(*)`,
      valueCents: sql<string>`coalesce(sum(${crmOpportunities.valueCents}), 0)`,
    }).from(crmOpportunities).where(visible).groupBy(crmOpportunities.stage);
    return {
      closedDays,
      columns: OPPORTUNITY_STAGES.map((stage) => {
        const total = totals.find((row) => row.stage === stage);
        return { stage, count: Number(total?.count ?? 0), valueCents: Number(total?.valueCents ?? 0), opportunities: cards.filter((card) => card.stage === stage) };
      }),
    };
  }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
}

export async function getOpportunity(tenantId: string, id: string) {
  if (!isUuid(id)) throw notFound();
  const db = getDatabase();
  const [found] = await db.select({ row: crmOpportunities, procedureName: procedures.name }).from(crmOpportunities)
    .leftJoin(procedures, procedureJoin).where(live(tenantId, id));
  if (!found) throw notFound();
  const { row, procedureName } = found;
  const events = await db.select().from(crmOpportunityEvents)
    .where(and(eq(crmOpportunityEvents.tenantId, tenantId), eq(crmOpportunityEvents.opportunityId, id)))
    .orderBy(asc(crmOpportunityEvents.createdAt), asc(crmOpportunityEvents.id));
  const names = await memberNames(db, [row.createdByUserId, ...events.map((event) => event.actorUserId)]);
  const person = (userId: string | null) => (userId ? { userId, name: names.get(userId) ?? '' } : null);
  const [patient] = row.patientId
    ? await db.select({
      id: patients.id, fullName: patients.fullName, deletedAt: patients.deletedAt,
      phoneCiphertext: patients.phoneCiphertext, phoneNonce: patients.phoneNonce, phoneKeyVersion: patients.phoneKeyVersion,
    }).from(patients)
      .where(and(eq(patients.tenantId, tenantId), eq(patients.id, row.patientId)))
    : [];
  const quote = (await quoteBadges(db, tenantId, [id])).get(id);
  const patientPhone = patient?.phoneCiphertext
    ? decryptValue({ ciphertext: patient.phoneCiphertext, nonce: patient.phoneNonce!, keyVersion: patient.phoneKeyVersion! }, buildPatientAad(tenantId, patient.id, 'phone', patient.phoneKeyVersion!))
    : null;
  return {
    ...(quote ? { quote } : {}),
    id: row.id, name: row.name, stage: row.stage, origin: row.origin,
    procedureId: row.procedureId, procedureName, valueCents: row.valueCents,
    patientId: row.patientId, lostReason: row.lostReason, lastMovedAt: row.lastMovedAt, createdAt: row.createdAt, updatedAt: row.updatedAt,
    // O cartão criado pela ficha não guarda telefone: vale o do cadastro, sempre o atual.
    phone: revealOpportunityField(row, 'phone') ?? patientPhone,
    interest: revealOpportunityField(row, 'interest'),
    notes: revealOpportunityField(row, 'notes'),
    lostNote: revealOpportunityField(row, 'lostNote'),
    patient: patient ? { id: patient.id, fullName: patient.fullName, active: !patient.deletedAt } : null,
    createdBy: person(row.createdByUserId),
    events: events.map((event) => ({
      id: event.id, type: event.type, fromStage: event.fromStage, toStage: event.toStage, createdAt: event.createdAt, actor: person(event.actorUserId),
    })),
  };
}

// Mudanças

/**
 * Trava do quadro da clínica, até o fim da transação: só quem a tem calcula ou desloca posições. Tomada antes de
 * qualquer trava de linha.
 */
export const lockBoard = (tx: Transaction, tenantId: string) => tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`crm-board:${tenantId}`}, 0))`);

async function lockLive(tx: Transaction, tenantId: string, id: string) {
  if (!isUuid(id)) throw notFound();
  const [row] = await tx.select().from(crmOpportunities).where(live(tenantId, id)).for('update');
  if (!row) throw notFound();
  return row;
}

async function endPosition(tx: Transaction, tenantId: string, stage: OpportunityStage, excludedId?: string) {
  const [row] = await tx.select({ next: sql<string>`coalesce(max(${crmOpportunities.position}), -1) + 1` }).from(crmOpportunities).where(and(
    eq(crmOpportunities.tenantId, tenantId), eq(crmOpportunities.stage, stage), isNull(crmOpportunities.deletedAt),
    excludedId ? ne(crmOpportunities.id, excludedId) : undefined,
  ));
  return Number(row!.next);
}

type NewOpportunity = {
  name: string; phone: string | null; interest: string | null; notes: string | null; procedureId: string | null;
  valueCents: number | null; origin: OpportunityOrigin; stage: OpportunityStage; patientId: string | null;
};

/** Entra no fim da coluna, com o evento e a auditoria. Sem ator quando vem do site. */
export async function insertOpportunity(tx: Transaction, tenantId: string, actorUserId: string | null, input: NewOpportunity) {
  const id = crypto.randomUUID();
  const { phone, interest, notes, ...fields } = input;
  await lockBoard(tx, tenantId);
  // Depois da trava, para a ordem dos horários seguir a das mudanças.
  const now = new Date();
  await tx.insert(crmOpportunities).values({
    ...fields, id, tenantId, createdByUserId: actorUserId, position: await endPosition(tx, tenantId, input.stage),
    lastMovedAt: now, createdAt: now, updatedAt: now,
    ...protect(tenantId, id, 'phone', phone), ...protect(tenantId, id, 'interest', interest), ...protect(tenantId, id, 'notes', notes),
  });
  await tx.insert(crmOpportunityEvents).values({ tenantId, opportunityId: id, type: 'created', toStage: input.stage, actorUserId, createdAt: now });
  await recordClinicAudit(tx, {
    tenantId, actorUserId, action: 'crm.opportunity.create', targetType: 'opportunity', targetId: id,
    detail: { origin: input.origin, stage: input.stage, valueCents: input.valueCents, procedureId: input.procedureId, patientId: input.patientId },
  });
  return id;
}

export async function createOpportunity(actor: ClinicSession, body: unknown) {
  const input = asRecord(body);
  const stage = input.stage === undefined ? 'new' : requireStage(input.stage);
  if (stage === 'lost') throw invalidInput('Crie a oportunidade e depois mova para Perdido, informando o motivo.', 'CRM_STAGE_INVALID');
  const fields = {
    stage,
    phone: optionalPhone(input.phone),
    interest: optionalText(input.interest, 'Interesse', LIMITS.interest),
    notes: optionalText(input.notes, 'Observação', LIMITS.notes),
    valueCents: optionalValue(input.valueCents),
    origin: input.origin === undefined ? 'manual' as const : requireOrigin(input.origin),
  };
  const id = await getDatabase().transaction(async (tx) => {
    // Trava consultiva antes da do paciente.
    await lockBoard(tx, actor.tenantId);
    const patient = input.patientId == null ? null : await requireLinkablePatient(tx, actor.tenantId, input.patientId);
    // Para um paciente já cadastrado, o nome pode ser omitido.
    const name = patient && input.name === undefined ? patient.fullName.slice(0, LIMITS.name) : requireName(input.name);
    const procedureId = await optionalProcedure(tx, actor.tenantId, input.procedureId);
    return insertOpportunity(tx, actor.tenantId, actor.userId, { ...fields, name, procedureId, patientId: patient?.id ?? null });
  });
  return getOpportunity(actor.tenantId, id);
}

/**
 * Interesse vindo do formulário do site (bloco J). Não há pessoa da equipe e nada é consultado em `patients`: a
 * resposta é a mesma, seja ou não o telefone de um paciente. Recurso do plano, consentimento e limite de envios são
 * de quem chama. Procedimento desconhecido ou desativado é ignorado, para não perder o contato.
 */
export async function createSiteOpportunity(tenantId: string, body: { name?: unknown; phone?: unknown; procedureId?: unknown; message?: unknown }, consentVersion: string): Promise<void> {
  const phone = optionalPhone(body.phone);
  if (!phone) throw invalidInput('Telefone inválido.', 'CRM_PHONE_INVALID');
  const input = { name: requireName(body.name), phone, notes: optionalText(body.message, 'Mensagem', LIMITS.notes) };
  await getDatabase().transaction(async (tx) => {
    const procedureId = await findActiveProcedure(tx, tenantId, body.procedureId);
    const opportunityId = await insertOpportunity(tx, tenantId, null, { ...input, procedureId, interest: null, valueCents: null, origin: 'site', stage: 'new', patientId: null });
    await recordConsent(tx, tenantId, consentVersion, { opportunityId });
  });
}

/** Interessados do site que ninguém moveu de Novo. */
export async function countNewSiteOpportunities(tenantId: string) {
  const [row] = await getDatabase().select({ count: sql<string>`count(*)` }).from(crmOpportunities).where(and(
    eq(crmOpportunities.tenantId, tenantId), isNull(crmOpportunities.deletedAt), eq(crmOpportunities.origin, 'site'), eq(crmOpportunities.stage, 'new'), inPipeline(tenantId),
  ));
  return Number(row!.count);
}

/** Troca só os campos enviados; `null` limpa. Etapa e paciente têm rotas próprias. */
export async function updateOpportunity(actor: ClinicSession, id: string, body: unknown) {
  const input = asRecord(body);
  if (['stage', 'patientId', 'lostReason', 'lostNote'].some((field) => field in input)) {
    throw invalidInput('Use mover para a etapa e converter para o paciente.', 'CRM_FIELD_NOT_EDITABLE');
  }
  await getDatabase().transaction(async (tx) => {
    const current = await lockLive(tx, actor.tenantId, id);
    const values: Record<string, unknown> = {};
    if (input.name !== undefined) values.name = requireName(input.name);
    if (input.origin !== undefined) values.origin = requireOrigin(input.origin);
    if (input.valueCents !== undefined) values.valueCents = optionalValue(input.valueCents);
    if (input.procedureId !== undefined) {
      // O procedimento já gravado continua valendo mesmo se foi desativado depois.
      values.procedureId = input.procedureId === current.procedureId ? current.procedureId : await optionalProcedure(tx, actor.tenantId, input.procedureId);
    }
    if (input.phone !== undefined) Object.assign(values, protect(actor.tenantId, id, 'phone', optionalPhone(input.phone)));
    if (input.interest !== undefined) Object.assign(values, protect(actor.tenantId, id, 'interest', optionalText(input.interest, 'Interesse', LIMITS.interest)));
    if (input.notes !== undefined) Object.assign(values, protect(actor.tenantId, id, 'notes', optionalText(input.notes, 'Observação', LIMITS.notes)));
    if (Object.keys(values).length) await tx.update(crmOpportunities).set({ ...values, updatedAt: new Date() }).where(byId(actor.tenantId, id));
  });
  return getOpportunity(actor.tenantId, id);
}

/**
 * Move para uma etapa, antes de um cartão (`beforeId`) ou para o fim. Se o vizinho saiu da coluna ou foi excluído
 * nesse meio-tempo, o cartão vai para o fim e a resposta diz `end_fallback`; vizinho que não é da clínica é recusado.
 * Mover dentro da mesma coluna só muda a posição: não gera evento nem conta como movimentação.
 */
export async function moveOpportunity(actor: ClinicSession, id: string, body: unknown) {
  const input = asRecord(body);
  const stage = requireStage(input.stage);
  const beforeId = input.beforeId ?? null;
  if (beforeId !== null && (typeof beforeId !== 'string' || !isUuid(beforeId) || beforeId === id)) {
    throw invalidInput('Cartão vizinho inválido.', 'CRM_NEIGHBOR_INVALID');
  }
  return getDatabase().transaction(async (tx) => {
    await lockBoard(tx, actor.tenantId);
    const current = await lockLive(tx, actor.tenantId, id);
    const changesStage = current.stage !== stage;
    let lost: { lostReason: LostReason | null; note: string | null } = { lostReason: null, note: null };
    if (changesStage && stage === 'lost') {
      if (input.lostReason === undefined || input.lostReason === null) throw invalidInput('Informe o motivo da perda.', 'CRM_LOST_REASON_REQUIRED');
      const lostReason = LOST_REASONS.find((item) => item === input.lostReason);
      if (!lostReason) throw invalidInput('Motivo da perda inválido.', 'CRM_LOST_REASON_INVALID');
      lost = { lostReason, note: optionalText(input.lostNote, 'Observação da perda', LIMITS.lostNote) };
    }

    let position: number | null = null;
    let placement: 'before' | 'end' | 'end_fallback' = 'end';
    if (beforeId !== null) {
      const [neighbor] = await tx.select({ stage: crmOpportunities.stage, position: crmOpportunities.position, deletedAt: crmOpportunities.deletedAt })
        .from(crmOpportunities).where(byId(actor.tenantId, beforeId));
      if (!neighbor) throw notFound('Cartão vizinho não encontrado.', 'CRM_NEIGHBOR_NOT_FOUND');
      if (neighbor.stage === stage && !neighbor.deletedAt) {
        await tx.update(crmOpportunities).set({ position: sql`${crmOpportunities.position} + 1` }).where(and(
          eq(crmOpportunities.tenantId, actor.tenantId), eq(crmOpportunities.stage, stage), isNull(crmOpportunities.deletedAt),
          gte(crmOpportunities.position, neighbor.position), ne(crmOpportunities.id, id),
        ));
        position = neighbor.position;
        placement = 'before';
      } else {
        placement = 'end_fallback';
      }
    }
    position ??= await endPosition(tx, actor.tenantId, stage, id);

    const now = new Date();
    await tx.update(crmOpportunities).set({
      stage, position,
      ...(changesStage ? { lastMovedAt: now, updatedAt: now, lostReason: lost.lostReason, ...protect(actor.tenantId, id, 'lostNote', lost.note) } : {}),
    }).where(byId(actor.tenantId, id));
    if (changesStage) {
      await tx.insert(crmOpportunityEvents).values({
        tenantId: actor.tenantId, opportunityId: id, type: 'stage_changed', fromStage: current.stage, toStage: stage, actorUserId: actor.userId, createdAt: now,
      });
    }
    return { placement, opportunity: await readCard(tx, actor.tenantId, id) };
  });
}

/**
 * Leva a oportunidade para uma etapa, no fim da coluna, com o evento. Para efeitos do orçamento: sem ator quando é o
 * paciente que aceita. Chame com a trava do quadro (`lockBoard`); quem já está na etapa fica como está.
 */
export async function advanceOpportunity(tx: Transaction, tenantId: string, current: Pick<Row, 'id' | 'stage'>, stage: Exclude<OpportunityStage, 'lost'>, actorUserId: string | null) {
  if (current.stage === stage) return;
  const now = new Date();
  await tx.update(crmOpportunities).set({
    stage, position: await endPosition(tx, tenantId, stage, current.id), lastMovedAt: now, updatedAt: now,
    lostReason: null, ...protect(tenantId, current.id, 'lostNote', null),
  }).where(byId(tenantId, current.id));
  await tx.insert(crmOpportunityEvents).values({
    tenantId, opportunityId: current.id, type: 'stage_changed', fromStage: current.stage, toStage: stage, actorUserId, createdAt: now,
  });
}

/**
 * Exclusão lógica. Repetir não muda a data nem registra de novo. O orçamento só se alcança pelo cartão vivo. Com um aceito, o cartão fica; rascunhos e enviados são cancelados junto.
 * O já aberto não segura: o acompanhamento segue por conta própria.
 */
export async function deleteOpportunity(actor: ClinicSession, id: string) {
  if (!isUuid(id)) throw notFound();
  return getDatabase().transaction(async (tx) => {
    // Criar, enviar e aceitar orçamento travam o quadro: nenhum muda entre a conferência e a exclusão.
    await lockBoard(tx, actor.tenantId);
    const [current] = await tx.select().from(crmOpportunities).where(and(byId(actor.tenantId, id), inPipeline(actor.tenantId))).for('update');
    if (!current) throw notFound();
    if (current.deletedAt) return { id, deletedAt: current.deletedAt };
    const ofCard = and(eq(quotes.tenantId, actor.tenantId), eq(quotes.opportunityId, id));
    const [accepted] = await tx.select({ id: quotes.id }).from(quotes).where(and(ofCard, eq(quotes.status, 'accepted'))).limit(1);
    if (accepted) {
      throw Object.assign(new Error('Há um orçamento aceito neste cartão. Cancele o orçamento ou abra o acompanhamento antes de excluir.'),
        { status: 409, code: 'OPPORTUNITY_HAS_ACCEPTED_QUOTE' });
    }
    const deletedAt = new Date();
    const cancelled = await tx.update(quotes).set({ status: 'cancelled', cancelledAt: deletedAt, updatedAt: deletedAt })
      .where(and(ofCard, inArray(quotes.status, ['draft', 'sent']))).returning({ id: quotes.id });
    await tx.update(crmOpportunities).set({ deletedAt, updatedAt: deletedAt }).where(byId(actor.tenantId, id));
    await recordClinicAudit(tx, {
      tenantId: actor.tenantId, actorUserId: actor.userId, action: 'crm.opportunity.delete', targetType: 'opportunity', targetId: id,
      detail: { stage: current.stage, valueCents: current.valueCents, patientId: current.patientId, ...(cancelled.length ? { cancelledQuotes: cancelled.length } : {}) },
    });
    return { id, deletedAt };
  });
}

// Conversão

type Candidate = { id: string; fullName: string };
export type ConversionResult =
  | { outcome: 'created' | 'linked' | 'already_linked'; patient: Candidate }
  | { conflict: { code: 'CRM_PATIENT_CHOICE_REQUIRED' | 'CRM_PATIENT_INACTIVE_MATCH'; error: string; candidates: Candidate[] } };

const candidate = ({ id, fullName }: Candidate): Candidate => ({ id, fullName });

const nameWords = (name: string) => ` ${name.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase('pt-BR').trim().split(/\s+/).join(' ')} `;

/** Sem acento, caixa e espaços a mais; um nome dentro do outro, por palavras inteiras, é o mesmo ("Ana" e "Ana Souza"). */
export function sameName(one: string, other: string) {
  const [first, second] = [nameWords(one), nameWords(other)];
  return first.includes(second) || second.includes(first);
}

function patientFields(value: unknown): PatientInput {
  if (value === undefined || value === null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) throw invalidInput('Dados do paciente inválidos.');
  const { fullName, email, phone, cpf, birthDate } = value as PatientInput;
  // Campo em branco vale como não informado, para não apagar o padrão da oportunidade.
  return Object.fromEntries(Object.entries({ fullName, email, phone, cpf, birthDate }).filter(([, field]) => field !== undefined && field !== null && field !== ''));
}

async function convert(actor: ClinicSession, id: string, input: Record<string, unknown>): Promise<ConversionResult> {
  const fields = patientFields(input.patient);
  return getDatabase().transaction(async (tx) => {
    // Uma conversão por vez na clínica: duas oportunidades da mesma pessoa não criam dois cadastros.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`crm-convert:${actor.tenantId}`}, 0))`);
    const current = await lockLive(tx, actor.tenantId, id);
    if (current.patientId) {
      if (input.patientId != null && input.patientId !== current.patientId) throw conflict('Esta oportunidade já está ligada a outro paciente.', 'CRM_ALREADY_CONVERTED');
      const [patient] = await tx.select({ id: patients.id, fullName: patients.fullName }).from(patients)
        .where(and(eq(patients.tenantId, actor.tenantId), eq(patients.id, current.patientId)));
      return { outcome: 'already_linked', patient: patient! };
    }

    let patient: Candidate;
    let outcome: 'created' | 'linked' = 'linked';
    if (input.patientId != null) {
      patient = await requireLinkablePatient(tx, actor.tenantId, input.patientId);
    } else {
      const ownPhone = revealOpportunityField(current, 'phone');
      const data: PatientInput = { fullName: current.name, ...(ownPhone ? { phone: ownPhone } : {}), ...fields };
      validatePatientInput(data);
      const matches = await findPatientsByContact(tx, actor.tenantId, { phones: [ownPhone, data.phone], email: data.email, cpf: data.cpf });
      const active = matches.filter((row) => !row.deletedAt);
      if (active.length > 1) {
        return { conflict: { code: 'CRM_PATIENT_CHOICE_REQUIRED', error: 'Há mais de um paciente com estes contatos. Escolha qual vincular.', candidates: active.map(candidate) } };
      }
      // Mãe e filha dividem telefone, e o vínculo não se desfaz: com outro nome, quem decide é a pessoa.
      if (active.length === 1 && !sameName(current.name, active[0]!.fullName)) {
        return { conflict: { code: 'CRM_PATIENT_CHOICE_REQUIRED', error: 'O contato é de um paciente com outro nome. Vincule apenas se for a mesma pessoa.', candidates: active.map(candidate) } };
      }
      if (active.length === 1) {
        patient = await requireLinkablePatient(tx, actor.tenantId, active[0]!.id);
      } else {
        // O arquivado nunca é vinculado, mas a pessoa fica sabendo antes de criar um cadastro novo.
        if (matches.length && input.createNew !== true) {
          return { conflict: { code: 'CRM_PATIENT_INACTIVE_MATCH', error: 'Há um paciente arquivado com estes contatos. Confirme para criar um novo cadastro.', candidates: matches.map(candidate) } };
        }
        patient = await createPatient(actor.tenantId, data, actor.userId, false, tx) as Candidate;
        outcome = 'created';
      }
    }

    const now = new Date();
    await tx.update(crmOpportunities).set({ patientId: patient.id, updatedAt: now }).where(byId(actor.tenantId, id));
    await tx.insert(crmOpportunityEvents).values({ tenantId: actor.tenantId, opportunityId: id, type: 'converted', actorUserId: actor.userId, createdAt: now });
    await recordClinicAudit(tx, {
      tenantId: actor.tenantId, actorUserId: actor.userId, action: 'crm.opportunity.convert', targetType: 'opportunity', targetId: id,
      detail: { patientId: patient.id, outcome },
    });
    return { outcome, patient: candidate(patient) };
  });
}

/** Liga a oportunidade a um paciente: o indicado, o que já tem o mesmo contato ou um novo. Repetir é inofensivo. */
export async function convertOpportunity(actor: ClinicSession, id: string, body: unknown): Promise<ConversionResult> {
  const input = asRecord(body ?? {});
  try {
    return await convert(actor, id, input);
  } catch (error) {
    // O cadastro comum não passa pela trava: se ele gravou o mesmo contato agora, a nova busca o encontra.
    const code = (error as { cause?: { code?: unknown }; code?: unknown }).cause?.code ?? (error as { code?: unknown }).code;
    if (code !== '23505') throw error;
    return convert(actor, id, input);
  }
}
