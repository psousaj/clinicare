import { boolean, check, foreignKey, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uuid, unique, uniqueIndex } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { tenants } from './relational-schema';

export const authUsers = pgTable('user', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
  emailVerified: boolean('email_verified').notNull().default(false),
  image: text('image'),
  // Fora dos campos do Better Auth de propósito: as rotas nativas não o gravam nem o devolvem.
  photoObjectKey: text('photo_object_key'),
  defaultSignaturePng: text('default_signature_png'),
  initialPasswordChoice: text('initial_password_choice').notNull().default('pending'),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
});

export const userTenantMemberships = pgTable('user_tenant_memberships', {
  userId: text('user_id').notNull().references(() => authUsers.id),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  role: text('role').notNull().default('admin'),
  // Vínculo inativo se comporta como conta sem acesso; o histórico da pessoa continua apontando para ele.
  active: boolean('active').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.userId, table.tenantId], name: 'user_tenant_memberships_pk' }),
  index('user_tenant_memberships_tenant_idx').on(table.tenantId),
  check('user_tenant_memberships_role_valid', sql`${table.role} in ('admin', 'professional', 'reception')`),
]);

export const professionals = pgTable('professionals', {
  // Keep the user-only uniqueness constraint until #50 removes the legacy schema contract.
  id: uuid('id').defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull().references(() => tenants.id), userId: text('user_id').notNull().references(() => authUsers.id), registrationType: text('registration_type').notNull(), registrationNumber: text('registration_number').notNull(), registrationState: text('registration_state'), active: boolean('active').notNull().default(true), createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(), updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
}, (table) => [
  index('professionals_tenant_idx').on(table.tenantId),
  unique('professionals_tenant_id_unique').on(table.tenantId, table.id),
  unique('professionals_tenant_user_unique').on(table.tenantId, table.userId),
  foreignKey({
    columns: [table.userId, table.tenantId],
    foreignColumns: [userTenantMemberships.userId, userTenantMemberships.tenantId],
    name: 'professionals_user_tenant_membership_fk',
  }),
]);

export const clinicInvitations = pgTable('clinic_invitations', {
  id: uuid('id').defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  emailCiphertext: text('email_ciphertext').notNull(),
  emailNonce: text('email_nonce').notNull(),
  emailKeyVersion: integer('email_key_version').notNull(),
  emailSearchHash: text('email_search_hash').notNull(),
  emailSearchKeyVersion: integer('email_search_key_version').notNull(),
  role: text('role').notNull(),
  emailTokenHash: text('email_token_hash').notNull(),
  linkTokenHash: text('link_token_hash').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'date' }).notNull(),
  emailSentAt: timestamp('email_sent_at', { withTimezone: true, mode: 'date' }),
  invitedByUserId: text('invited_by_user_id').notNull(),
  acceptedAt: timestamp('accepted_at', { withTimezone: true, mode: 'date' }),
  acceptedByUserId: text('accepted_by_user_id'),
  revokedAt: timestamp('revoked_at', { withTimezone: true, mode: 'date' }),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
}, (table) => [
  check('clinic_invitations_role_valid', sql`${table.role} in ('admin', 'professional', 'reception')`),
  check('clinic_invitations_single_outcome', sql`${table.acceptedAt} is null or ${table.revokedAt} is null`),
  check('clinic_invitations_accept_pair', sql`(${table.acceptedAt} is null) = (${table.acceptedByUserId} is null)`),
  unique('clinic_invitations_email_token_unique').on(table.emailTokenHash),
  unique('clinic_invitations_link_token_unique').on(table.linkTokenHash),
  foreignKey({ columns: [table.invitedByUserId, table.tenantId], foreignColumns: [userTenantMemberships.userId, userTenantMemberships.tenantId], name: 'clinic_invitations_inviter_fk' }),
  foreignKey({ columns: [table.acceptedByUserId], foreignColumns: [authUsers.id], name: 'clinic_invitations_accepter_fk' }),
  uniqueIndex('clinic_invitations_pending_email_unique').on(table.tenantId, table.emailSearchHash).where(sql`${table.acceptedAt} is null and ${table.revokedAt} is null`),
  index('clinic_invitations_tenant_idx').on(table.tenantId, table.createdAt),
]);

/** Auditoria da própria clínica. `detail` nunca leva dado pessoal. */
export const clinicAuditLog = pgTable('clinic_audit_log', {
  id: uuid('id').defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  actorUserId: text('actor_user_id'),
  action: text('action').notNull(),
  targetType: text('target_type').notNull(),
  targetId: text('target_id'),
  detail: jsonb('detail').notNull().default({}),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
}, (table) => [
  check('clinic_audit_log_action_not_empty', sql`length(trim(${table.action})) > 0`),
  check('clinic_audit_log_target_not_empty', sql`length(trim(${table.targetType})) > 0`),
  foreignKey({ columns: [table.actorUserId], foreignColumns: [authUsers.id], name: 'clinic_audit_log_actor_fk' }),
  index('clinic_audit_log_tenant_idx').on(table.tenantId, table.createdAt),
]);

export const authSessions = pgTable('session', {
  id: text('id').primaryKey(),
  expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'date' }).notNull(),
  token: text('token').notNull().unique(),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  ipAddress: text('ip_address'),
  userAgent: text('user_agent'),
  userId: text('user_id').notNull().references(() => authUsers.id, { onDelete: 'cascade' }),
}, (table) => [index('session_user_id_idx').on(table.userId)]);

export const authAccounts = pgTable('account', {
  id: text('id').primaryKey(),
  accountId: text('account_id').notNull(),
  providerId: text('provider_id').notNull(),
  userId: text('user_id').notNull().references(() => authUsers.id, { onDelete: 'cascade' }),
  accessToken: text('access_token'),
  refreshToken: text('refresh_token'),
  idToken: text('id_token'),
  accessTokenExpiresAt: timestamp('access_token_expires_at', { withTimezone: true, mode: 'date' }),
  refreshTokenExpiresAt: timestamp('refresh_token_expires_at', { withTimezone: true, mode: 'date' }),
  scope: text('scope'),
  password: text('password'),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
}, (table) => [index('account_user_id_idx').on(table.userId), index('account_provider_account_idx').on(table.providerId, table.accountId)]);

export const authVerifications = pgTable('verification', {
  id: text('id').primaryKey(),
  identifier: text('identifier').notNull(),
  value: text('value').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'date' }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
}, (table) => [index('verification_identifier_idx').on(table.identifier), index('verification_expires_at_idx').on(table.expiresAt)]);

export const authSchema = {
  user: authUsers,
  userTenantMemberships,
  session: authSessions,
  account: authAccounts,
  verification: authVerifications,
};

export type AuthUser = typeof authUsers.$inferSelect;
export type UserTenantMembership = typeof userTenantMemberships.$inferSelect;
export type AuthSession = typeof authSessions.$inferSelect;
