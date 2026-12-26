/** WhatsApp da clínica (ADR 0028 e 0029): a instância de cada uma no WuzAPI e o que o sistema já enviou. */
import { sql } from 'drizzle-orm';
import { boolean, check, foreignKey, integer, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { appointments, followupContracts, tenants } from './relational-schema';

const instant = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

export const clinicWhatsapp = pgTable('clinic_whatsapp', {
  tenantId: uuid('tenant_id').primaryKey(),
  instanceId: text('instance_id').notNull(),
  tokenCiphertext: text('token_ciphertext').notNull(),
  tokenNonce: text('token_nonce').notNull(),
  tokenKeyVersion: integer('token_key_version').notNull(),
  autoConfirm: boolean('auto_confirm').notNull().default(true),
  autoContract: boolean('auto_contract').notNull().default(false),
  /** Quando o envio do contrato foi ligado: o que esperava assinatura antes não é enviado. */
  autoContractSince: instant('auto_contract_since'),
  /** Até quando a vez de enviar está com alguém. */
  sendingUntil: instant('sending_until'),
  /** Primeira vez que a sessão foi vista logada. */
  connectedAt: instant('connected_at'),
  /** Desde quando foi vista fora, depois de já ter conectado. */
  droppedAt: instant('dropped_at'),
  createdAt: instant('created_at').notNull().defaultNow(),
  updatedAt: instant('updated_at').notNull().defaultNow(),
}, (t) => [
  foreignKey({ columns: [t.tenantId], foreignColumns: [tenants.id], name: 'clinic_whatsapp_tenant_fk' }).onDelete('cascade'),
]);

export const whatsappDeliveries = pgTable('whatsapp_deliveries', {
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
  appointmentId: uuid('appointment_id').notNull(),
  startsAt: instant('starts_at').notNull(),
  status: text('status').notNull(),
  errorCode: text('error_code'),
  createdAt: instant('created_at').notNull().defaultNow(),
  updatedAt: instant('updated_at').notNull().defaultNow(),
}, (t) => [
  unique('whatsapp_deliveries_appointment_start_unique').on(t.tenantId, t.appointmentId, t.startsAt),
  foreignKey({ columns: [t.tenantId, t.appointmentId], foreignColumns: [appointments.tenantId, appointments.id], name: 'whatsapp_deliveries_appointment_fk' }).onDelete('cascade'),
  check('whatsapp_deliveries_status_valid', sql`${t.status} in ('sending', 'sent', 'failed')`),
  check('whatsapp_deliveries_error_code_valid', sql`${t.errorCode} is null or ${t.errorCode} ~ '^[a-z_]{1,40}$'`),
]);

export const whatsappContractDeliveries = pgTable('whatsapp_contract_deliveries', {
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
  followupContractId: uuid('followup_contract_id').notNull(),
  status: text('status').notNull(),
  errorCode: text('error_code'),
  sentAt: instant('sent_at'),
  createdAt: instant('created_at').notNull().defaultNow(),
  updatedAt: instant('updated_at').notNull().defaultNow(),
}, (t) => [
  unique('whatsapp_contract_deliveries_contract_unique').on(t.tenantId, t.followupContractId),
  foreignKey({ columns: [t.tenantId, t.followupContractId], foreignColumns: [followupContracts.tenantId, followupContracts.id], name: 'whatsapp_contract_deliveries_contract_fk' }).onDelete('cascade'),
  check('whatsapp_contract_deliveries_status_valid', sql`${t.status} in ('sending', 'sent', 'failed')`),
  check('whatsapp_contract_deliveries_error_code_valid', sql`${t.errorCode} is null or ${t.errorCode} ~ '^[a-z_]{1,40}$'`),
]);
