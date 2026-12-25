/**
 * Orçamento online (ADR 0024). Depois de enviado, o conteúdo não muda: itens, preços, desconto e parcelas são uma
 * fotografia do catálogo. A mensagem ao paciente e a evidência do aceite são cifradas.
 */
import { sql } from 'drizzle-orm';
import { check, date, foreignKey, index, integer, jsonb, pgTable, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { userTenantMemberships } from './auth-schema';
import { crmOpportunities, followups, tenants } from './relational-schema';

export const quotes = pgTable('quotes', {
  id: uuid('id').defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  number: integer('number').notNull(), opportunityId: uuid('opportunity_id').notNull(), professionalUserId: text('professional_user_id').notNull(),
  offerKind: text('offer_kind').notNull(), offerId: uuid('offer_id'), planVersionId: uuid('plan_version_id'),
  /** Só o que veio do catálogo. */
  offerSnapshot: jsonb('offer_snapshot').notNull(),
  subtotalCents: integer('subtotal_cents').notNull(), discountCents: integer('discount_cents').notNull(), totalCents: integer('total_cents').notNull(),
  depositCents: integer('deposit_cents').notNull(), paymentPlan: jsonb('payment_plan').notNull(), validUntil: date('valid_until', { mode: 'string' }).notNull(),
  status: text('status').notNull().default('draft'), tokenHash: text('token_hash'),
  sentAt: timestamp('sent_at', { withTimezone: true, mode: 'date' }), acceptedAt: timestamp('accepted_at', { withTimezone: true, mode: 'date' }),
  cancelledAt: timestamp('cancelled_at', { withTimezone: true, mode: 'date' }), followupId: uuid('followup_id'),
  messageCiphertext: text('message_ciphertext'), messageNonce: text('message_nonce'), messageKeyVersion: integer('message_key_version'),
  consentVersion: text('consent_version'),
  acceptanceCiphertext: text('acceptance_ciphertext'), acceptanceNonce: text('acceptance_nonce'), acceptanceKeyVersion: integer('acceptance_key_version'),
  createdByUserId: text('created_by_user_id').notNull(),
  /** Quem deu o desconto em vigor; nulo sem desconto. */
  discountByUserId: text('discount_by_user_id'),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
}, (t) => [
  unique('quotes_number_unique').on(t.tenantId, t.number),
  unique('quotes_token_unique').on(t.tokenHash),
  unique('quotes_followup_unique').on(t.tenantId, t.followupId),
  uniqueIndex('quotes_one_sent_per_opportunity').on(t.tenantId, t.opportunityId).where(sql`${t.status} = 'sent'`),
  index('quotes_opportunity_idx').on(t.tenantId, t.opportunityId),
  foreignKey({ columns: [t.tenantId, t.opportunityId], foreignColumns: [crmOpportunities.tenantId, crmOpportunities.id], name: 'quotes_opportunity_fk' }),
  foreignKey({ columns: [t.tenantId, t.followupId], foreignColumns: [followups.tenantId, followups.id], name: 'quotes_followup_fk' }),
  foreignKey({ columns: [t.professionalUserId, t.tenantId], foreignColumns: [userTenantMemberships.userId, userTenantMemberships.tenantId], name: 'quotes_professional_fk' }),
  foreignKey({ columns: [t.createdByUserId, t.tenantId], foreignColumns: [userTenantMemberships.userId, userTenantMemberships.tenantId], name: 'quotes_creator_fk' }),
  foreignKey({ columns: [t.discountByUserId, t.tenantId], foreignColumns: [userTenantMemberships.userId, userTenantMemberships.tenantId], name: 'quotes_discount_author_fk' }),
  check('quotes_number_positive', sql`${t.number} > 0`),
  check('quotes_offer_valid', sql`(${t.offerKind} = 'combo' and ${t.offerId} is not null and ${t.planVersionId} is null) or (${t.offerKind} = 'plan' and ${t.offerId} is not null and ${t.planVersionId} is not null) or (${t.offerKind} = 'procedures' and ${t.offerId} is null and ${t.planVersionId} is null)`),
  check('quotes_amounts_valid', sql`${t.discountCents} >= 0 and ${t.totalCents} > 0 and ${t.totalCents} = ${t.subtotalCents} - ${t.discountCents} and ${t.depositCents} between 0 and ${t.totalCents}`),
  check('quotes_status_valid', sql`${t.status} in ('draft', 'sent', 'accepted', 'opened', 'cancelled')`),
  check('quotes_sent_has_link', sql`${t.status} not in ('sent', 'accepted', 'opened') or (${t.tokenHash} is not null and ${t.sentAt} is not null)`),
  check('quotes_acceptance_valid', sql`${t.status} not in ('accepted', 'opened') or (${t.acceptedAt} is not null and ${t.consentVersion} is not null and ${t.acceptanceCiphertext} is not null)`),
  check('quotes_opened_has_followup', sql`(${t.status} = 'opened') = (${t.followupId} is not null)`),
]);
