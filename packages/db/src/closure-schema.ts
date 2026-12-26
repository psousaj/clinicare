/**
 * Encerramento de uma clínica (ADR 0027): o pedido, a exportação, a entrega e o apagamento. A linha sobrevive à clínica,
 * por isso `tenantId` não referencia `tenants`.
 */
import { sql } from 'drizzle-orm';
import { check, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { platformAdmins } from './relational-schema';

const at = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const admin = (name: string) => uuid(name).references(() => platformAdmins.id);

export const clinicClosures = pgTable('clinic_closures', {
  id: uuid('id').defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull(), clinicName: text('clinic_name').notNull(),
  requestReference: text('request_reference').notNull(), closedAt: at('closed_at').notNull().defaultNow(), closedByAdminId: admin('closed_by_admin_id').notNull(),
  eraseAfter: at('erase_after').notNull(),
  exportedAt: at('exported_at'), exportedByAdminId: admin('exported_by_admin_id'), exportManifestHash: text('export_manifest_hash'),
  exportCounts: jsonb('export_counts').$type<Record<string, number>>(), exportMissingFiles: jsonb('export_missing_files').$type<string[]>(),
  deliveredAt: at('delivered_at'), deliveryReference: text('delivery_reference'), deliveredByAdminId: admin('delivered_by_admin_id'),
  reopenedAt: at('reopened_at'), reopenedByAdminId: admin('reopened_by_admin_id'),
  eraseStartedAt: at('erase_started_at'), erasedByAdminId: admin('erased_by_admin_id'), erasedAt: at('erased_at'),
  erasedCounts: jsonb('erased_counts').$type<{ rows: Record<string, number>; users: number; objects: number; missingFilesAccepted: number }>(),
}, (t) => [
  uniqueIndex('clinic_closures_open_unique').on(t.tenantId).where(sql`${t.reopenedAt} is null`),
  check('clinic_closures_delivery_after_export', sql`${t.deliveredAt} is null or ${t.exportedAt} is not null`),
  check('clinic_closures_erased_after_start', sql`${t.erasedAt} is null or ${t.eraseStartedAt} is not null`),
  check('clinic_closures_erasing_not_reopened', sql`${t.eraseStartedAt} is null or ${t.reopenedAt} is null`),
]);
