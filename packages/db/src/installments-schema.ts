/**
 * Cronograma de vencimentos de um acompanhamento, inclusive o do atendimento avulso (ADR 0021). Só o combinado é
 * gravado; o que está pago, atrasado ou a vencer é calculado na leitura.
 */
import { sql } from 'drizzle-orm';
import { check, date, foreignKey, index, integer, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { userTenantMemberships } from './auth-schema';
import { followups, tenants } from './relational-schema';

export const followupInstallments = pgTable('followup_installments', {
  id: uuid('id').defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull().references(() => tenants.id), followupId: uuid('followup_id').notNull(),
  position: integer('position').notNull(), dueOn: date('due_on', { mode: 'string' }).notNull(), amountCents: integer('amount_cents').notNull(),
  createdByUserId: text('created_by_user_id').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
}, (t) => [
  unique('followup_installments_position_unique').on(t.tenantId, t.followupId, t.position),
  index('followup_installments_due_idx').on(t.tenantId, t.dueOn),
  foreignKey({ columns: [t.tenantId, t.followupId], foreignColumns: [followups.tenantId, followups.id], name: 'followup_installments_followup_fk' }),
  foreignKey({ columns: [t.createdByUserId, t.tenantId], foreignColumns: [userTenantMemberships.userId, userTenantMemberships.tenantId], name: 'followup_installments_creator_fk' }),
  check('followup_installments_position_valid', sql`${t.position} between 1 and 24`),
  check('followup_installments_amount_positive', sql`${t.amountCents} > 0`),
]);
