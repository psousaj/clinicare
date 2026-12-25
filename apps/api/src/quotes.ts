/**
 * Orçamento, do lado da equipe (spec 2.1 B, ADR 0024). Todo orçamento pertence a uma oportunidade; os preços vêm do
 * catálogo e a negociação é só no desconto. Enviado, não se edita: cancela-se e faz-se outro.
 *
 * Toda mudança trava nesta ordem: quadro do CRM (consultiva), paciente, oportunidade, orçamento e, ao abrir, o
 * acompanhamento. O aceite público (`quote-public.ts`) usa a mesma.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { and, asc, desc, eq, inArray, isNull, notInArray, sql } from 'drizzle-orm';
import {
  buildProtectedAad, crmOpportunities, decryptValue, encryptValue, followups, getDatabase, patients, payments, planVersionContracts, procedures, quotes,
} from '@clinicare/db';
import type { ClinicSession } from './auth-routes';
import { civilDateOf } from './civil-date';
import { recordClinicAudit } from './clinic-audit';
import { advanceOpportunity, insertOpportunity, lockBoard } from './crm';
import { appUrl } from './email-delivery';
import { requireEntitlement } from './entitlements';
import { materializeFollowup, resolveAppliedContracts, resolveOffer, type Offer } from './followups';
import { saveInstallments } from './installment-store';
import { isUuid, requireActivePatient } from './patients';
import { createPayment, PAYMENT_METHODS, type PaymentMethod } from './payments';
import { findProfessionalProfile, memberNames, requireAttendingMember } from './professionals';
import { isExpired } from './quote-reads';
import { catalogDay, followupSchedule, quoteAmounts, quoteInvalid, requireOffer, requireValidUntil, type OfferInput, type PaymentPlan } from './quote-rules';
import { itemShares } from './session-values';

type Database = ReturnType<typeof getDatabase>;
type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];
type Executor = Pick<Database, 'select'>;
export type QuoteRow = typeof quotes.$inferSelect;
export type QuoteKind = OfferInput['kind'];

/** O que foi congelado do catálogo. */
export type QuoteSnapshot = {
  name: string; requireNewAnamnesis: boolean; validityDays: number | null; validUntil: string | null;
  items: Offer['items']; snapshot: { sourceVersion: number | null; payload: unknown };
};

const MESSAGE_MAX = 1000;
const NAME_MAX = 120;
/** Etapas de onde o envio leva a oportunidade para "Orçamento". */
const BEFORE_QUOTE = ['new', 'contacted', 'evaluation_scheduled'];

const notFound = (message = 'Orçamento não encontrado.') => Object.assign(new Error(message), { status: 404 });
const conflict = (message: string, code: string) => Object.assign(new Error(message), { status: 409, code });
export const hashQuoteToken = (token: string) => createHash('sha256').update(token).digest('hex');
export const depositKey = (quoteId: string) => `quote:${quoteId}:deposit`;

// Campos cifrados

function seal(tenantId: string, id: string, column: 'message' | 'acceptance', value: string | null) {
  const encrypted = value === null ? null : encryptValue(value, buildProtectedAad(tenantId, 'quotes', id, column));
  return {
    [`${column}Ciphertext`]: encrypted?.ciphertext ?? null,
    [`${column}Nonce`]: encrypted?.nonce ?? null,
    [`${column}KeyVersion`]: encrypted?.keyVersion ?? null,
  };
}
export const sealAcceptance = (tenantId: string, id: string, value: Acceptance) => seal(tenantId, id, 'acceptance', JSON.stringify(value));

function reveal(row: QuoteRow, column: 'message' | 'acceptance'): string | null {
  const ciphertext = row[`${column}Ciphertext`];
  if (ciphertext === null) return null;
  const keyVersion = row[`${column}KeyVersion`]!;
  return decryptValue({ ciphertext, nonce: row[`${column}Nonce`]!, keyVersion }, buildProtectedAad(row.tenantId, 'quotes', row.id, column, keyVersion));
}
export const quoteMessage = (row: QuoteRow) => reveal(row, 'message');
export type Acceptance = { fullName: string; ip: string | null; userAgent: string | null; consentText: string; consentVersion: string };
export const quoteAcceptance = (row: QuoteRow): Acceptance | null => {
  const value = reveal(row, 'acceptance');
  return value === null ? null : JSON.parse(value) as Acceptance;
};

export const snapshotOf = (row: QuoteRow) => row.offerSnapshot as QuoteSnapshot;
export const planOf = (row: QuoteRow) => row.paymentPlan as PaymentPlan;

/** Os itens com a parte de cada um no total, pela mesma divisão do repasse. */
export function quoteItems(row: QuoteRow) {
  const { items } = snapshotOf(row);
  const shares = itemShares(row.totalCents, items);
  return items.map((item, index) => ({
    procedureId: item.procedureId, name: item.procedureName, comboName: item.comboName ?? null,
    sessions: item.sessionsTotal, unitPriceCents: item.priceCents, netCents: shares[index]!,
  }));
}

// Plano

/** Orçar e abrir usam o mesmo que criar o acompanhamento direto, além do orçamento. */
async function requireQuoteEntitlements(tenantId: string, kind: QuoteKind) {
  await requireEntitlement(tenantId, 'sales.quotes');
  await requireEntitlement(tenantId, 'followups');
  if (kind === 'combo') await requireEntitlement(tenantId, 'catalog.combos');
  if (kind === 'plan') await requireEntitlement(tenantId, 'catalog.clinical_plans');
}

// Catálogo

type Resolved = {
  kind: QuoteKind; offerId: string | null; planVersionId: string | null; subtotalCents: number; snapshot: QuoteSnapshot;
  /** Algum contrato da oferta é gerado a partir de DOCX, o que pede o perfil de quem atende. */
  needsProfile: boolean;
};

const offerName = (names: string[]) => {
  const all = names.join(', ');
  return all.length <= NAME_MAX ? all : `${names[0]!.slice(0, NAME_MAX - 20)} e mais ${names.length - 1}`;
};

async function resolveCatalog(tx: Transaction, tenantId: string, input: OfferInput, today: string): Promise<Resolved> {
  if (input.kind !== 'procedures') {
    const offer = await resolveOffer(tenantId, input.kind, input.offerId, tx);
    if (input.kind === 'combo') {
      // Só o orçamento confere a vigência; criar o acompanhamento direto segue como era.
      const { validFrom, validUntil } = offer.snapshot.payload as { validFrom: Date | null; validUntil: Date | null };
      if ((validFrom && catalogDay(validFrom) > today) || (validUntil && catalogDay(validUntil) < today)) throw quoteInvalid('Este combo está fora da vigência.');
    }
    const version = (offer.snapshot.payload as { version?: { validityDays?: number | null } }).version;
    return {
      kind: input.kind, offerId: input.offerId, planVersionId: offer.planVersionId, subtotalCents: offer.priceCents,
      needsProfile: offer.contracts.some((contract) => contract.sourceDocxObjectKey),
      snapshot: {
        name: offer.name, requireNewAnamnesis: offer.requireNewAnamnesis, items: offer.items,
        validityDays: input.kind === 'plan' ? version?.validityDays ?? null : null,
        validUntil: input.kind === 'combo' ? offer.validUntil?.toISOString() ?? null : null,
        snapshot: { sourceVersion: offer.snapshot.sourceVersion, payload: offer.snapshot.payload },
      },
    };
  }
  const rows = await tx.select().from(procedures).where(and(
    eq(procedures.tenantId, tenantId), eq(procedures.active, true), inArray(procedures.id, input.items.map((item) => item.procedureId)),
  ));
  const items = input.items.map(({ procedureId, sessions }) => {
    const procedure = rows.find((row) => row.id === procedureId);
    if (!procedure) throw notFound('Procedimento não encontrado no catálogo ativo da clínica.');
    if (sessions < (procedure.baseSessions ?? 1)) throw quoteInvalid(`${procedure.name}: o mínimo é de ${procedure.baseSessions} sessões.`);
    return {
      procedureId: procedure.id, procedureName: procedure.name, sessionsTotal: sessions, durationMinutes: procedure.durationMinutes,
      priceCents: procedure.priceCents, sessionSchema: procedure.sessionSchema,
    };
  });
  return {
    kind: 'procedures', offerId: null, planVersionId: null, needsProfile: false,
    subtotalCents: items.reduce((sum, item) => sum + item.priceCents * item.sessionsTotal, 0),
    snapshot: {
      name: offerName(items.map((item) => item.procedureName)), requireNewAnamnesis: false, validityDays: null, validUntil: null, items,
      snapshot: { sourceVersion: null, payload: { items } },
    },
  };
}

const statusOf = (error: unknown) => (error as { status?: number }).status;

/** O que o paciente vê do catálogo: se mudar entre o rascunho e o envio, quem envia precisa conferir de novo. */
const contentOf = ({ subtotalCents, planVersionId, snapshot }: Pick<Resolved, 'subtotalCents' | 'planVersionId' | 'snapshot'>) => JSON.stringify([
  subtotalCents, planVersionId, snapshot.name,
  snapshot.items.map((item) => JSON.stringify([item.procedureId, item.procedureName, item.sessionsTotal, item.priceCents, item.durationMinutes, item.comboId ?? null])).sort(),
]);

/** A abertura gera os contratos em nome de quem atende: a recusa diz de quem é o perfil que falta. */
async function requireProfileOf(tx: Transaction, tenantId: string, userId: string) {
  if (await findProfessionalProfile(tx, tenantId, userId)) return;
  const name = (await memberNames(tx, [userId])).get(userId) || 'quem vai atender';
  throw conflict(`Falta o perfil profissional de ${name}, pedido pelo contrato desta oferta. Essa pessoa precisa completá-lo em Configurações.`, 'PROFESSIONAL_PROFILE_REQUIRED');
}

/** O que o rascunho grava, a partir do corpo e do catálogo de agora. */
async function draftContent(tx: Transaction, tenantId: string, input: Record<string, unknown>, offer: OfferInput, today: string) {
  const resolved = await resolveCatalog(tx, tenantId, offer, today).catch((error) => {
    // O catálogo recusa com 400 sem código (oferta incompleta): aqui é orçamento inválido.
    if (statusOf(error) === 400 && !(error as { code?: string }).code) throw quoteInvalid((error as Error).message);
    throw error;
  });
  const message = input.message ?? null;
  if (message !== null && (typeof message !== 'string' || message.trim().length > MESSAGE_MAX)) throw quoteInvalid(`A mensagem aceita até ${MESSAGE_MAX} caracteres.`);
  const validUntil = requireValidUntil(input.validUntil, today);
  const amounts = quoteAmounts(resolved.subtotalCents, input, validUntil);
  const professionalUserId = await requireAttendingMember(tx, tenantId, input.professionalUserId);
  return {
    message: typeof message === 'string' ? message.trim() || null : null,
    values: {
      offerKind: resolved.kind, offerId: resolved.offerId, planVersionId: resolved.planVersionId, offerSnapshot: resolved.snapshot,
      subtotalCents: resolved.subtotalCents, ...amounts, validUntil, professionalUserId,
    },
  };
}

// Travas

async function lockPatient(tx: Transaction, tenantId: string, patientId: string) {
  const [patient] = await tx.select().from(patients).where(and(eq(patients.tenantId, tenantId), eq(patients.id, patientId))).for('update');
  return patient!;
}

const assertActive = (patient: { deletedAt: Date | null } | null) => {
  if (patient?.deletedAt) throw conflict('Este paciente está arquivado.', 'PATIENT_ARCHIVED');
};

/** O orçamento com a oportunidade viva e o paciente dela, travados. */
export async function lockQuote(tx: Transaction, tenantId: string, quoteId: string) {
  if (!isUuid(quoteId)) throw notFound();
  await lockBoard(tx, tenantId);
  const [found] = await tx.select({ opportunityId: quotes.opportunityId, patientId: crmOpportunities.patientId }).from(quotes)
    .innerJoin(crmOpportunities, and(eq(crmOpportunities.tenantId, quotes.tenantId), eq(crmOpportunities.id, quotes.opportunityId)))
    .where(and(eq(quotes.tenantId, tenantId), eq(quotes.id, quoteId), isNull(crmOpportunities.deletedAt)));
  if (!found) throw notFound();
  let patient = found.patientId ? await lockPatient(tx, tenantId, found.patientId) : null;
  const [opportunity] = await tx.select().from(crmOpportunities)
    .where(and(eq(crmOpportunities.tenantId, tenantId), eq(crmOpportunities.id, found.opportunityId), isNull(crmOpportunities.deletedAt))).for('update');
  if (!opportunity) throw notFound();
  // Convertida entre a leitura e a trava: a conversão trava oportunidade e depois paciente, na mesma ordem daqui.
  if (!patient && opportunity.patientId) patient = await lockPatient(tx, tenantId, opportunity.patientId);
  const [quote] = await tx.select().from(quotes).where(and(eq(quotes.tenantId, tenantId), eq(quotes.id, quoteId))).for('update');
  return { quote: quote!, opportunity, patient };
}

// Leituras

async function describe(executor: Executor, tenantId: string, rows: Array<{ quote: QuoteRow; patientId: string | null }>, today = civilDateOf(new Date())) {
  const names = await memberNames(executor, rows.flatMap(({ quote }) => [quote.professionalUserId, quote.createdByUserId, quote.discountByUserId]));
  const keys = rows.map(({ quote }) => depositKey(quote.id));
  const deposits = new Set(keys.length
    ? (await executor.select({ key: payments.idempotencyKey }).from(payments)
      .where(and(eq(payments.tenantId, tenantId), inArray(payments.idempotencyKey, keys), isNull(payments.deletedAt)))).map((row) => row.key)
    : []);
  const person = (userId: string | null) => (userId ? { userId, name: names.get(userId) ?? '' } : null);
  return rows.map(({ quote, patientId }) => {
    const plan = planOf(quote);
    const acceptance = quoteAcceptance(quote);
    return {
      id: quote.id, number: quote.number, status: quote.status, expired: isExpired(quote, today),
      opportunityId: quote.opportunityId, patientId,
      professional: person(quote.professionalUserId)!,
      offer: { kind: quote.offerKind as QuoteKind, id: quote.offerId, planVersionId: quote.planVersionId, name: snapshotOf(quote).name, items: quoteItems(quote) },
      subtotalCents: quote.subtotalCents, discountCents: quote.discountCents, discountBy: person(quote.discountByUserId), totalCents: quote.totalCents,
      depositCents: quote.depositCents, installments: { count: plan.count, firstDueOn: plan.firstDueOn, items: plan.installments },
      validUntil: quote.validUntil, message: quoteMessage(quote),
      sentAt: quote.sentAt, acceptedAt: quote.acceptedAt, cancelledAt: quote.cancelledAt,
      acceptance: acceptance && { fullName: acceptance.fullName, consentVersion: acceptance.consentVersion },
      followupId: quote.followupId, depositRecorded: deposits.has(depositKey(quote.id)),
      createdBy: person(quote.createdByUserId)!, createdAt: quote.createdAt,
    };
  });
}

const joined = (executor: Executor) => executor.select({ quote: quotes, patientId: crmOpportunities.patientId }).from(quotes)
  .innerJoin(crmOpportunities, and(eq(crmOpportunities.tenantId, quotes.tenantId), eq(crmOpportunities.id, quotes.opportunityId)));

async function view(executor: Executor, tenantId: string, quoteId: string) {
  const rows = await joined(executor).where(and(eq(quotes.tenantId, tenantId), eq(quotes.id, quoteId)));
  return (await describe(executor, tenantId, rows))[0]!;
}

/** Sem exigir o plano: o que já foi gravado continua legível. */
export async function listQuotes(tenantId: string, query: { opportunityId?: string; patientId?: string }) {
  const { opportunityId, patientId } = query;
  if ((opportunityId === undefined) === (patientId === undefined) || !isUuid(opportunityId ?? patientId!)) {
    throw quoteInvalid('Informe a oportunidade ou o paciente.');
  }
  const db = getDatabase();
  const rows = await joined(db).where(and(
    eq(quotes.tenantId, tenantId), isNull(crmOpportunities.deletedAt),
    opportunityId ? eq(quotes.opportunityId, opportunityId) : eq(crmOpportunities.patientId, patientId!),
  )).orderBy(desc(quotes.number));
  return describe(db, tenantId, rows);
}

// Mudanças

const asRecord = (body: unknown) => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw quoteInvalid('Dados do orçamento inválidos.');
  return body as Record<string, unknown>;
};

/** A oportunidade indicada ou, pela ficha, a aberta do paciente (criada quando não há). */
async function targetOpportunity(tx: Transaction, actor: ClinicSession, input: Record<string, unknown>, totalCents: number) {
  const { tenantId } = actor;
  if (input.patientId != null) {
    const patient = await requireActivePatient(tx, tenantId, String(input.patientId));
    const [open] = await tx.select({ id: crmOpportunities.id }).from(crmOpportunities).where(and(
      eq(crmOpportunities.tenantId, tenantId), eq(crmOpportunities.patientId, patient.id), isNull(crmOpportunities.deletedAt),
      notInArray(crmOpportunities.stage, ['won', 'lost']),
    )).orderBy(desc(crmOpportunities.lastMovedAt), asc(crmOpportunities.id)).limit(1);
    return open?.id ?? insertOpportunity(tx, tenantId, actor.userId, {
      name: patient.fullName.slice(0, NAME_MAX), phone: null, interest: null, notes: null, procedureId: null,
      valueCents: totalCents, origin: 'manual', stage: 'new', patientId: patient.id,
    });
  }
  const id = String(input.opportunityId);
  const [found] = isUuid(id)
    ? await tx.select({ patientId: crmOpportunities.patientId }).from(crmOpportunities)
      .where(and(eq(crmOpportunities.tenantId, tenantId), eq(crmOpportunities.id, id), isNull(crmOpportunities.deletedAt)))
    : [];
  if (!found) throw notFound('Oportunidade não encontrada.');
  if (found.patientId) await requireActivePatient(tx, tenantId, found.patientId);
  return id;
}

export async function createQuote(actor: ClinicSession, body: unknown, now = new Date()) {
  const { tenantId, userId } = actor;
  const input = asRecord(body);
  if ((input.opportunityId == null) === (input.patientId == null)) throw quoteInvalid('Informe a oportunidade ou o paciente.');
  const offer = requireOffer(input.offer);
  await requireQuoteEntitlements(tenantId, offer.kind);
  return getDatabase().transaction(async (tx) => {
    await lockBoard(tx, tenantId);
    const { values, message } = await draftContent(tx, tenantId, input, offer, civilDateOf(now));
    const opportunityId = await targetOpportunity(tx, actor, input, values.totalCents);
    const [last] = await tx.select({ number: sql<number>`coalesce(max(${quotes.number}), 0)` }).from(quotes).where(eq(quotes.tenantId, tenantId));
    const id = randomUUID();
    const number = Number(last!.number) + 1;
    await tx.insert(quotes).values({
      ...values, id, tenantId, number, opportunityId, createdByUserId: userId,
      discountByUserId: values.discountCents ? userId : null, ...seal(tenantId, id, 'message', message),
    });
    await recordClinicAudit(tx, {
      tenantId, actorUserId: userId, action: 'quote.create', targetType: 'quote', targetId: id,
      detail: { number, opportunityId, totalCents: values.totalCents, discountCents: values.discountCents },
    });
    return view(tx, tenantId, id);
  });
}

export async function updateQuote(actor: ClinicSession, quoteId: string, body: unknown, now = new Date()) {
  const { tenantId, userId } = actor;
  const input = asRecord(body);
  const offer = requireOffer(input.offer);
  await requireQuoteEntitlements(tenantId, offer.kind);
  return getDatabase().transaction(async (tx) => {
    const { quote, patient } = await lockQuote(tx, tenantId, quoteId);
    assertActive(patient);
    if (quote.status !== 'draft') throw conflict('Só o rascunho pode ser alterado. Cancele este orçamento e faça outro.', 'QUOTE_NOT_EDITABLE');
    const { values, message } = await draftContent(tx, tenantId, input, offer, civilDateOf(now));
    const discountByUserId = !values.discountCents ? null : values.discountCents === quote.discountCents ? quote.discountByUserId : userId;
    await tx.update(quotes).set({ ...values, discountByUserId, updatedAt: now, ...seal(tenantId, quote.id, 'message', message) })
      .where(eq(quotes.id, quote.id));
    await recordClinicAudit(tx, {
      tenantId, actorUserId: userId, action: 'quote.update', targetType: 'quote', targetId: quote.id,
      detail: { totalCents: values.totalCents, discountCents: values.discountCents },
    });
    return view(tx, tenantId, quote.id);
  });
}

/** Envia o rascunho, congelando o catálogo, ou reenvia: o link anterior deixa de valer. O token só é devolvido aqui. */
export async function sendQuote(actor: ClinicSession, quoteId: string, now = new Date()) {
  const { tenantId, userId } = actor;
  await requireEntitlement(tenantId, 'sales.quotes');
  const token = randomBytes(32).toString('base64url');
  const today = civilDateOf(now);
  return getDatabase().transaction(async (tx) => {
    const { quote, opportunity, patient } = await lockQuote(tx, tenantId, quoteId);
    assertActive(patient);
    if (quote.status !== 'draft' && quote.status !== 'sent') throw conflict('Este orçamento não pode mais ser enviado.', 'QUOTE_NOT_EDITABLE');
    if (quote.validUntil < today) throw conflict('A validade deste orçamento passou. Faça outro com uma nova data.', 'QUOTE_EXPIRED');
    const resent = quote.status === 'sent';
    let frozen: { offerSnapshot?: QuoteSnapshot } = {};
    if (!resent) {
      const [other] = await tx.select({ id: quotes.id }).from(quotes)
        .where(and(eq(quotes.tenantId, tenantId), eq(quotes.opportunityId, quote.opportunityId), eq(quotes.status, 'sent')));
      if (other) throw conflict('Já há um orçamento enviado nesta oportunidade. Cancele o anterior antes.', 'QUOTE_ALREADY_SENT');
      const { firstDueOn } = planOf(quote);
      // Rascunho gravado antes da regra, ou com a data que passou.
      if (firstDueOn !== null && firstDueOn < quote.validUntil) throw quoteInvalid('A primeira parcela vence antes da validade do orçamento. Altere a data antes de enviar.');
      const kind = quote.offerKind as QuoteKind;
      await requireQuoteEntitlements(tenantId, kind);
      const input: OfferInput = kind === 'procedures'
        ? { kind, items: snapshotOf(quote).items.map((item) => ({ procedureId: item.procedureId, sessions: item.sessionsTotal })) }
        : { kind, offerId: quote.offerId! };
      const fresh = await resolveCatalog(tx, tenantId, input, today).catch((error) => {
        if (statusOf(error) === 400 || statusOf(error) === 404) throw conflict(`A oferta deste orçamento não está mais disponível: ${(error as Error).message}`, 'QUOTE_OFFER_UNAVAILABLE');
        throw error;
      });
      const saved = { subtotalCents: quote.subtotalCents, planVersionId: quote.planVersionId, snapshot: snapshotOf(quote) };
      if (contentOf(fresh) !== contentOf(saved)) throw conflict('O catálogo mudou depois deste rascunho. Salve o orçamento de novo e confira os valores.', 'QUOTE_CATALOG_CHANGED');
      await requireAttendingMember(tx, tenantId, quote.professionalUserId);
      // Antes de o paciente ver: sem o perfil, o orçamento aceito não abriria.
      if (fresh.needsProfile) await requireProfileOf(tx, tenantId, quote.professionalUserId);
      frozen = { offerSnapshot: fresh.snapshot };
    }
    await tx.update(quotes).set({ ...frozen, status: 'sent', tokenHash: hashQuoteToken(token), sentAt: now, updatedAt: now }).where(eq(quotes.id, quote.id));
    if (BEFORE_QUOTE.includes(opportunity.stage)) await advanceOpportunity(tx, tenantId, opportunity, 'quote', userId);
    await recordClinicAudit(tx, { tenantId, actorUserId: userId, action: 'quote.send', targetType: 'quote', targetId: quote.id, detail: { resent } });
    return { url: appUrl(`/orcamento/${token}`).toString(), validUntil: quote.validUntil, quote: await view(tx, tenantId, quote.id) };
  });
}

const CANCELLABLE = ['draft', 'sent', 'accepted'];

/**
 * Não pede o plano: quem o perdeu não fica preso a um aceito. Repetir é inofensivo. Aberto, o que se cancela é o
 * acompanhamento. `expectedStatus` é a situação que a pessoa via: se mudou, nada é cancelado (o aceite pode ter
 * chegado nesse meio tempo).
 */
export async function cancelQuote(actor: ClinicSession, quoteId: string, body?: unknown, now = new Date()) {
  const { tenantId, userId } = actor;
  const { expectedStatus } = body === null || body === undefined ? {} : asRecord(body);
  if (expectedStatus !== undefined && !CANCELLABLE.includes(expectedStatus as string)) throw quoteInvalid('Situação esperada inválida.');
  return getDatabase().transaction(async (tx) => {
    const { quote, patient } = await lockQuote(tx, tenantId, quoteId);
    assertActive(patient);
    if (expectedStatus !== undefined && quote.status !== 'cancelled' && quote.status !== expectedStatus) {
      throw conflict('O orçamento mudou de situação. Confira antes de cancelar.', 'QUOTE_STATUS_CHANGED');
    }
    if (quote.status === 'opened') throw conflict('Este orçamento já virou acompanhamento. Cancele o acompanhamento.', 'QUOTE_ALREADY_OPENED');
    if (quote.status !== 'cancelled') {
      await tx.update(quotes).set({ status: 'cancelled', cancelledAt: now, updatedAt: now }).where(eq(quotes.id, quote.id));
      await recordClinicAudit(tx, { tenantId, actorUserId: userId, action: 'quote.cancel', targetType: 'quote', targetId: quote.id, detail: { previousStatus: quote.status } });
    }
    return view(tx, tenantId, quote.id);
  });
}

function requireDeposit(value: unknown, depositCents: number) {
  if (value === undefined || value === null) return null;
  const { method, receivedAt } = asRecord(value);
  if (!depositCents) throw quoteInvalid('Este orçamento não tem entrada.');
  if (!PAYMENT_METHODS.includes(method as PaymentMethod)) throw quoteInvalid('Forma de pagamento inválida.');
  const instant = new Date(typeof receivedAt === 'string' ? receivedAt : Number.NaN);
  if (!Number.isFinite(instant.getTime())) throw quoteInvalid('Data do recebimento inválida.');
  return { method: method as PaymentMethod, receivedAt: instant };
}

/**
 * Cria o acompanhamento do orçamento aceito, com o preço negociado, o cronograma e, se informado, o pagamento da
 * entrada, tudo na mesma transação. Repetir devolve o mesmo, sem gravar nada. Devolve também os contratos a gerar.
 */
export async function openQuote(actor: ClinicSession, quoteId: string, body: unknown, now = new Date()) {
  const { tenantId, userId } = actor;
  const input = body === null || body === undefined ? {} : asRecord(body);
  const [known] = isUuid(quoteId)
    ? await getDatabase().select({ kind: quotes.offerKind }).from(quotes).where(and(eq(quotes.tenantId, tenantId), eq(quotes.id, quoteId)))
    : [];
  if (!known) throw notFound();
  await requireQuoteEntitlements(tenantId, known.kind as QuoteKind);

  return getDatabase().transaction(async (tx) => {
    const { quote, opportunity, patient } = await lockQuote(tx, tenantId, quoteId);
    if (quote.status === 'opened') return { quote: await view(tx, tenantId, quote.id), professionalUserId: quote.professionalUserId, followupId: quote.followupId!, created: false };
    if (quote.status !== 'accepted') throw conflict('O paciente ainda não aceitou este orçamento.', 'QUOTE_NOT_ACCEPTED');
    if (!opportunity.patientId || !patient) throw conflict('Converta a oportunidade em paciente antes de abrir o acompanhamento.', 'QUOTE_PATIENT_REQUIRED');
    assertActive(patient);
    const deposit = requireDeposit(input.depositReceived, quote.depositCents);

    const kind = quote.offerKind as QuoteKind;
    const offerType = kind === 'procedures' ? 'quote' as const : kind;
    const offerId = kind === 'procedures' ? quote.id : quote.offerId!;
    const [live] = await tx.select({ id: followups.id }).from(followups).where(and(
      eq(followups.tenantId, tenantId), eq(followups.patientId, patient.id), eq(followups.offerType, offerType), eq(followups.offerId, offerId),
      notInArray(followups.status, ['completed', 'cancelled']),
    ));
    if (live) throw conflict('O paciente já tem um acompanhamento em aberto desta oferta.', 'QUOTE_OFFER_ALREADY_OPEN');

    // Itens e preço são os do orçamento. Contratos e anamneses seguem as regras de quem abre agora.
    const snapshot = snapshotOf(quote);
    const contracts = kind === 'plan'
      ? await resolveAppliedContracts(tenantId, await tx.select().from(planVersionContracts)
        .where(and(eq(planVersionContracts.tenantId, tenantId), eq(planVersionContracts.planVersionId, quote.planVersionId!)))
        .orderBy(asc(planVersionContracts.contractId)), tx)
      : [];
    if (contracts.some((contract) => contract.sourceDocxObjectKey)) await requireProfileOf(tx, tenantId, quote.professionalUserId);
    const offer: Offer = {
      name: snapshot.name, priceCents: quote.totalCents, planVersionId: quote.planVersionId, requireNewAnamnesis: snapshot.requireNewAnamnesis,
      validUntil: snapshot.validityDays ? new Date(now.getTime() + snapshot.validityDays * 86_400_000) : snapshot.validUntil ? new Date(snapshot.validUntil) : null,
      comboId: kind === 'combo' ? offerId : null, items: snapshot.items, contracts,
      snapshot: { kind: offerType, ...snapshot.snapshot },
    };
    const { followupId } = await materializeFollowup(tx, tenantId, patient, offer, { offerType, offerId, generatorUserId: quote.professionalUserId, itemsCreatedAt: now });
    await saveInstallments(tx, {
      tenantId, followupId, priceCents: quote.totalCents, actorUserId: userId,
      installments: followupSchedule(quote.depositCents, planOf(quote), civilDateOf(quote.acceptedAt!)),
    });
    if (deposit) await createPayment(tenantId, { followupId, amountCents: quote.depositCents, ...deposit, idempotencyKey: depositKey(quote.id) }, userId, tx);
    await tx.update(quotes).set({ status: 'opened', followupId, updatedAt: now }).where(eq(quotes.id, quote.id));
    await recordClinicAudit(tx, {
      tenantId, actorUserId: userId, action: 'quote.open', targetType: 'quote', targetId: quote.id,
      detail: { followupId, totalCents: quote.totalCents, depositReceived: !!deposit },
    });
    return { quote: await view(tx, tenantId, quote.id), professionalUserId: quote.professionalUserId, followupId, created: true };
  });
}
