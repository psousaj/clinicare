/** Bloqueio de horário da agenda (ADR 0020). O título é cifrado; sem profissional, vale para a clínica toda. */
import { sql } from 'drizzle-orm';
import { check, date, foreignKey, index, integer, pgTable, smallint, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { userTenantMemberships } from './auth-schema';
import { tenants } from './relational-schema';

export const scheduleBlocks = pgTable('schedule_blocks', {
  id: uuid('id').defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  professionalUserId: text('professional_user_id'),
  titleCiphertext: text('title_ciphertext').notNull(), titleNonce: text('title_nonce').notNull(), titleKeyVersion: integer('title_key_version').notNull(),
  startsOn: date('starts_on', { mode: 'string' }).notNull(), endsOn: date('ends_on', { mode: 'string' }),
  weekdays: smallint('weekdays').array().notNull().default(sql`'{}'`),
  startMinute: integer('start_minute').notNull(), endMinute: integer('end_minute').notNull(),
  createdByUserId: text('created_by_user_id').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(), updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
}, (t) => [
  unique('schedule_blocks_tenant_id_unique').on(t.tenantId, t.id),
  index('schedule_blocks_tenant_starts_idx').on(t.tenantId, t.startsOn),
  foreignKey({ columns: [t.professionalUserId, t.tenantId], foreignColumns: [userTenantMemberships.userId, userTenantMemberships.tenantId], name: 'schedule_blocks_professional_fk' }),
  foreignKey({ columns: [t.createdByUserId, t.tenantId], foreignColumns: [userTenantMemberships.userId, userTenantMemberships.tenantId], name: 'schedule_blocks_author_fk' }),
  check('schedule_blocks_period_valid', sql`${t.endsOn} is null or ${t.endsOn} >= ${t.startsOn}`),
  check('schedule_blocks_end_required', sql`${t.endsOn} is not null or cardinality(${t.weekdays}) > 0`),
  check('schedule_blocks_weekdays_valid', sql`${t.weekdays} <@ array[0,1,2,3,4,5,6]::smallint[]`),
  check('schedule_blocks_minutes_valid', sql`${t.startMinute} >= 0 and ${t.endMinute} <= 1440 and ${t.endMinute} > ${t.startMinute}`),
]);
