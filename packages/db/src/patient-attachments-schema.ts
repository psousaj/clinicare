/**
 * Anexos e exames do paciente (spec 2.1 F). O arquivo fica no storage privado; título, nome original e motivo da
 * exclusão são cifrados. Não há edição: exclui-se com motivo, o registro fica e o objeto é apagado pela fila.
 */
import { sql } from 'drizzle-orm';
import { check, date, foreignKey, index, integer, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { userTenantMemberships } from './auth-schema';
import { attendances, patients, tenants } from './relational-schema';

export const patientAttachments = pgTable('patient_attachments', {
  // O id nasce no presign e vai assinado no token de envio: o mesmo token não grava duas vezes.
  id: uuid('id').primaryKey(), tenantId: uuid('tenant_id').notNull().references(() => tenants.id), patientId: uuid('patient_id').notNull(),
  attendanceId: uuid('attendance_id'), category: text('category').notNull(), documentDate: date('document_date', { mode: 'string' }),
  objectKey: text('object_key').notNull(), contentType: text('content_type').notNull(), contentSize: integer('content_size').notNull(), contentHash: text('content_hash').notNull(),
  titleCiphertext: text('title_ciphertext').notNull(), titleNonce: text('title_nonce').notNull(), titleKeyVersion: integer('title_key_version').notNull(),
  originalNameCiphertext: text('original_name_ciphertext'), originalNameNonce: text('original_name_nonce'), originalNameKeyVersion: integer('original_name_key_version'),
  uploadedByUserId: text('uploaded_by_user_id').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  deletedAt: timestamp('deleted_at', { withTimezone: true, mode: 'date' }), deletedByUserId: text('deleted_by_user_id'),
  deleteReasonCiphertext: text('delete_reason_ciphertext'), deleteReasonNonce: text('delete_reason_nonce'), deleteReasonKeyVersion: integer('delete_reason_key_version'),
}, (t) => [
  unique('patient_attachments_object_key_unique').on(t.objectKey),
  index('patient_attachments_patient_idx').on(t.tenantId, t.patientId, t.createdAt),
  foreignKey({ columns: [t.tenantId, t.patientId], foreignColumns: [patients.tenantId, patients.id], name: 'patient_attachments_patient_fk' }),
  foreignKey({ columns: [t.tenantId, t.attendanceId], foreignColumns: [attendances.tenantId, attendances.id], name: 'patient_attachments_attendance_fk' }),
  foreignKey({ columns: [t.uploadedByUserId, t.tenantId], foreignColumns: [userTenantMemberships.userId, userTenantMemberships.tenantId], name: 'patient_attachments_uploader_fk' }),
  foreignKey({ columns: [t.deletedByUserId, t.tenantId], foreignColumns: [userTenantMemberships.userId, userTenantMemberships.tenantId], name: 'patient_attachments_deleter_fk' }),
  check('patient_attachments_category_valid', sql`${t.category} in ('exam','document','prescription','other')`),
  check('patient_attachments_content_type_valid', sql`${t.contentType} in ('application/pdf','image/jpeg','image/png','image/webp')`),
  check('patient_attachments_size_valid', sql`${t.contentSize} between 1 and 20000000`),
  check('patient_attachments_object_key_opaque', sql`is_object_key(${t.objectKey})`),
  check('patient_attachments_original_name_protected', sql`(${t.originalNameCiphertext} is null and ${t.originalNameNonce} is null and ${t.originalNameKeyVersion} is null) or (${t.originalNameCiphertext} is not null and ${t.originalNameNonce} is not null and ${t.originalNameKeyVersion} is not null)`),
  check('patient_attachments_deletion_valid', sql`(${t.deletedAt} is null and ${t.deletedByUserId} is null and ${t.deleteReasonCiphertext} is null and ${t.deleteReasonNonce} is null and ${t.deleteReasonKeyVersion} is null) or (${t.deletedAt} is not null and ${t.deletedByUserId} is not null and ${t.deleteReasonCiphertext} is not null and ${t.deleteReasonNonce} is not null and ${t.deleteReasonKeyVersion} is not null)`),
  index('patient_attachments_attendance_fk_idx').on(t.tenantId, t.attendanceId).where(sql`${t.attendanceId} is not null`),
]);
