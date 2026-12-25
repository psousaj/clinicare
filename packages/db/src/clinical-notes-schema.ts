/**
 * Evolução clínica e problemas do paciente (ADR 0022). Texto e motivo são cifrados. A evolução não é editada: a
 * retificação é outra linha, que aponta para a anterior, e a anulação só marca.
 */
import { sql } from 'drizzle-orm';
import { check, foreignKey, index, integer, pgTable, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { userTenantMemberships } from './auth-schema';
import { attendances, patients, tenants } from './relational-schema';

export const clinicalNotes = pgTable('clinical_notes', {
  id: uuid('id').defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull().references(() => tenants.id), patientId: uuid('patient_id').notNull(),
  attendanceId: uuid('attendance_id'), replacesId: uuid('replaces_id'),
  contentCiphertext: text('content_ciphertext').notNull(), contentNonce: text('content_nonce').notNull(), contentKeyVersion: integer('content_key_version').notNull(),
  occurredAt: timestamp('occurred_at', { withTimezone: true, mode: 'date' }).notNull(),
  authorUserId: text('author_user_id').notNull(),
  voidedAt: timestamp('voided_at', { withTimezone: true, mode: 'date' }), voidedByUserId: text('voided_by_user_id'),
  voidReasonCiphertext: text('void_reason_ciphertext'), voidReasonNonce: text('void_reason_nonce'), voidReasonKeyVersion: integer('void_reason_key_version'),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
}, (t) => [
  unique('clinical_notes_tenant_patient_id_unique').on(t.tenantId, t.patientId, t.id),
  // Uma evolução tem no máximo uma retificação.
  uniqueIndex('clinical_notes_replaces_unique').on(t.tenantId, t.replacesId).where(sql`${t.replacesId} is not null`),
  index('clinical_notes_patient_idx').on(t.tenantId, t.patientId, t.occurredAt),
  foreignKey({ columns: [t.tenantId, t.patientId], foreignColumns: [patients.tenantId, patients.id], name: 'clinical_notes_patient_fk' }),
  foreignKey({ columns: [t.tenantId, t.attendanceId], foreignColumns: [attendances.tenantId, attendances.id], name: 'clinical_notes_attendance_fk' }),
  // A retificada é sempre do mesmo paciente.
  foreignKey({ columns: [t.tenantId, t.patientId, t.replacesId], foreignColumns: [t.tenantId, t.patientId, t.id], name: 'clinical_notes_replaces_fk' }),
  foreignKey({ columns: [t.authorUserId, t.tenantId], foreignColumns: [userTenantMemberships.userId, userTenantMemberships.tenantId], name: 'clinical_notes_author_fk' }),
  foreignKey({ columns: [t.voidedByUserId, t.tenantId], foreignColumns: [userTenantMemberships.userId, userTenantMemberships.tenantId], name: 'clinical_notes_voider_fk' }),
  check('clinical_notes_replaces_other', sql`${t.replacesId} is null or ${t.replacesId} <> ${t.id}`),
  check('clinical_notes_void_valid', sql`(${t.voidedAt} is null and ${t.voidedByUserId} is null and ${t.voidReasonCiphertext} is null and ${t.voidReasonNonce} is null and ${t.voidReasonKeyVersion} is null) or (${t.voidedAt} is not null and ${t.voidedByUserId} is not null and ${t.voidReasonCiphertext} is not null and ${t.voidReasonNonce} is not null and ${t.voidReasonKeyVersion} is not null)`),
  index('clinical_notes_attendance_fk_idx').on(t.tenantId, t.attendanceId).where(sql`${t.attendanceId} is not null`),
]);

export const patientProblems = pgTable('patient_problems', {
  id: uuid('id').defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull().references(() => tenants.id), patientId: uuid('patient_id').notNull(),
  kind: text('kind').notNull(),
  contentCiphertext: text('content_ciphertext').notNull(), contentNonce: text('content_nonce').notNull(), contentKeyVersion: integer('content_key_version').notNull(),
  createdByUserId: text('created_by_user_id').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  resolvedAt: timestamp('resolved_at', { withTimezone: true, mode: 'date' }), resolvedByUserId: text('resolved_by_user_id'),
}, (t) => [
  index('patient_problems_patient_idx').on(t.tenantId, t.patientId, t.createdAt),
  foreignKey({ columns: [t.tenantId, t.patientId], foreignColumns: [patients.tenantId, patients.id], name: 'patient_problems_patient_fk' }),
  foreignKey({ columns: [t.createdByUserId, t.tenantId], foreignColumns: [userTenantMemberships.userId, userTenantMemberships.tenantId], name: 'patient_problems_author_fk' }),
  foreignKey({ columns: [t.resolvedByUserId, t.tenantId], foreignColumns: [userTenantMemberships.userId, userTenantMemberships.tenantId], name: 'patient_problems_resolver_fk' }),
  check('patient_problems_kind_valid', sql`${t.kind} in ('problem','allergy','medication','observation')`),
  check('patient_problems_resolution_valid', sql`(${t.resolvedAt} is null) = (${t.resolvedByUserId} is null)`),
]);
