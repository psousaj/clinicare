/**
 * Consentimento dado em formulário público (ADR 0023): o quê, a versão do texto e a hora. Sem IP. Aponta para
 * exatamente um registro, o que o consentimento autorizou.
 */
import { sql } from 'drizzle-orm';
import { check, foreignKey, index, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { appliedAnamneses, appointments, crmOpportunities, tenants } from './relational-schema';

export const publicConsents = pgTable('public_consents', {
  id: uuid('id').defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  context: text('context').notNull(), documentVersion: text('document_version').notNull(),
  acceptedAt: timestamp('accepted_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  opportunityId: uuid('opportunity_id'), appliedAnamnesisId: uuid('applied_anamnesis_id'), appointmentId: uuid('appointment_id'),
}, (t) => [
  foreignKey({ columns: [t.tenantId, t.opportunityId], foreignColumns: [crmOpportunities.tenantId, crmOpportunities.id], name: 'public_consents_opportunity_fk' }),
  foreignKey({ columns: [t.tenantId, t.appliedAnamnesisId], foreignColumns: [appliedAnamneses.tenantId, appliedAnamneses.id], name: 'public_consents_applied_anamnesis_fk' }),
  foreignKey({ columns: [t.tenantId, t.appointmentId], foreignColumns: [appointments.tenantId, appointments.id], name: 'public_consents_appointment_fk' }),
  uniqueIndex('public_consents_anamnesis_unique').on(t.tenantId, t.appliedAnamnesisId, t.documentVersion).where(sql`${t.appliedAnamnesisId} is not null`),
  index('public_consents_appointment_idx').on(t.tenantId, t.appointmentId).where(sql`${t.appointmentId} is not null`),
  index('public_consents_opportunity_idx').on(t.tenantId, t.opportunityId).where(sql`${t.opportunityId} is not null`),
  check('public_consents_one_reference', sql`num_nonnulls(${t.opportunityId}, ${t.appliedAnamnesisId}, ${t.appointmentId}) = 1`),
  check('public_consents_context_matches', sql`(${t.context} = 'site' and ${t.opportunityId} is not null) or (${t.context} = 'anamnesis' and ${t.appliedAnamnesisId} is not null) or (${t.context} = 'appointment_confirmation' and ${t.appointmentId} is not null)`),
  check('public_consents_version_not_empty', sql`length(trim(${t.documentVersion})) > 0`),
]);
