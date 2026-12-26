/**
 * Arquivos e espaço de cada clínica no bucket, medidos pela API e lidos pelo painel (ADR 0009). Sem linha, a clínica
 * ainda não foi medida.
 */
import { sql } from 'drizzle-orm';
import { bigint, check, foreignKey, integer, pgTable, timestamp, uuid } from 'drizzle-orm/pg-core';
import { tenants } from './relational-schema';

export const clinicStorageUsage = pgTable('clinic_storage_usage', {
  tenantId: uuid('tenant_id').primaryKey(),
  files: integer('files').notNull(),
  bytes: bigint('bytes', { mode: 'number' }).notNull(),
  measuredAt: timestamp('measured_at', { withTimezone: true, mode: 'date' }).notNull(),
}, (t) => [
  foreignKey({ columns: [t.tenantId], foreignColumns: [tenants.id], name: 'clinic_storage_usage_tenant_fk' }).onDelete('cascade'),
  check('clinic_storage_usage_files_valid', sql`${t.files} >= 0`),
  check('clinic_storage_usage_bytes_valid', sql`${t.bytes} >= 0`),
]);
