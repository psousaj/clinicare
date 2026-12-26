/**
 * O que o paciente alcança pelo link do orçamento (spec 2.1 B). Só o primeiro nome, os itens e os valores: nada de
 * telefone ou dado de saúde. Abrir não aceita, e aceitar não registra dinheiro: o Pix é estático.
 */
import { and, eq, isNull, sql } from 'drizzle-orm';
import { consentText, privacyPath } from '@clinicare/config/legal';
import { crmOpportunities, followups, getDatabase, patients, payments, quotes, tenants } from '@clinicare/db';
import { civilDateOf } from './civil-date';
import { recordClinicAudit } from './clinic-audit';
import { advanceOpportunity } from './crm';
import { hasEntitlement } from './entitlements';
import { invalidInput } from './finance-input';
import { logoUrl } from './identity-images';
import { buildClinicPix } from './pix-charges';
import { ACCEPTED_LINK_DAYS, addDays } from './quote-rules';
import { hashQuoteToken, lockQuote, planOf, quoteMessage, sealAcceptance, snapshotOf, type QuoteRow } from './quotes';

type Database = ReturnType<typeof getDatabase>;
type Executor = Pick<Database, 'select'>;

const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const NAME_MAX = 120;
const USER_AGENT_MAX = 500;

// Inexistente, vencido, cancelado, reenviado, sem o recurso ou de clínica inativa: a mesma resposta.
const invalidLink = () => Object.assign(new Error('Link inválido ou expirado.'), { status: 404, code: 'QUOTE_LINK_INVALID' });

function visible(quote: QuoteRow, today: string) {
  if (quote.status === 'sent') return quote.validUntil >= today;
  if (quote.status !== 'accepted' && quote.status !== 'opened') return false;
  return addDays(civilDateOf(quote.acceptedAt!), ACCEPTED_LINK_DAYS) >= today;
}

/** O que um token alcança agora. */
async function usableQuote(executor: Executor, token: string, today: string) {
  const [found] = await executor.select({
    quote: quotes, opportunityName: crmOpportunities.name, patientName: patients.fullName,
    clinicName: tenants.name, logoObjectKey: tenants.logoObjectKey,
  }).from(quotes)
    .innerJoin(crmOpportunities, and(eq(crmOpportunities.tenantId, quotes.tenantId), eq(crmOpportunities.id, quotes.opportunityId)))
    .leftJoin(patients, and(eq(patients.tenantId, crmOpportunities.tenantId), eq(patients.id, crmOpportunities.patientId)))
    .innerJoin(tenants, eq(tenants.id, quotes.tenantId))
    .where(and(eq(quotes.tokenHash, hashQuoteToken(token)), isNull(crmOpportunities.deletedAt), isNull(patients.deletedAt), eq(tenants.active, true)));
  if (!found || !visible(found.quote, today)) throw invalidLink();
  return found;
}

/** Confere token e plano. O plano é consultado fora de transação, como no resto da API. */
async function publicLink(token: string, now: Date) {
  if (!TOKEN.test(token)) throw invalidLink();
  const found = await usableQuote(getDatabase(), token, civilDateOf(now));
  if (!(await hasEntitlement(found.quote.tenantId, 'sales.quotes'))) throw invalidLink();
  return found;
}

export async function quoteClinicId(token: string, now = new Date()) {
  return (await publicLink(token, now)).quote.tenantId;
}

/** A entrada: só depois do aceite, e sem Pix quando já consta como recebida. */
async function depositOf(quote: QuoteRow) {
  if (quote.status === 'sent' || !quote.depositCents) return null;
  if (quote.followupId) {
    const db = getDatabase();
    const [followup] = await db.select({ status: followups.status }).from(followups)
      .where(and(eq(followups.tenantId, quote.tenantId), eq(followups.id, quote.followupId)));
    const [paid] = await db.select({ cents: sql<string>`coalesce(sum(${payments.amountCents}), 0)` }).from(payments)
      .where(and(eq(payments.tenantId, quote.tenantId), eq(payments.followupId, quote.followupId), isNull(payments.deletedAt)));
    if (Number(paid!.cents) >= quote.depositCents) return { status: 'received' as const, pix: null };
    if (followup!.status === 'cancelled') return { status: 'pending' as const, pix: null };
  }
  return { status: 'pending' as const, pix: await buildClinicPix(quote.tenantId, quote.depositCents, `ORC${quote.number}`) };
}

async function publicView(token: string, found: Awaited<ReturnType<typeof usableQuote>>) {
  const { quote, clinicName } = found;
  const snapshot = snapshotOf(quote);
  // Em combo e plano o preço é do pacote: o preço por sessão de cada item não soma o subtotal.
  const priced = quote.offerKind === 'procedures';
  return {
    clinicName,
    logoUrl: logoUrl(found.logoObjectKey, `/public/quotes/${token}/logo`),
    number: quote.number,
    patientFirstName: (found.patientName ?? found.opportunityName).trim().split(/\s+/)[0]!,
    status: quote.status === 'sent' ? 'sent' as const : 'accepted' as const,
    offerName: snapshot.name,
    items: snapshot.items.map((item) => ({
      name: item.procedureName, sessions: item.sessionsTotal,
      ...(priced ? { unitPriceCents: item.priceCents, totalCents: item.priceCents * item.sessionsTotal } : {}),
    })),
    subtotalCents: quote.subtotalCents,
    discountCents: quote.discountCents,
    totalCents: quote.totalCents,
    depositCents: quote.depositCents,
    installments: planOf(quote).installments,
    validUntil: quote.validUntil,
    message: quoteMessage(quote),
    acceptedAt: quote.acceptedAt,
    deposit: await depositOf(quote),
    privacyPath: privacyPath(quote.tenantId),
  };
}

export async function readPublicQuote(token: string, now = new Date()) {
  return publicView(token, await publicLink(token, now));
}

function requireFullName(body: unknown) {
  const { fullName } = (body ?? {}) as { fullName?: unknown };
  const name = typeof fullName === 'string' ? fullName.replace(/\s+/g, ' ').trim() : '';
  if (name.length > NAME_MAX || name.split(' ').filter(Boolean).length < 2) throw invalidInput('Informe o seu nome completo.', 'QUOTE_NAME_REQUIRED');
  return name;
}

/**
 * Idempotente: repetir devolve o mesmo aceite, com a evidência do primeiro. O conteúdo de um orçamento enviado não
 * muda, e um link reenviado ou cancelado deixa de valer: o token identifica exatamente o que a pessoa leu.
 */
export async function acceptQuote(
  token: string, body: unknown, consentVersion: string, client: { ip: string | null; userAgent: string | null }, now = new Date(),
) {
  const fullName = requireFullName(body);
  const { quote: known } = await publicLink(token, now);
  const today = civilDateOf(now);
  const accepted = await getDatabase().transaction(async (tx) => {
    // Espera quem estiver cancelando, reenviando ou movendo; a releitura decide com o que ficou gravado.
    const { quote, opportunity } = await lockQuote(tx, known.tenantId, known.id).catch((error) => {
      if ((error as { status?: number }).status === 404) throw invalidLink();
      throw error;
    });
    const found = await usableQuote(tx, token, today);
    if (quote.status !== 'sent') return found;
    await tx.update(quotes).set({
      status: 'accepted', acceptedAt: now, updatedAt: now, consentVersion,
      ...sealAcceptance(quote.tenantId, quote.id, {
        fullName, ip: client.ip, userAgent: client.userAgent?.slice(0, USER_AGENT_MAX) ?? null,
        consentText: consentText('quote', found.clinicName), consentVersion,
      }),
    }).where(eq(quotes.id, quote.id));
    await advanceOpportunity(tx, quote.tenantId, opportunity, 'won', null);
    await recordClinicAudit(tx, { tenantId: quote.tenantId, actorUserId: null, action: 'quote.accept', targetType: 'quote', targetId: quote.id });
    return usableQuote(tx, token, today);
  });
  return publicView(token, accepted);
}
