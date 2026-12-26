import { sql } from 'drizzle-orm';
import { boolean, check, date, index, integer, jsonb, pgTable, primaryKey, text, timestamp, unique, uniqueIndex, uuid, foreignKey } from 'drizzle-orm/pg-core';
import { userTenantMemberships } from './auth-schema';

export const tenants = pgTable('tenants', {
  id: uuid('id').defaultRandom().primaryKey(),
  name: text('name').notNull(),
  cnpj: text('cnpj'),
  address: text('address'),
  phone: text('phone'),
  // Chave do objeto privado: nunca vai numa resposta da API.
  logoObjectKey: text('logo_object_key'),
  active: boolean('active').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
}, (t) => [check('tenants_name_not_empty', sql`length(trim(${t.name})) > 0`), unique('tenants_id_unique').on(t.id)]);

export const saasPlans = pgTable('saas_plans', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  rank: integer('rank').notNull(),
  priceCents: integer('price_cents'),
  billingInterval: text('billing_interval'),
  available: boolean('available').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
}, (t) => [
  check('saas_plans_id_valid', sql`${t.id} in ('free', 'standard', 'pro')`),
  unique('saas_plans_rank_unique').on(t.rank),
  check('saas_plans_rank_valid', sql`${t.rank} between 0 and 2`),
  check('saas_plans_price_valid', sql`${t.priceCents} is null or ${t.priceCents} >= 0`),
  check('saas_plans_interval_valid', sql`${t.billingInterval} is null or ${t.billingInterval} in ('month', 'year')`),
  check('saas_plans_commercial_pair_valid', sql`(${t.priceCents} is null and ${t.billingInterval} is null) or (${t.priceCents} is not null and ${t.billingInterval} is not null)`),
]);

// Catálogo fixo de funcionalidades, definido por migration: o painel edita a matriz dos planos
// e as exceções por clínica, mas não cria funcionalidades.
export const saasFeatures = pgTable('saas_features', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
}, (t) => [
  check('saas_features_id_not_empty', sql`length(trim(${t.id})) > 0`),
  check('saas_features_name_not_empty', sql`length(trim(${t.name})) > 0`),
]);

export const saasPlanFeatures = pgTable('saas_plan_features', {
  planId: text('plan_id').notNull().references(() => saasPlans.id),
  featureId: text('feature_id').notNull().references(() => saasFeatures.id),
}, (t) => [
  primaryKey({ columns: [t.planId, t.featureId], name: 'saas_plan_features_pk' }),
  index('saas_plan_features_feature_idx').on(t.featureId),
]);

// Exceção comercial por clínica: libera ('grant') ou bloqueia ('revoke') uma funcionalidade
// em relação ao que o plano efetivo daria. Exceção expirada (expires_at <= now()) é ignorada.
export const clinicEntitlements = pgTable('clinic_entitlements', {
  id: uuid('id').defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  featureId: text('feature_id').notNull().references(() => saasFeatures.id),
  mode: text('mode').notNull(),
  reason: text('reason').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'date' }),
  createdByAdminId: uuid('created_by_admin_id').notNull().references(() => platformAdmins.id),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
}, (t) => [
  unique('clinic_entitlements_tenant_feature_unique').on(t.tenantId, t.featureId),
  index('clinic_entitlements_tenant_idx').on(t.tenantId),
  check('clinic_entitlements_mode_valid', sql`${t.mode} in ('grant', 'revoke')`),
  check('clinic_entitlements_reason_not_empty', sql`length(trim(${t.reason})) > 0`),
]);

export const clinicSubscriptions = pgTable('clinic_subscriptions', {
  id: uuid('id').defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  planId: text('plan_id').notNull().references(() => saasPlans.id),
  status: text('status').notNull(),
  startedAt: timestamp('started_at', { withTimezone: true, mode: 'date' }).notNull(),
  endedAt: timestamp('ended_at', { withTimezone: true, mode: 'date' }),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
}, (t) => [
  unique('clinic_subscriptions_tenant_id_unique').on(t.tenantId, t.id),
  index('clinic_subscriptions_tenant_created_idx').on(t.tenantId, t.createdAt),
  uniqueIndex('clinic_subscriptions_current_tenant_unique').on(t.tenantId).where(sql`${t.endedAt} is null`),
  check('clinic_subscriptions_status_valid', sql`${t.status} in ('active', 'paused', 'inactive')`),
  check('clinic_subscriptions_interval_valid', sql`${t.endedAt} is null or ${t.endedAt} >= ${t.startedAt}`),
]);

export const saasSubscriptionEvents = pgTable('saas_subscription_events', {
  id: uuid('id').defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  subscriptionId: uuid('subscription_id').notNull(),
  actorUserId: text('actor_user_id'),
  actorPlatformAdminId: uuid('actor_platform_admin_id').references(() => platformAdmins.id),
  fromPlanId: text('from_plan_id').references(() => saasPlans.id),
  toPlanId: text('to_plan_id').references(() => saasPlans.id),
  fromStatus: text('from_status'),
  toStatus: text('to_status').notNull(),
  occurredAt: timestamp('occurred_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
}, (t) => [
  foreignKey({ columns: [t.tenantId, t.subscriptionId], foreignColumns: [clinicSubscriptions.tenantId, clinicSubscriptions.id], name: 'saas_subscription_events_tenant_subscription_fk' }),
  index('saas_subscription_events_subscription_time_idx').on(t.subscriptionId, t.occurredAt),
  check('saas_subscription_events_from_status_valid', sql`${t.fromStatus} is null or ${t.fromStatus} in ('active', 'paused', 'inactive')`),
  check('saas_subscription_events_to_status_valid', sql`${t.toStatus} in ('active', 'paused', 'inactive')`),
  check('saas_subscription_events_single_actor', sql`num_nonnulls(${t.actorUserId}, ${t.actorPlatformAdminId}) = 1`),
]);

// Administrador da plataforma: identidade própria do painel administrativo (ADR 0008),
// sem relação com as contas Better Auth das clínicas nem com tenants.
export const platformAdmins = pgTable('platform_admins', {
  id: uuid('id').defaultRandom().primaryKey(),
  name: text('name').notNull(),
  email: text('email').notNull(),
  passwordHash: text('password_hash').notNull(),
  active: boolean('active').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
}, (t) => [
  unique('platform_admins_email_unique').on(t.email),
  check('platform_admins_email_normalized', sql`${t.email} = lower(trim(${t.email})) and length(${t.email}) > 0`),
  check('platform_admins_name_not_empty', sql`length(trim(${t.name})) > 0`),
]);

export const platformAdminSessions = pgTable('platform_admin_sessions', {
  id: uuid('id').defaultRandom().primaryKey(),
  adminId: uuid('admin_id').notNull().references(() => platformAdmins.id, { onDelete: 'cascade' }),
  tokenHash: text('token_hash').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'date' }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
}, (t) => [
  unique('platform_admin_sessions_token_hash_unique').on(t.tokenHash),
  index('platform_admin_sessions_admin_idx').on(t.adminId),
]);

// Ações do painel que não são transições de assinatura (bloqueio de clínica, catálogo):
// as transições comerciais continuam em saas_subscription_events.
export const platformAdminAuditLog = pgTable('platform_admin_audit_log', {
  id: uuid('id').defaultRandom().primaryKey(),
  adminId: uuid('admin_id').notNull().references(() => platformAdmins.id),
  action: text('action').notNull(),
  tenantId: uuid('tenant_id').references(() => tenants.id),
  planId: text('plan_id').references(() => saasPlans.id),
  detail: jsonb('detail').$type<Record<string, unknown>>().notNull(),
  occurredAt: timestamp('occurred_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
}, (t) => [
  index('platform_admin_audit_log_time_idx').on(t.occurredAt),
  check('platform_admin_audit_log_action_valid', sql`${t.action} in ('clinic.block', 'clinic.unblock', 'plan.catalog_update', 'clinic.create', 'clinic.password_reset', 'plan.features_update', 'clinic.entitlement_set', 'clinic.entitlement_remove')`),
]);

// Solicitação de plano feita pela clínica. Registrar a solicitação nunca altera o acesso:
// só a decisão de um administrador da plataforma muda a assinatura.
export const saasPlanRequests = pgTable('saas_plan_requests', {
  id: uuid('id').defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  requestedByUserId: text('requested_by_user_id').notNull(),
  requestedPlanId: text('requested_plan_id').notNull().references(() => saasPlans.id),
  status: text('status').notNull().default('pending'),
  resolvedByAdminId: uuid('resolved_by_admin_id').references(() => platformAdmins.id),
  resolutionNote: text('resolution_note'),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  resolvedAt: timestamp('resolved_at', { withTimezone: true, mode: 'date' }),
}, (t) => [
  index('saas_plan_requests_tenant_created_idx').on(t.tenantId, t.createdAt),
  uniqueIndex('saas_plan_requests_pending_tenant_unique').on(t.tenantId).where(sql`${t.status} = 'pending'`),
  check('saas_plan_requests_status_valid', sql`${t.status} in ('pending', 'approved', 'rejected', 'withdrawn')`),
  check('saas_plan_requests_resolution_valid', sql`(${t.status} = 'pending' and ${t.resolvedAt} is null and ${t.resolvedByAdminId} is null) or (${t.status} = 'withdrawn' and ${t.resolvedAt} is not null and ${t.resolvedByAdminId} is null) or (${t.status} in ('approved', 'rejected') and ${t.resolvedAt} is not null and ${t.resolvedByAdminId} is not null)`),
]);

export const patients = pgTable('patients', {
  id: uuid('id').defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull().references(() => tenants.id), fullName: text('full_name').notNull(),
  emailCiphertext: text('email_ciphertext'), emailNonce: text('email_nonce'), emailSearchHash: text('email_search_hash'), emailSearchKeyVersion: integer('email_search_key_version'), emailKeyVersion: integer('email_key_version'),
  phoneCiphertext: text('phone_ciphertext'), phoneNonce: text('phone_nonce'), phoneSearchHash: text('phone_search_hash'), phoneSearchKeyVersion: integer('phone_search_key_version'), phoneKeyVersion: integer('phone_key_version'),
  cpfCiphertext: text('cpf_ciphertext'), cpfNonce: text('cpf_nonce'), cpfSearchHash: text('cpf_search_hash'), cpfSearchKeyVersion: integer('cpf_search_key_version'), cpfKeyVersion: integer('cpf_key_version'),
  birthDate: date('birth_date', { mode: 'string' }),
  // Identificação usada nos contratos. Opcionais e cifrados como o CPF, sem índice de busca.
  rgCiphertext: text('rg_ciphertext'), rgNonce: text('rg_nonce'), rgKeyVersion: integer('rg_key_version'),
  addressCiphertext: text('address_ciphertext'), addressNonce: text('address_nonce'), addressKeyVersion: integer('address_key_version'),
  maritalStatusCiphertext: text('marital_status_ciphertext'), maritalStatusNonce: text('marital_status_nonce'), maritalStatusKeyVersion: integer('marital_status_key_version'),
  professionCiphertext: text('profession_ciphertext'), professionNonce: text('profession_nonce'), professionKeyVersion: integer('profession_key_version'),
  notesCiphertext: text('notes_ciphertext'), notesNonce: text('notes_nonce'), notesKeyVersion: integer('notes_key_version'), deletedAt: timestamp('deleted_at', { withTimezone: true, mode: 'date' }),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(), updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
}, (t) => [unique('patients_tenant_id_unique').on(t.tenantId, t.id), index('patients_tenant_full_name_trgm').using('gin', t.fullName), index('patients_tenant_id_idx').on(t.tenantId), uniqueIndex('patients_active_email_unique').on(t.tenantId, t.emailSearchHash).where(sql`${t.deletedAt} is null`), uniqueIndex('patients_active_phone_unique').on(t.tenantId, t.phoneSearchHash).where(sql`${t.deletedAt} is null`), uniqueIndex('patients_active_cpf_unique').on(t.tenantId, t.cpfSearchHash).where(sql`${t.deletedAt} is null`), check('patients_full_name_not_empty', sql`length(trim(${t.fullName})) >= 2`)]);

export const patientPendingOperations = pgTable('patient_pending_operations', {
  id: uuid('id').defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull().references(() => tenants.id), patientId: uuid('patient_id').notNull(), kind: text('kind').notNull(), resolvedAt: timestamp('resolved_at', { withTimezone: true, mode: 'date' }), createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
}, (t) => [foreignKey({ columns: [t.tenantId, t.patientId], foreignColumns: [patients.tenantId, patients.id], name: 'patient_pending_operations_tenant_patient_fk' }), index('patient_pending_operations_patient_idx').on(t.tenantId, t.patientId), check('patient_pending_operations_kind_not_empty', sql`length(trim(${t.kind})) > 0`)]);

const catalogTimestamps = { createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(), updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow() };

export const procedures = pgTable('procedures', {
  id: uuid('id').defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull(), name: text('name').notNull(), description: text('description'), baseSessions: integer('base_sessions'), durationMinutes: integer('duration_minutes').notNull().default(60), standalone: boolean('standalone').notNull().default(true), priceCents: integer('price_cents').notNull().default(0), sessionSchema: jsonb('session_schema').notNull(), active: boolean('active').notNull().default(true), requireNewAnamnesis: boolean('require_new_anamnesis').notNull().default(false), currentVersion: integer('current_version').notNull().default(1), returnIntervalDays: integer('return_interval_days'), ...catalogTimestamps,
}, (t) => [foreignKey({ columns: [t.tenantId], foreignColumns: [tenants.id], name: 'procedures_tenant_fk' }), unique('procedures_tenant_id_unique').on(t.tenantId, t.id), index('procedures_tenant_active_idx').on(t.tenantId, t.active), check('procedures_name_not_empty', sql`length(trim(${t.name})) >= 2`), check('procedures_duration_positive', sql`${t.durationMinutes} between 1 and 1440`), check('procedures_price_nonnegative', sql`${t.priceCents} >= 0`), check('procedures_base_sessions_positive', sql`${t.baseSessions} is null or ${t.baseSessions} >= 1`), check('procedures_return_interval_valid', sql`${t.returnIntervalDays} is null or ${t.returnIntervalDays} between 1 and 1095`)]);

export const procedureVersions = pgTable('procedure_versions', {
  id: uuid('id').defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull(), procedureId: uuid('procedure_id').notNull(), version: integer('version').notNull(), sessionSchema: jsonb('session_schema').notNull(), createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
}, (t) => [foreignKey({ columns: [t.tenantId, t.procedureId], foreignColumns: [procedures.tenantId, procedures.id], name: 'procedure_versions_tenant_procedure_fk' }), unique('procedure_versions_tenant_procedure_version_unique').on(t.tenantId, t.procedureId, t.version), index('procedure_versions_lookup_idx').on(t.tenantId, t.procedureId)]);

export const anamneses = pgTable('anamneses', {
  id: uuid('id').defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull(), title: text('title').notNull(), description: text('description'), active: boolean('active').notNull().default(true), requiredByDefault: boolean('required_by_default').notNull().default(true), validityMonths: integer('validity_months').notNull().default(12), currentVersion: integer('current_version').notNull().default(1), ...catalogTimestamps,
}, (t) => [foreignKey({ columns: [t.tenantId], foreignColumns: [tenants.id], name: 'anamneses_tenant_fk' }), unique('anamneses_tenant_id_unique').on(t.tenantId, t.id), check('anamneses_title_not_empty', sql`length(trim(${t.title})) >= 2`), check('anamneses_validity_positive', sql`${t.validityMonths} >= 1`)]);

export const anamnesisVersions = pgTable('anamnesis_versions', {
  id: uuid('id').defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull(), anamnesisId: uuid('anamnesis_id').notNull(), version: integer('version').notNull(), schema: jsonb('schema').notNull(), origin: text('origin').notNull().default('created'), restoredFromVersion: integer('restored_from_version'), createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
}, (t) => [foreignKey({ columns: [t.tenantId, t.anamnesisId], foreignColumns: [anamneses.tenantId, anamneses.id], name: 'anamnesis_versions_tenant_anamnesis_fk' }), unique('anamnesis_versions_tenant_parent_version_unique').on(t.tenantId, t.anamnesisId, t.version), check('anamnesis_versions_origin_valid', sql`${t.origin} in ('created', 'edited', 'restored')`), check('anamnesis_versions_restore_valid', sql`${t.origin} <> 'restored' or ${t.restoredFromVersion} is not null`)]);

export const anamnesisProcedures = pgTable('anamnesis_procedures', {
  tenantId: uuid('tenant_id').notNull(), anamnesisId: uuid('anamnesis_id').notNull(), procedureId: uuid('procedure_id').notNull(), required: boolean('required').notNull().default(true),
}, (t) => [primaryKey({ columns: [t.tenantId, t.anamnesisId, t.procedureId] }), foreignKey({ columns: [t.tenantId, t.anamnesisId], foreignColumns: [anamneses.tenantId, anamneses.id], name: 'anamnesis_procedures_tenant_anamnesis_fk' }), foreignKey({ columns: [t.tenantId, t.procedureId], foreignColumns: [procedures.tenantId, procedures.id], name: 'anamnesis_procedures_tenant_procedure_fk' })]);

export const combos = pgTable('combos', {
  id: uuid('id').defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull(), name: text('name').notNull(), description: text('description'), priceCents: integer('price_cents').notNull(), promotionalPriceCents: integer('promotional_price_cents'), validFrom: timestamp('valid_from', { withTimezone: true, mode: 'date' }), validUntil: timestamp('valid_until', { withTimezone: true, mode: 'date' }), active: boolean('active').notNull().default(true), requireNewAnamnesis: boolean('require_new_anamnesis').notNull().default(false), ...catalogTimestamps,
}, (t) => [foreignKey({ columns: [t.tenantId], foreignColumns: [tenants.id], name: 'combos_tenant_fk' }), unique('combos_tenant_id_unique').on(t.tenantId, t.id), check('combos_name_not_empty', sql`length(trim(${t.name})) >= 2`), check('combos_prices_valid', sql`${t.priceCents} >= 0 and (${t.promotionalPriceCents} is null or (${t.promotionalPriceCents} >= 0 and ${t.promotionalPriceCents} <= ${t.priceCents}))`), check('combos_validity_order', sql`${t.validUntil} is null or ${t.validFrom} is null or ${t.validUntil} >= ${t.validFrom}`)]);

export const comboItems = pgTable('combo_items', {
  id: uuid('id').defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull(), comboId: uuid('combo_id').notNull(), procedureId: uuid('procedure_id').notNull(), sessions: integer('sessions').notNull(), priceOverrideCents: integer('price_override_cents'),
}, (t) => [foreignKey({ columns: [t.tenantId, t.comboId], foreignColumns: [combos.tenantId, combos.id], name: 'combo_items_tenant_combo_fk' }), foreignKey({ columns: [t.tenantId, t.procedureId], foreignColumns: [procedures.tenantId, procedures.id], name: 'combo_items_tenant_procedure_fk' }), unique('combo_items_tenant_combo_procedure_unique').on(t.tenantId, t.comboId, t.procedureId), check('combo_items_sessions_positive', sql`${t.sessions} >= 1`), check('combo_items_price_nonnegative', sql`${t.priceOverrideCents} is null or ${t.priceOverrideCents} >= 0`)]);

export const contracts = pgTable('contracts', {
  id: uuid('id').defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull(), title: text('title').notNull(), kind: text('kind').notNull(), procedureId: uuid('procedure_id'), comboId: uuid('combo_id'), active: boolean('active').notNull().default(true), currentVersion: integer('current_version').notNull().default(0), draftDocxObjectKey: text('draft_docx_object_key'), draftDocxHash: text('draft_docx_hash'), draftDocxSize: integer('draft_docx_size'), draftDocxContentType: text('draft_docx_content_type'), draftContextConfiguration: jsonb('draft_context_configuration'), draftAllowedPlaceholders: jsonb('draft_allowed_placeholders'), draftRequiredPlaceholders: jsonb('draft_required_placeholders'), ...catalogTimestamps,
}, (t) => [foreignKey({ columns: [t.tenantId], foreignColumns: [tenants.id], name: 'contracts_tenant_fk' }), foreignKey({ columns: [t.tenantId, t.procedureId], foreignColumns: [procedures.tenantId, procedures.id], name: 'contracts_tenant_procedure_fk' }), foreignKey({ columns: [t.tenantId, t.comboId], foreignColumns: [combos.tenantId, combos.id], name: 'contracts_tenant_combo_fk' }), unique('contracts_tenant_id_unique').on(t.tenantId, t.id), check('contracts_kind_valid', sql`${t.kind} in ('standard', 'procedure', 'combo')`), check('contracts_target_valid', sql`(${t.kind} = 'standard' and ${t.procedureId} is null and ${t.comboId} is null) or (${t.kind} = 'procedure' and ${t.procedureId} is not null and ${t.comboId} is null) or (${t.kind} = 'combo' and ${t.comboId} is not null and ${t.procedureId} is null)`)]);

export const contractVersions = pgTable('contract_versions', {
  id: uuid('id').defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull(), contractId: uuid('contract_id').notNull(), version: integer('version').notNull(), content: text('content'), sourceObjectKey: text('source_object_key'), sourceDocxObjectKey: text('source_docx_object_key'), sourceDocxHash: text('source_docx_hash'), sourceDocxSize: integer('source_docx_size'), sourceDocxContentType: text('source_docx_content_type'), contextConfiguration: jsonb('context_configuration'), allowedPlaceholders: jsonb('allowed_placeholders'), requiredPlaceholders: jsonb('required_placeholders'), renderedPdfObjectKey: text('rendered_pdf_object_key'), renderedPdfHash: text('rendered_pdf_hash'), renderedPdfSize: integer('rendered_pdf_size'), renderedPdfContentType: text('rendered_pdf_content_type'), origin: text('origin').notNull().default('created'), restoredFromVersion: integer('restored_from_version'), createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
}, (t) => [foreignKey({ columns: [t.tenantId, t.contractId], foreignColumns: [contracts.tenantId, contracts.id], name: 'contract_versions_tenant_contract_fk' }), unique('contract_versions_tenant_parent_version_unique').on(t.tenantId, t.contractId, t.version), check('contract_versions_origin_valid', sql`${t.origin} in ('created', 'edited', 'restored')`), check('contract_versions_content_or_object', sql`${t.content} is not null or ${t.sourceObjectKey} is not null or ${t.sourceDocxObjectKey} is not null`), check('contract_versions_docx_metadata_valid', sql`(${t.sourceDocxObjectKey} is null and ${t.sourceDocxHash} is null and ${t.sourceDocxSize} is null and ${t.sourceDocxContentType} is null) or (${t.sourceDocxObjectKey} is not null and ${t.sourceDocxHash} ~ '^[0-9a-fA-F]{64}$' and ${t.sourceDocxSize} > 0 and ${t.sourceDocxContentType} = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')`), check('contract_versions_rendered_pdf_metadata_valid', sql`(${t.renderedPdfObjectKey} is null and ${t.renderedPdfHash} is null and ${t.renderedPdfSize} is null and ${t.renderedPdfContentType} is null) or (${t.renderedPdfObjectKey} is not null and ${t.renderedPdfHash} ~ '^[0-9a-fA-F]{64}$' and ${t.renderedPdfSize} > 0 and ${t.renderedPdfContentType} = 'application/pdf')`)]);

export const plans = pgTable('plans', {
  id: uuid('id').defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull(), name: text('name').notNull(), description: text('description'), active: boolean('active').notNull().default(true), currentVersion: integer('current_version').notNull().default(1), ...catalogTimestamps,
}, (t) => [foreignKey({ columns: [t.tenantId], foreignColumns: [tenants.id], name: 'plans_tenant_fk' }), unique('plans_tenant_id_unique').on(t.tenantId, t.id), check('plans_name_not_empty', sql`length(trim(${t.name})) >= 2`)]);

export const planVersions = pgTable('plan_versions', {
  id: uuid('id').defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull(), planId: uuid('plan_id').notNull(), version: integer('version').notNull(), priceCents: integer('price_cents').notNull(), durationDays: integer('duration_days'), validityDays: integer('validity_days'), requireNewAnamnesis: boolean('require_new_anamnesis').notNull().default(false), createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
}, (t) => [foreignKey({ columns: [t.tenantId, t.planId], foreignColumns: [plans.tenantId, plans.id], name: 'plan_versions_tenant_plan_fk' }), unique('plan_versions_tenant_id_unique').on(t.tenantId, t.id), unique('plan_versions_tenant_plan_id_unique').on(t.tenantId, t.planId, t.id), unique('plan_versions_tenant_parent_version_unique').on(t.tenantId, t.planId, t.version), check('plan_versions_price_nonnegative', sql`${t.priceCents} >= 0`), check('plan_versions_duration_positive', sql`${t.durationDays} is null or ${t.durationDays} >= 1`), check('plan_versions_validity_positive', sql`${t.validityDays} is null or ${t.validityDays} >= 1`)]);

export const planVersionItems = pgTable('plan_version_items', {
  id: uuid('id').defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull(), planVersionId: uuid('plan_version_id').notNull(), offerType: text('offer_type').notNull().default('procedure'), procedureId: uuid('procedure_id'), comboId: uuid('combo_id'), sessions: integer('sessions'), procedureName: text('procedure_name'), comboName: text('combo_name'), comboSnapshot: jsonb('combo_snapshot'), durationMinutes: integer('duration_minutes'), priceCents: integer('price_cents').notNull(), sessionSchema: jsonb('session_schema'),
}, (t) => [foreignKey({ columns: [t.tenantId, t.planVersionId], foreignColumns: [planVersions.tenantId, planVersions.id], name: 'plan_version_items_tenant_version_fk' }), foreignKey({ columns: [t.tenantId, t.procedureId], foreignColumns: [procedures.tenantId, procedures.id], name: 'plan_version_items_tenant_procedure_fk' }), foreignKey({ columns: [t.tenantId, t.comboId], foreignColumns: [combos.tenantId, combos.id], name: 'plan_version_items_tenant_combo_fk' }), check('plan_version_items_offer_type_valid', sql`${t.offerType} in ('procedure', 'combo')`), check('plan_version_items_offer_target_valid', sql`(${t.offerType} = 'procedure' and ${t.procedureId} is not null and ${t.comboId} is null and ${t.sessions} >= 1 and ${t.procedureName} is not null and ${t.durationMinutes} >= 1 and ${t.sessionSchema} is not null) or (${t.offerType} = 'combo' and ${t.comboId} is not null and ${t.procedureId} is null and ${t.sessions} is null and ${t.comboName} is not null and ${t.comboSnapshot} is not null)`), check('plan_version_items_price_nonnegative', sql`${t.priceCents} >= 0`)]);

export const planVersionContracts = pgTable('plan_version_contracts', {
  tenantId: uuid('tenant_id').notNull(), planVersionId: uuid('plan_version_id').notNull(), contractId: uuid('contract_id').notNull(), contractVersion: integer('contract_version'), title: text('title').notNull(), sourceObjectKey: text('source_object_key'),
}, (t) => [primaryKey({ columns: [t.tenantId, t.planVersionId, t.contractId] }), foreignKey({ columns: [t.tenantId, t.planVersionId], foreignColumns: [planVersions.tenantId, planVersions.id], name: 'plan_version_contracts_tenant_version_fk' }), foreignKey({ columns: [t.tenantId, t.contractId], foreignColumns: [contracts.tenantId, contracts.id], name: 'plan_version_contracts_tenant_contract_fk' })]);

export const events = pgTable('events', {
  id: uuid('id').defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull(), name: text('name').notNull(), description: text('description'), eventDate: date('event_date', { mode: 'string' }).notNull(), active: boolean('active').notNull().default(true), ...catalogTimestamps,
}, (t) => [foreignKey({ columns: [t.tenantId], foreignColumns: [tenants.id], name: 'events_tenant_fk' }), unique('events_tenant_id_unique').on(t.tenantId, t.id), index('events_tenant_date_idx').on(t.tenantId, t.eventDate), check('events_name_not_empty', sql`length(trim(${t.name})) >= 2`)]);

export const eventItems = pgTable('event_items', {
  id: uuid('id').defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull(), eventId: uuid('event_id').notNull(), kind: text('kind').notNull(), procedureId: uuid('procedure_id'), comboId: uuid('combo_id'), sessions: integer('sessions'),
}, (t) => [foreignKey({ columns: [t.tenantId, t.eventId], foreignColumns: [events.tenantId, events.id], name: 'event_items_tenant_event_fk' }), foreignKey({ columns: [t.tenantId, t.procedureId], foreignColumns: [procedures.tenantId, procedures.id], name: 'event_items_tenant_procedure_fk' }), foreignKey({ columns: [t.tenantId, t.comboId], foreignColumns: [combos.tenantId, combos.id], name: 'event_items_tenant_combo_fk' }), uniqueIndex('event_items_procedure_unique').on(t.tenantId, t.eventId, t.procedureId).where(sql`${t.procedureId} is not null`), uniqueIndex('event_items_combo_unique').on(t.tenantId, t.eventId, t.comboId).where(sql`${t.comboId} is not null`), check('event_items_kind_valid', sql`${t.kind} in ('procedure', 'combo')`), check('event_items_target_valid', sql`(${t.kind} = 'procedure' and ${t.procedureId} is not null and ${t.comboId} is null and ${t.sessions} >= 1) or (${t.kind} = 'combo' and ${t.comboId} is not null and ${t.procedureId} is null and ${t.sessions} is null)`)]);

export const comboAnamneses = pgTable('combo_anamneses', {
  tenantId: uuid('tenant_id').notNull(), comboId: uuid('combo_id').notNull(), anamnesisId: uuid('anamnesis_id').notNull(), required: boolean('required').notNull().default(true),
}, (t) => [primaryKey({ columns: [t.tenantId, t.comboId, t.anamnesisId] }), foreignKey({ columns: [t.tenantId, t.comboId], foreignColumns: [combos.tenantId, combos.id], name: 'combo_anamneses_tenant_combo_fk' }), foreignKey({ columns: [t.tenantId, t.anamnesisId], foreignColumns: [anamneses.tenantId, anamneses.id], name: 'combo_anamneses_tenant_anamnesis_fk' })]);

export const planVersionAnamneses = pgTable('plan_version_anamneses', {
  tenantId: uuid('tenant_id').notNull(), planVersionId: uuid('plan_version_id').notNull(), anamnesisId: uuid('anamnesis_id').notNull(), required: boolean('required').notNull().default(true),
}, (t) => [primaryKey({ columns: [t.tenantId, t.planVersionId, t.anamnesisId] }), foreignKey({ columns: [t.tenantId, t.planVersionId], foreignColumns: [planVersions.tenantId, planVersions.id], name: 'plan_version_anamneses_tenant_version_fk' }), foreignKey({ columns: [t.tenantId, t.anamnesisId], foreignColumns: [anamneses.tenantId, anamneses.id], name: 'plan_version_anamneses_tenant_anamnesis_fk' })]);

export const eventAnamneses = pgTable('event_anamneses', {
  tenantId: uuid('tenant_id').notNull(), eventId: uuid('event_id').notNull(), anamnesisId: uuid('anamnesis_id').notNull(), required: boolean('required').notNull().default(true),
}, (t) => [primaryKey({ columns: [t.tenantId, t.eventId, t.anamnesisId] }), foreignKey({ columns: [t.tenantId, t.eventId], foreignColumns: [events.tenantId, events.id], name: 'event_anamneses_tenant_event_fk' }), foreignKey({ columns: [t.tenantId, t.anamnesisId], foreignColumns: [anamneses.tenantId, anamneses.id], name: 'event_anamneses_tenant_anamnesis_fk' })]);

export const eventContracts = pgTable('event_contracts', {
  tenantId: uuid('tenant_id').notNull(), eventId: uuid('event_id').notNull(), contractId: uuid('contract_id').notNull(), title: text('title').notNull(),
}, (t) => [primaryKey({ columns: [t.tenantId, t.eventId, t.contractId] }), foreignKey({ columns: [t.tenantId, t.eventId], foreignColumns: [events.tenantId, events.id], name: 'event_contracts_tenant_event_fk' }), foreignKey({ columns: [t.tenantId, t.contractId], foreignColumns: [contracts.tenantId, contracts.id], name: 'event_contracts_tenant_contract_fk' })]);

export const contractVersionPdfUploadIntents = pgTable('contract_version_pdf_upload_intents', {
  id: uuid('id').defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull(), contractId: uuid('contract_id').notNull(), contractVersion: integer('contract_version').notNull(), objectKey: text('object_key').notNull(), contentHash: text('content_hash').notNull(), contentSize: integer('content_size').notNull(), contentType: text('content_type').notNull(), expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'date' }).notNull(), consumedAt: timestamp('consumed_at', { withTimezone: true, mode: 'date' }), createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
}, (t) => [foreignKey({ columns: [t.tenantId, t.contractId, t.contractVersion], foreignColumns: [contractVersions.tenantId, contractVersions.contractId, contractVersions.version], name: 'contract_version_pdf_upload_intents_version_fk' }), unique('contract_version_pdf_upload_intents_tenant_id_unique').on(t.tenantId, t.id), unique('contract_version_pdf_upload_intents_tenant_object_key_unique').on(t.tenantId, t.objectKey), check('contract_version_pdf_upload_intents_object_key_opaque', sql`is_object_key(${t.objectKey})`), check('contract_version_pdf_upload_intents_hash_valid', sql`${t.contentHash} ~ '^[0-9a-fA-F]{64}$'`), check('contract_version_pdf_upload_intents_size_positive', sql`${t.contentSize} > 0`), check('contract_version_pdf_upload_intents_type_valid', sql`${t.contentType} = 'application/pdf'`)]);

export const tenantDefaults = { id: '00000000-0000-0000-0000-000000000001', name: 'Clínicare' } as const;
export type Tenant = typeof tenants.$inferSelect; export type NewTenant = typeof tenants.$inferInsert;
export type RelationalPatient = typeof patients.$inferSelect; export type NewRelationalPatient = typeof patients.$inferInsert;
export type RelationalProcedure = typeof procedures.$inferSelect; export type NewRelationalProcedure = typeof procedures.$inferInsert;
export type RelationalProcedureVersion = typeof procedureVersions.$inferSelect;
export type RelationalAnamnesis = typeof anamneses.$inferSelect; export type RelationalAnamnesisVersion = typeof anamnesisVersions.$inferSelect;
export type RelationalCombo = typeof combos.$inferSelect; export type RelationalComboItem = typeof comboItems.$inferSelect;
export type RelationalComboAnamnesis = typeof comboAnamneses.$inferSelect; export type RelationalPlanVersionAnamnesis = typeof planVersionAnamneses.$inferSelect; export type RelationalEventAnamnesis = typeof eventAnamneses.$inferSelect;
export type RelationalEvent = typeof events.$inferSelect; export type RelationalEventItem = typeof eventItems.$inferSelect; export type RelationalEventContract = typeof eventContracts.$inferSelect;
export type RelationalContract = typeof contracts.$inferSelect; export type RelationalContractVersion = typeof contractVersions.$inferSelect; export type RelationalAppliedDocument = typeof appliedDocuments.$inferSelect; export type RelationalAppliedDocumentRevision = typeof appliedDocumentRevisions.$inferSelect;
export const followups = pgTable('followups', {
  id: uuid('id').defaultRandom().primaryKey(),
  tenantId: uuid('tenant_id').notNull(),
  patientId: uuid('patient_id').notNull(),
  offerType: text('offer_type').notNull(),
  offerId: uuid('offer_id').notNull(),
  comboId: uuid('combo_id'),
  planId: uuid('plan_id'),
  planVersionId: uuid('plan_version_id'),
  eventId: uuid('event_id'),
  eventDate: date('event_date', { mode: 'string' }),
  status: text('status').notNull().default('active'),
  contractApplicationDate: date('contract_application_date', { mode: 'string' }),
  offerNameSnapshot: text('offer_name_snapshot').notNull(),
  priceCents: integer('price_cents').notNull(),
  validUntil: timestamp('valid_until', { withTimezone: true, mode: 'date' }),
  cancellationReason: text('cancellation_reason'),
  completedAt: timestamp('completed_at', { withTimezone: true, mode: 'date' }),
  cancelledAt: timestamp('cancelled_at', { withTimezone: true, mode: 'date' }),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
}, (t) => [
  foreignKey({ columns: [t.tenantId, t.patientId], foreignColumns: [patients.tenantId, patients.id], name: 'followups_tenant_patient_fk' }),
  foreignKey({ columns: [t.tenantId, t.comboId], foreignColumns: [combos.tenantId, combos.id], name: 'followups_tenant_combo_fk' }),
  foreignKey({ columns: [t.tenantId, t.planId], foreignColumns: [plans.tenantId, plans.id], name: 'followups_tenant_plan_fk' }),
  foreignKey({ columns: [t.tenantId, t.planId, t.planVersionId], foreignColumns: [planVersions.tenantId, planVersions.planId, planVersions.id], name: 'followups_tenant_plan_version_fk' }),
  foreignKey({ columns: [t.tenantId, t.eventId], foreignColumns: [events.tenantId, events.id], name: 'followups_tenant_event_fk' }),
  unique('followups_tenant_id_unique').on(t.tenantId, t.id),
  unique('followups_tenant_id_patient_unique').on(t.tenantId, t.id, t.patientId),
  uniqueIndex('followups_live_offer_unique').on(t.tenantId, t.patientId, t.offerType, t.offerId).where(sql`${t.status} not in ('completed', 'cancelled')`),
  index('followups_patient_created_idx').on(t.tenantId, t.patientId, t.createdAt),
  check('followups_offer_type_valid', sql`${t.offerType} in ('procedure', 'combo', 'plan', 'event', 'quote')`),
  check('followups_offer_target_valid', sql`(${t.offerType} in ('procedure', 'quote') and ${t.comboId} is null and ${t.planId} is null and ${t.planVersionId} is null and ${t.eventId} is null) or (${t.offerType} = 'combo' and ${t.comboId} = ${t.offerId} and ${t.planId} is null and ${t.planVersionId} is null and ${t.eventId} is null) or (${t.offerType} = 'plan' and ${t.planId} = ${t.offerId} and ${t.comboId} is null and ${t.planVersionId} is not null and ${t.eventId} is null) or (${t.offerType} = 'event' and ${t.eventId} = ${t.offerId} and ${t.eventDate} is not null and ${t.comboId} is null and ${t.planId} is null and ${t.planVersionId} is null)`),
  check('followups_status_valid', sql`${t.status} in ('idle', 'active', 'completed', 'cancelled')`),
  check('followups_price_nonnegative', sql`${t.priceCents} >= 0`),
  check('followups_cancelled_state_valid', sql`(${t.status} = 'cancelled' and ${t.cancelledAt} is not null and ${t.completedAt} is null and ${t.cancellationReason} is not null and length(trim(${t.cancellationReason})) > 0) or (${t.status} <> 'cancelled' and ${t.cancelledAt} is null and ${t.cancellationReason} is null)`),
  check('followups_completed_state_valid', sql`(${t.status} = 'completed' and ${t.completedAt} is not null and ${t.cancelledAt} is null and ${t.cancellationReason} is null) or (${t.status} <> 'completed' and ${t.completedAt} is null)`),
]);

export const followupItems = pgTable('followup_items', {
  id: uuid('id').defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull(), followupId: uuid('followup_id').notNull(), procedureId: uuid('procedure_id').notNull(), procedureName: text('procedure_name').notNull(), sessionsTotal: integer('sessions_total').notNull(), sessionsPerformed: integer('sessions_performed').notNull().default(0), durationMinutes: integer('duration_minutes').notNull(), priceCents: integer('price_cents').notNull(), sessionSchema: jsonb('session_schema').notNull(), comboId: uuid('combo_id'), comboName: text('combo_name'), packagePriceCents: integer('package_price_cents'), createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(), cancelledAt: timestamp('cancelled_at', { withTimezone: true, mode: 'date' }),
}, (t) => [check('followup_items_package_valid', sql`(${t.comboId} is null and ${t.comboName} is null and ${t.packagePriceCents} is null) or (${t.comboId} is not null and ${t.comboName} is not null and ${t.packagePriceCents} >= 0)`), foreignKey({ columns: [t.tenantId, t.followupId], foreignColumns: [followups.tenantId, followups.id], name: 'followup_items_tenant_followup_fk' }), foreignKey({ columns: [t.tenantId, t.procedureId], foreignColumns: [procedures.tenantId, procedures.id], name: 'followup_items_tenant_procedure_fk' }), unique('followup_items_tenant_id_unique').on(t.tenantId, t.id), unique('followup_items_tenant_followup_id_unique').on(t.tenantId, t.followupId, t.id), check('followup_items_sessions_positive', sql`${t.sessionsTotal} >= 1`), check('followup_items_performed_valid', sql`${t.sessionsPerformed} between 0 and ${t.sessionsTotal}`), check('followup_items_duration_positive', sql`${t.durationMinutes} >= 1`), check('followup_items_price_nonnegative', sql`${t.priceCents} >= 0`)]);

// Immutable source snapshots are separate from mutable operational counters.
export const followupSnapshots = pgTable('followup_snapshots', {
  id: uuid('id').defaultRandom(), tenantId: uuid('tenant_id').notNull(), followupId: uuid('followup_id').notNull(), kind: text('kind').notNull(), sourceVersion: integer('source_version'), payload: jsonb('payload').notNull(), createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
}, (t) => [foreignKey({ columns: [t.tenantId, t.followupId], foreignColumns: [followups.tenantId, followups.id], name: 'followup_snapshots_tenant_followup_fk' }), primaryKey({ columns: [t.tenantId, t.followupId, t.kind] }), check('followup_snapshots_kind_valid', sql`${t.kind} in ('combo', 'plan', 'event', 'quote')`)]);

export const followupContracts = pgTable('followup_contracts', {
  id: uuid('id').defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull(), followupId: uuid('followup_id').notNull(), contractId: uuid('contract_id').notNull(), contractVersion: integer('contract_version').notNull(), titleSnapshot: text('title_snapshot').notNull(), contentCiphertext: text('content_ciphertext'), contentNonce: text('content_nonce'), contentKeyVersion: integer('content_key_version'), materializationContextCiphertext: text('materialization_context_ciphertext'), materializationContextNonce: text('materialization_context_nonce'), materializationContextKeyVersion: integer('materialization_context_key_version'), materializationContextDigest: text('materialization_context_digest'), materializedDocxObjectKey: text('materialized_docx_object_key'), materializedDocxHash: text('materialized_docx_hash'), materializedDocxSize: integer('materialized_docx_size'), sourceObjectKey: text('source_object_key'), renderedPdfObjectKey: text('rendered_pdf_object_key'), renderedPdfHash: text('rendered_pdf_hash'), renderedPdfSize: integer('rendered_pdf_size'), renderedPdfContentType: text('rendered_pdf_content_type'), required: boolean('required').notNull().default(true), patientSignedAt: timestamp('patient_signed_at', { withTimezone: true, mode: 'date' }), professionalSignedAt: timestamp('professional_signed_at', { withTimezone: true, mode: 'date' }), status: text('status').notNull().default('pending'), generationError: text('generation_error'), createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
}, (t) => [foreignKey({ columns: [t.tenantId, t.followupId], foreignColumns: [followups.tenantId, followups.id], name: 'followup_contracts_tenant_followup_fk' }), foreignKey({ columns: [t.tenantId, t.contractId], foreignColumns: [contracts.tenantId, contracts.id], name: 'followup_contracts_tenant_contract_fk' }), foreignKey({ columns: [t.tenantId, t.contractId, t.contractVersion], foreignColumns: [contractVersions.tenantId, contractVersions.contractId, contractVersions.version], name: 'followup_contracts_tenant_contract_version_fk' }), unique('followup_contracts_tenant_id_unique').on(t.tenantId, t.id), check('followup_contracts_version_positive', sql`${t.contractVersion} >= 1`), check('followup_contracts_status_valid', sql`${t.status} in ('generating', 'ready', 'pending', 'signed', 'failed', 'cancelled')`), check('followup_contracts_content_protected', sql`(${t.contentCiphertext} is null and ${t.contentNonce} is null and ${t.contentKeyVersion} is null) or (${t.contentCiphertext} is not null and ${t.contentNonce} is not null and ${t.contentKeyVersion} is not null)`), check('followup_contracts_context_protected', sql`(${t.materializationContextCiphertext} is null and ${t.materializationContextNonce} is null and ${t.materializationContextKeyVersion} is null) or (${t.materializationContextCiphertext} is not null and ${t.materializationContextNonce} is not null and ${t.materializationContextKeyVersion} is not null)`), check('followup_contracts_rendered_pdf_valid', sql`(${t.renderedPdfObjectKey} is null and ${t.renderedPdfHash} is null and ${t.renderedPdfSize} is null and ${t.renderedPdfContentType} is null) or (${t.renderedPdfObjectKey} is not null and ${t.renderedPdfHash} ~ '^[0-9a-fA-F]{64}$' and ${t.renderedPdfSize} > 0 and ${t.renderedPdfContentType} = 'application/pdf')`), index('followup_contracts_followup_fk_idx').on(t.tenantId, t.followupId)]) ;

export const appliedDocuments: any = pgTable('applied_documents', {
  id: uuid('id').defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull(), followupContractId: uuid('followup_contract_id').notNull(), originalObjectKey: text('original_object_key'), originalHash: text('original_hash'), originalSize: integer('original_size'), currentRevisionId: uuid('current_revision_id'), legacyUnsupported: boolean('legacy_unsupported').notNull().default(false), objectKey: text('object_key'), contentHash: text('content_hash'), contentType: text('content_type'), createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
}, (t) => [foreignKey({ columns: [t.tenantId, t.followupContractId], foreignColumns: [followupContracts.tenantId, followupContracts.id], name: 'applied_documents_tenant_contract_fk' }), foreignKey({ columns: [t.tenantId, t.id, t.currentRevisionId], foreignColumns: [appliedDocumentRevisions.tenantId, appliedDocumentRevisions.documentId, appliedDocumentRevisions.id], name: 'applied_documents_current_revision_fk' }), unique('applied_documents_tenant_id_unique').on(t.tenantId, t.id), uniqueIndex('applied_documents_tenant_contract_unique').on(t.tenantId, t.followupContractId).where(sql`${t.legacyUnsupported} = false`), check('applied_documents_original_object_key_opaque', sql`${t.originalObjectKey} is null or is_object_key(${t.originalObjectKey})`), check('applied_documents_original_hash_valid', sql`${t.originalHash} is null or ${t.originalHash} ~ '^[0-9a-fA-F]{64}$'`), check('applied_documents_original_size_positive', sql`${t.originalSize} is null or ${t.originalSize} > 0`), index('applied_documents_followup_contract_fk_idx').on(t.tenantId, t.followupContractId)]);

export const pdfUploadIntents = pgTable('pdf_upload_intents', {
  id: uuid('id').defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull(), followupContractId: uuid('followup_contract_id').notNull(), objectKey: text('object_key').notNull(), contentHash: text('content_hash').notNull(), contentSize: integer('content_size').notNull(), contentType: text('content_type').notNull(), expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'date' }).notNull(), consumedAt: timestamp('consumed_at', { withTimezone: true, mode: 'date' }), createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
}, (t) => [foreignKey({ columns: [t.tenantId, t.followupContractId], foreignColumns: [followupContracts.tenantId, followupContracts.id], name: 'pdf_upload_intents_tenant_contract_fk' }), unique('pdf_upload_intents_tenant_id_unique').on(t.tenantId, t.id), unique('pdf_upload_intents_tenant_object_key_unique').on(t.tenantId, t.objectKey), check('pdf_upload_intents_object_key_opaque', sql`is_object_key(${t.objectKey})`), check('pdf_upload_intents_hash_valid', sql`${t.contentHash} ~ '^[0-9a-fA-F]{64}$'`), check('pdf_upload_intents_size_positive', sql`${t.contentSize} > 0`), check('pdf_upload_intents_type_valid', sql`${t.contentType} = 'application/pdf'`), index('pdf_upload_intents_followup_contract_fk_idx').on(t.tenantId, t.followupContractId)]);

export const appliedDocumentRevisions: any = pgTable('applied_document_revisions', {
  id: uuid('id').defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull(), documentId: uuid('document_id').notNull(), version: integer('version').notNull(), parentRevisionId: uuid('parent_revision_id'), objectKey: text('object_key').notNull(), contentHash: text('content_hash').notNull(), contentSize: integer('content_size').notNull(), origin: text('origin').notNull().default('initial'), sourceExternalReceiptId: uuid('source_external_receipt_id'), createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
}, (t) => [foreignKey({ columns: [t.tenantId, t.documentId], foreignColumns: [appliedDocuments.tenantId, appliedDocuments.id], name: 'applied_document_revisions_tenant_document_fk' }), foreignKey({ columns: [t.tenantId, t.documentId, t.parentRevisionId], foreignColumns: [appliedDocumentRevisions.tenantId, appliedDocumentRevisions.documentId, appliedDocumentRevisions.id], name: 'applied_document_revisions_tenant_document_parent_fk' }), unique('applied_document_revisions_tenant_id_unique').on(t.tenantId, t.id), unique('applied_document_revisions_tenant_document_id_unique').on(t.tenantId, t.documentId, t.id), unique('applied_document_revisions_document_version_unique').on(t.tenantId, t.documentId, t.version), uniqueIndex('applied_document_revisions_parent_unique').on(t.tenantId, t.documentId, t.parentRevisionId).where(sql`${t.parentRevisionId} is not null`), check('applied_document_revisions_object_key_opaque', sql`is_object_key(${t.objectKey})`), check('applied_document_revisions_version_positive', sql`${t.version} >= 1`), check('applied_document_revisions_content_hash_valid', sql`${t.contentHash} ~ '^[0-9a-fA-F]{64}$'`), check('applied_document_revisions_content_size_positive', sql`${t.contentSize} > 0`), check('applied_document_revisions_origin_valid', sql`${t.origin} in ('initial', 'local_handwritten', 'govbr_external')`)]);

/** Durable outbox for object-store work that must survive a process crash. */
export const documentCleanupJobs: any = pgTable('document_cleanup_jobs', {
  id: uuid('id').defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull().references(() => tenants.id), documentId: uuid('document_id'), objectKeys: jsonb('object_keys').notNull(), status: text('status').notNull().default('pending'), attempts: integer('attempts').notNull().default(0), lastError: text('last_error'), attemptedAt: timestamp('attempted_at', { withTimezone: true, mode: 'date' }), completedAt: timestamp('completed_at', { withTimezone: true, mode: 'date' }), claimToken: text('claim_token'), claimExpiresAt: timestamp('claim_expires_at', { withTimezone: true, mode: 'date' }), reservationExpiresAt: timestamp('reservation_expires_at', { withTimezone: true, mode: 'date' }), createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(), updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
}, (t) => [index('document_cleanup_jobs_status_idx').on(t.tenantId, t.status, t.updatedAt), index('document_cleanup_jobs_document_idx').on(t.tenantId, t.documentId), index('document_cleanup_jobs_claim_idx').on(t.status, t.claimExpiresAt), index('document_cleanup_jobs_reservation_idx').on(t.status, t.reservationExpiresAt), check('document_cleanup_jobs_status_valid', sql`${t.status} in ('reserved', 'pending', 'processing', 'completed', 'failed')`), check('document_cleanup_jobs_attempts_valid', sql`${t.attempts} >= 0`), check('document_cleanup_jobs_object_keys_array', sql`jsonb_typeof(${t.objectKeys}) = 'array'`)]);

export const signatureProcesses = pgTable('signature_processes', {
  id: uuid('id').defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull(), followupContractId: uuid('followup_contract_id').notNull(), status: text('status').notNull().default('pending'), createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(), updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
}, (t) => [foreignKey({ columns: [t.tenantId, t.followupContractId], foreignColumns: [followupContracts.tenantId, followupContracts.id], name: 'signature_processes_tenant_contract_fk' }), unique('signature_processes_tenant_id_unique').on(t.tenantId, t.id), unique('signature_processes_tenant_contract_unique').on(t.tenantId, t.followupContractId), check('signature_processes_status_valid', sql`${t.status} in ('pending', 'completed', 'cancelled')`)]);
export const signatureParticipants = pgTable('signature_participants', {
  id: uuid('id').defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull(), processId: uuid('process_id').notNull(), role: text('role').notNull(), status: text('status').notNull().default('pending'), signedAt: timestamp('signed_at', { withTimezone: true, mode: 'date' }), latestRevision: integer('latest_revision').notNull().default(0), identitySnapshot: jsonb('identity_snapshot'), createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(), updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
}, (t) => [foreignKey({ columns: [t.tenantId, t.processId], foreignColumns: [signatureProcesses.tenantId, signatureProcesses.id], name: 'signature_participants_tenant_process_fk' }), unique('signature_participants_role_unique').on(t.tenantId, t.processId, t.role), check('signature_participants_role_valid', sql`${t.role} in ('patient', 'professional')`), check('signature_participants_status_valid', sql`${t.status} in ('pending', 'signed', 'revoked')`), check('signature_participants_state_valid', sql`(${t.status} = 'signed' and ${t.signedAt} is not null) or (${t.status} <> 'signed' and ${t.signedAt} is null)`)]);
export const signatureOperations: any = pgTable('signature_operations', {
  id: uuid('id').defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull(), participantId: uuid('participant_id').notNull(), documentId: uuid('document_id').notNull(), baseRevisionId: uuid('base_revision_id').notNull(), candidateObjectKey: text('candidate_object_key').notNull(), candidateHash: text('candidate_hash').notNull(), candidateSize: integer('candidate_size').notNull(), method: text('method').notNull().default('local_handwritten'), placement: jsonb('placement'), idempotencyKey: text('idempotency_key').notNull(), requestHash: text('request_hash').notNull(), signatureImageHash: text('signature_image_hash'), signatureImageObjectKey: text('signature_image_object_key'), acceptanceText: text('acceptance_text').notNull(), identitySnapshot: jsonb('identity_snapshot'), fingerprint: jsonb('fingerprint'), fingerprintCollectorVersion: text('fingerprint_collector_version'), fingerprintNormalizationVersion: text('fingerprint_normalization_version'), fingerprintDigest: text('fingerprint_digest'), observedIp: text('observed_ip'), evidenceReceivedAt: timestamp('evidence_received_at', { withTimezone: true, mode: 'date' }), status: text('status').notNull().default('prepared'), staleReason: text('stale_reason'), createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(), confirmedAt: timestamp('confirmed_at', { withTimezone: true, mode: 'date' }),
}, (t) => [foreignKey({ columns: [t.tenantId, t.participantId], foreignColumns: [signatureParticipants.tenantId, signatureParticipants.id], name: 'signature_operations_tenant_participant_fk' }), foreignKey({ columns: [t.tenantId, t.documentId], foreignColumns: [appliedDocuments.tenantId, appliedDocuments.id], name: 'signature_operations_tenant_document_fk' }), foreignKey({ columns: [t.tenantId, t.documentId, t.baseRevisionId], foreignColumns: [appliedDocumentRevisions.tenantId, appliedDocumentRevisions.documentId, appliedDocumentRevisions.id], name: 'signature_operations_tenant_base_revision_fk' }), unique('signature_operations_tenant_id_unique').on(t.tenantId, t.id), uniqueIndex('signature_operations_idempotency_unique').on(t.tenantId, t.participantId, t.idempotencyKey), index('signature_operations_document_idx').on(t.tenantId, t.documentId, t.createdAt), uniqueIndex('signature_operations_signature_image_key_unique').on(t.tenantId, t.signatureImageObjectKey), check('signature_operations_method_valid', sql`${t.method} in ('local_handwritten', 'govbr_external')`), check('signature_operations_status_valid', sql`${t.status} in ('prepared', 'confirmed', 'stale', 'rejected')`), check('signature_operations_hash_valid', sql`${t.candidateHash} is null or ${t.candidateHash} ~ '^[0-9a-fA-F]{64}$'`), check('signature_operations_request_hash_valid', sql`${t.requestHash} ~ '^[0-9a-fA-F]{64}$'`), check('signature_operations_signature_hash_valid', sql`${t.signatureImageHash} ~ '^[0-9a-fA-F]{64}$'`), check('signature_operations_size_positive', sql`${t.candidateSize} is null or ${t.candidateSize} > 0`), check('signature_operations_idempotency_not_empty', sql`length(trim(${t.idempotencyKey})) > 0`), check('signature_operations_candidate_key_opaque', sql`is_object_key(${t.candidateObjectKey})`)]);
export const signatureRevisions: any = pgTable('signature_revisions', {
  id: uuid('id').defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull(), participantId: uuid('participant_id').notNull(), revision: integer('revision').notNull(), evidenceCiphertext: text('evidence_ciphertext'), evidenceNonce: text('evidence_nonce'), evidenceKeyVersion: integer('evidence_key_version'), operationId: uuid('operation_id'), documentRevisionId: uuid('document_revision_id'), method: text('method'), placement: jsonb('placement'), signatureImageHash: text('signature_image_hash'), externalReceiptId: uuid('external_receipt_id'), createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
}, (t) => [foreignKey({ columns: [t.tenantId, t.participantId], foreignColumns: [signatureParticipants.tenantId, signatureParticipants.id], name: 'signature_revisions_tenant_participant_fk' }), foreignKey({ columns: [t.tenantId, t.operationId], foreignColumns: [signatureOperations.tenantId, signatureOperations.id], name: 'signature_revisions_tenant_operation_fk' }), foreignKey({ columns: [t.tenantId, t.documentRevisionId], foreignColumns: [appliedDocumentRevisions.tenantId, appliedDocumentRevisions.id], name: 'signature_revisions_tenant_document_revision_fk' }), unique('signature_revisions_number_unique').on(t.tenantId, t.participantId, t.revision), check('signature_revisions_positive', sql`${t.revision} >= 1`), index('signature_revisions_document_revision_fk_idx').on(t.tenantId, t.documentRevisionId).where(sql`${t.documentRevisionId} is not null`), index('signature_revisions_operation_fk_idx').on(t.tenantId, t.operationId).where(sql`${t.operationId} is not null`), index('signature_revisions_external_receipt_fk_idx').on(t.tenantId, t.externalReceiptId).where(sql`${t.externalReceiptId} is not null`)]);
export const signatureExternalAttempts: any = pgTable('signature_external_attempts', {
  id: uuid('id').defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull(), participantId: uuid('participant_id').notNull(), documentId: uuid('document_id').notNull(), baseRevisionId: uuid('base_revision_id').notNull(), provider: text('provider').notNull().default('govbr'), lifecycleStatus: text('lifecycle_status').notNull().default('reserved'), validationStatus: text('validation_status'), idempotencyKey: text('idempotency_key').notNull(), exportObjectKey: text('export_object_key').notNull(), exportHash: text('export_hash').notNull(), exportSize: integer('export_size').notNull(), exportExpiresAt: timestamp('export_expires_at', { withTimezone: true, mode: 'date' }).notNull(), exportedAt: timestamp('exported_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(), importObjectKey: text('import_object_key'), importHash: text('import_hash'), importSize: integer('import_size'), importedAt: timestamp('imported_at', { withTimezone: true, mode: 'date' }), exportFingerprint: jsonb('export_fingerprint'), importFingerprint: jsonb('import_fingerprint'), cancelledAt: timestamp('cancelled_at', { withTimezone: true, mode: 'date' }), completedAt: timestamp('completed_at', { withTimezone: true, mode: 'date' }), createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
}, (t) => [foreignKey({ columns: [t.tenantId, t.participantId], foreignColumns: [signatureParticipants.tenantId, signatureParticipants.id], name: 'signature_external_attempts_tenant_participant_fk' }), foreignKey({ columns: [t.tenantId, t.documentId], foreignColumns: [appliedDocuments.tenantId, appliedDocuments.id], name: 'signature_external_attempts_tenant_document_fk' }), foreignKey({ columns: [t.tenantId, t.documentId, t.baseRevisionId], foreignColumns: [appliedDocumentRevisions.tenantId, appliedDocumentRevisions.documentId, appliedDocumentRevisions.id], name: 'signature_external_attempts_tenant_revision_fk' }), unique('signature_external_attempts_tenant_id_unique').on(t.tenantId, t.id),
  uniqueIndex('signature_external_attempts_idempotency_unique').on(t.tenantId, t.participantId, t.idempotencyKey), index('signature_external_attempts_status_idx').on(t.tenantId, t.participantId, t.lifecycleStatus), index('signature_external_attempts_expiry_idx').on(t.tenantId, t.exportExpiresAt), index('signature_external_attempts_document_base_revision_fk_idx').on(t.tenantId, t.documentId, t.baseRevisionId)]);
export const signatureExternalReceipts: any = pgTable('signature_external_receipts', {
  id: uuid('id').defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull(), attemptId: uuid('attempt_id').notNull(), objectKey: text('object_key').notNull(), contentHash: text('content_hash').notNull(), contentSize: integer('content_size').notNull(), receivedAt: timestamp('received_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(), validationStatus: text('validation_status').notNull().default('indeterminate'), validationReport: jsonb('validation_report'), signerIdentity: jsonb('signer_identity'), certificateFingerprint: text('certificate_fingerprint'), coveredRevisionIds: jsonb('covered_revision_ids'), detectedSignatureIds: jsonb('detected_signature_ids'), promotedRevisionId: uuid('promoted_revision_id'), rejectedReason: text('rejected_reason'), createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
}, (t) => [foreignKey({ columns: [t.tenantId, t.attemptId], foreignColumns: [signatureExternalAttempts.tenantId, signatureExternalAttempts.id], name: 'signature_external_receipts_tenant_attempt_fk' }), foreignKey({ columns: [t.tenantId, t.promotedRevisionId], foreignColumns: [appliedDocumentRevisions.tenantId, appliedDocumentRevisions.id], name: 'signature_external_receipts_tenant_revision_fk' }), unique('signature_external_receipts_tenant_id_unique').on(t.tenantId, t.id),
  index('signature_external_receipts_attempt_idx').on(t.tenantId, t.attemptId, t.receivedAt), index('signature_external_receipts_promoted_revision_fk_idx').on(t.tenantId, t.promotedRevisionId).where(sql`${t.promotedRevisionId} is not null`)]);
export const signaturePreviewCandidates: any = pgTable('signature_preview_candidates', {
  id: uuid('id').defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull(), participantId: uuid('participant_id').notNull(), documentId: uuid('document_id').notNull(), baseRevisionId: uuid('base_revision_id').notNull(), objectKey: text('object_key').notNull(), contentHash: text('content_hash').notNull(), contentSize: integer('content_size').notNull(), signatureImageHash: text('signature_image_hash').notNull(), placement: jsonb('placement').notNull(), idempotencyKey: text('idempotency_key').notNull(), fingerprint: jsonb('fingerprint'), fingerprintDigest: text('fingerprint_digest'), expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'date' }).notNull(), consumedAt: timestamp('consumed_at', { withTimezone: true, mode: 'date' }), createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
}, (t) => [foreignKey({ columns: [t.tenantId, t.participantId], foreignColumns: [signatureParticipants.tenantId, signatureParticipants.id], name: 'signature_preview_candidates_tenant_participant_fk' }), foreignKey({ columns: [t.tenantId, t.documentId], foreignColumns: [appliedDocuments.tenantId, appliedDocuments.id], name: 'signature_preview_candidates_tenant_document_fk' }), foreignKey({ columns: [t.tenantId, t.documentId, t.baseRevisionId], foreignColumns: [appliedDocumentRevisions.tenantId, appliedDocumentRevisions.documentId, appliedDocumentRevisions.id], name: 'signature_preview_candidates_tenant_revision_fk' }), uniqueIndex('signature_preview_candidates_idempotency_unique').on(t.tenantId, t.participantId, t.idempotencyKey), index('signature_preview_candidates_expiry_idx').on(t.expiresAt), index('signature_preview_candidates_document_base_revision_fk_idx').on(t.tenantId, t.documentId, t.baseRevisionId)]);
export const signatureStorageCleanupJobs: any = pgTable('signature_storage_cleanup_jobs', {
  id: uuid('id').defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull(), participantId: uuid('participant_id'), objectKey: text('object_key').notNull(), reason: text('reason').notNull(), createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(), completedAt: timestamp('completed_at', { withTimezone: true, mode: 'date' }),
}, (t) => [foreignKey({ columns: [t.tenantId, t.participantId], foreignColumns: [signatureParticipants.tenantId, signatureParticipants.id], name: 'signature_storage_cleanup_jobs_tenant_participant_fk' }), index('signature_storage_cleanup_jobs_pending_idx').on(t.tenantId, t.createdAt)]);
export const signatureEvidence: any = pgTable('signature_evidence', {
  id: uuid('id').defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull(), participantId: uuid('participant_id').notNull(), documentId: uuid('document_id').notNull(), documentRevisionId: uuid('document_revision_id'), operationId: uuid('operation_id'), externalAttemptId: uuid('external_attempt_id'), eventType: text('event_type').notNull(), collectorVersion: text('collector_version'), normalizationVersion: text('normalization_version'), attributes: jsonb('attributes'), unavailableAttributes: jsonb('unavailable_attributes'), normalizedRepresentation: jsonb('normalized_representation'), digest: text('digest'), observedIp: text('observed_ip'), observedAt: timestamp('observed_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(), createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
}, (t) => [foreignKey({ columns: [t.tenantId, t.participantId], foreignColumns: [signatureParticipants.tenantId, signatureParticipants.id], name: 'signature_evidence_tenant_participant_fk' }), foreignKey({ columns: [t.tenantId, t.documentId], foreignColumns: [appliedDocuments.tenantId, appliedDocuments.id], name: 'signature_evidence_tenant_document_fk' }), foreignKey({ columns: [t.tenantId, t.documentRevisionId], foreignColumns: [appliedDocumentRevisions.tenantId, appliedDocumentRevisions.id], name: 'signature_evidence_tenant_revision_fk' }), foreignKey({ columns: [t.tenantId, t.operationId], foreignColumns: [signatureOperations.tenantId, signatureOperations.id], name: 'signature_evidence_tenant_operation_fk' }), foreignKey({ columns: [t.tenantId, t.externalAttemptId], foreignColumns: [signatureExternalAttempts.tenantId, signatureExternalAttempts.id], name: 'signature_evidence_tenant_attempt_fk' }), index('signature_evidence_participant_idx').on(t.tenantId, t.participantId, t.observedAt), index('signature_evidence_document_fk_idx').on(t.tenantId, t.documentId), index('signature_evidence_document_revision_fk_idx').on(t.tenantId, t.documentRevisionId).where(sql`${t.documentRevisionId} is not null`), index('signature_evidence_operation_fk_idx').on(t.tenantId, t.operationId).where(sql`${t.operationId} is not null`), index('signature_evidence_external_attempt_fk_idx').on(t.tenantId, t.externalAttemptId).where(sql`${t.externalAttemptId} is not null`)]);
export const signatureEvents = pgTable('signature_events', {
  id: uuid('id').defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull(), participantId: uuid('participant_id').notNull(), revisionId: uuid('revision_id'), type: text('type').notNull(), metadata: jsonb('metadata'), occurredAt: timestamp('occurred_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
}, (t) => [foreignKey({ columns: [t.tenantId, t.participantId], foreignColumns: [signatureParticipants.tenantId, signatureParticipants.id], name: 'signature_events_tenant_participant_fk' }), foreignKey({ columns: [t.tenantId, t.revisionId], foreignColumns: [signatureRevisions.tenantId, signatureRevisions.id], name: 'signature_events_tenant_revision_fk', }), index('signature_events_participant_idx').on(t.tenantId, t.participantId, t.occurredAt), index('signature_events_revision_fk_idx').on(t.tenantId, t.revisionId).where(sql`${t.revisionId} is not null`)]);
export const signatureTokens = pgTable('signature_tokens', {
  id: uuid('id').defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull(), participantId: uuid('participant_id').notNull(), tokenHash: text('token_hash').notNull(), expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'date' }).notNull(), revokedAt: timestamp('revoked_at', { withTimezone: true, mode: 'date' }), phoneVerifiedAt: timestamp('phone_verified_at', { withTimezone: true, mode: 'date' }), phoneVerificationAttempts: integer('phone_verification_attempts').notNull().default(0), phoneLockedUntil: timestamp('phone_locked_until', { withTimezone: true, mode: 'date' }), createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
}, (t) => [foreignKey({ columns: [t.tenantId, t.participantId], foreignColumns: [signatureParticipants.tenantId, signatureParticipants.id], name: 'signature_tokens_tenant_participant_fk' }), unique('signature_tokens_hash_unique').on(t.tenantId, t.tokenHash), index('signature_tokens_active_idx').on(t.tenantId, t.participantId, t.expiresAt), check('signature_tokens_hash_not_empty', sql`length(${t.tokenHash}) >= 64`)]);

export const appliedAnamneses = pgTable('applied_anamneses', {
  id: uuid('id').defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull(), patientId: uuid('patient_id').notNull(), followupId: uuid('followup_id'), procedureId: uuid('procedure_id'), anamnesisId: uuid('anamnesis_id').notNull(), version: integer('version').notNull(), titleSnapshot: text('title_snapshot').notNull(), schemaSnapshot: jsonb('schema_snapshot').notNull(), validityMonths: integer('validity_months'), required: boolean('required').notNull().default(true),
  requestTokenHash: text('request_token_hash'), requestExpiresAt: timestamp('request_expires_at', { withTimezone: true, mode: 'date' }),
  draftCiphertext: text('draft_ciphertext'), draftNonce: text('draft_nonce'), draftKeyVersion: integer('draft_key_version'),
  answersCiphertext: text('answers_ciphertext'), answersNonce: text('answers_nonce'), answersKeyVersion: integer('answers_key_version'),
  submittedAt: timestamp('submitted_at', { withTimezone: true, mode: 'date' }), validUntil: timestamp('valid_until', { withTimezone: true, mode: 'date' }), createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
}, (t) => [foreignKey({ columns: [t.tenantId, t.patientId], foreignColumns: [patients.tenantId, patients.id], name: 'applied_anamneses_tenant_patient_fk' }), foreignKey({ columns: [t.tenantId, t.followupId, t.patientId], foreignColumns: [followups.tenantId, followups.id, followups.patientId], name: 'applied_anamneses_tenant_followup_patient_fk' }), foreignKey({ columns: [t.tenantId, t.procedureId], foreignColumns: [procedures.tenantId, procedures.id], name: 'applied_anamneses_tenant_procedure_fk' }), foreignKey({ columns: [t.tenantId, t.anamnesisId], foreignColumns: [anamneses.tenantId, anamneses.id], name: 'applied_anamneses_tenant_anamnesis_fk' }), unique('applied_anamneses_tenant_id_unique').on(t.tenantId, t.id), uniqueIndex('applied_anamneses_request_token_unique').on(t.tenantId, t.requestTokenHash).where(sql`${t.requestTokenHash} is not null`), check('applied_anamneses_owner_valid', sql`(${t.followupId} is not null and ${t.procedureId} is null) or (${t.followupId} is null and ${t.procedureId} is not null)`), check('applied_anamneses_version_positive', sql`${t.version} >= 1`), check('applied_anamneses_draft_protected', sql`(${t.draftCiphertext} is null and ${t.draftNonce} is null and ${t.draftKeyVersion} is null) or (${t.draftCiphertext} is not null and ${t.draftNonce} is not null and ${t.draftKeyVersion} is not null)`), check('applied_anamneses_answers_protected', sql`(${t.answersCiphertext} is null and ${t.answersNonce} is null and ${t.answersKeyVersion} is null) or (${t.answersCiphertext} is not null and ${t.answersNonce} is not null and ${t.answersKeyVersion} is not null)`), index('applied_anamneses_patient_followup_fk_idx').on(t.tenantId, t.patientId, t.followupId)]);

export const appliedAnamnesisNotes = pgTable('applied_anamnesis_notes', {
  id: uuid('id').defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull(), appliedAnamnesisId: uuid('applied_anamnesis_id').notNull(), contentCiphertext: text('content_ciphertext').notNull(), contentNonce: text('content_nonce').notNull(), contentKeyVersion: integer('content_key_version').notNull(), createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
}, (t) => [foreignKey({ columns: [t.tenantId, t.appliedAnamnesisId], foreignColumns: [appliedAnamneses.tenantId, appliedAnamneses.id], name: 'applied_anamnesis_notes_tenant_applied_fk' }), index('applied_anamnesis_notes_lookup_idx').on(t.tenantId, t.appliedAnamnesisId, t.createdAt)]);


export const payments = pgTable('payments', {
  id: uuid('id').defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull(), followupId: uuid('followup_id').notNull(), amountCents: integer('amount_cents').notNull(), method: text('method').notNull(), installments: integer('installments').notNull().default(1), receivedAt: timestamp('received_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(), notesCiphertext: text('notes_ciphertext'), notesNonce: text('notes_nonce'), notesKeyVersion: integer('notes_key_version'), idempotencyKey: text('idempotency_key'), deletedAt: timestamp('deleted_at', { withTimezone: true, mode: 'date' }), deletionReason: text('deletion_reason'), createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  recordedByUserId: text('recorded_by_user_id'), deletedByUserId: text('deleted_by_user_id'),
  // Agendamento cuja confirmação trouxe o pagamento.
  appointmentId: uuid('appointment_id'),
}, (t) => [foreignKey({ columns: [t.tenantId, t.followupId], foreignColumns: [followups.tenantId, followups.id], name: 'payments_tenant_followup_fk' }), foreignKey({ columns: [t.tenantId, t.appointmentId], foreignColumns: [appointments.tenantId, appointments.id], name: 'payments_tenant_appointment_fk' }), index('payments_appointment_idx').on(t.tenantId, t.appointmentId).where(sql`${t.appointmentId} is not null`), foreignKey({ columns: [t.recordedByUserId, t.tenantId], foreignColumns: [userTenantMemberships.userId, userTenantMemberships.tenantId], name: 'payments_recorded_by_membership_fk' }), foreignKey({ columns: [t.deletedByUserId, t.tenantId], foreignColumns: [userTenantMemberships.userId, userTenantMemberships.tenantId], name: 'payments_deleted_by_membership_fk' }), check('payments_debit_single_installment', sql`${t.method} <> 'debit_card' or ${t.installments} = 1`), unique('payments_tenant_id_unique').on(t.tenantId, t.id), uniqueIndex('payments_idempotency_unique').on(t.tenantId, t.idempotencyKey).where(sql`${t.idempotencyKey} is not null`), index('payments_followup_received_idx').on(t.tenantId, t.followupId, t.receivedAt), check('payments_amount_positive', sql`${t.amountCents} > 0`), check('payments_installments_positive', sql`${t.installments} >= 1`), check('payments_method_valid', sql`${t.method} in ('cash', 'pix', 'credit_card', 'debit_card')`), check('payments_deleted_reason_valid', sql`(${t.deletedAt} is null and ${t.deletionReason} is null) or (${t.deletedAt} is not null and ${t.deletionReason} is not null and length(trim(${t.deletionReason})) > 0`), check('payments_notes_protected', sql`(${t.notesCiphertext} is null and ${t.notesNonce} is null and ${t.notesKeyVersion} is null) or (${t.notesCiphertext} is not null and ${t.notesNonce} is not null and ${t.notesKeyVersion} is not null)`)]);

// Corrections and refunds are appended as new records; the confirmed source record remains immutable.
export const paymentRelations = pgTable('payment_relations', {
  tenantId: uuid('tenant_id').notNull(), paymentId: uuid('payment_id').notNull(), relatedPaymentId: uuid('related_payment_id').notNull(), relationType: text('relation_type').notNull(), createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.tenantId, t.paymentId, t.relatedPaymentId, t.relationType] }), foreignKey({ columns: [t.tenantId, t.paymentId], foreignColumns: [payments.tenantId, payments.id], name: 'payment_relations_payment_fk' }), foreignKey({ columns: [t.tenantId, t.relatedPaymentId], foreignColumns: [payments.tenantId, payments.id], name: 'payment_relations_related_payment_fk' }), check('payment_relations_type_valid', sql`${t.relationType} in ('adjustment', 'refund')`), check('payment_relations_distinct', sql`${t.paymentId} <> ${t.relatedPaymentId}`)]);

export type RelationalFollowup = typeof followups.$inferSelect; export type RelationalFollowupItem = typeof followupItems.$inferSelect; export type RelationalPayment = typeof payments.$inferSelect; export type RelationalAppliedAnamnesis = typeof appliedAnamneses.$inferSelect; export type RelationalAppliedAnamnesisNote = typeof appliedAnamnesisNotes.$inferSelect;

export const appointments = pgTable('appointments', {
  id: uuid('id').defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull(), patientId: uuid('patient_id').notNull(),
  startsAt: timestamp('starts_at', { withTimezone: true, mode: 'date' }).notNull(), endsAt: timestamp('ends_at', { withTimezone: true, mode: 'date' }).notNull(),
  professionalUserId: text('professional_user_id'),
  arrivedAt: timestamp('arrived_at', { withTimezone: true, mode: 'date' }), arrivedByUserId: text('arrived_by_user_id'),
  // Marcado sobre bloqueio ou outro horário (ADR 0020).
  fitIn: boolean('fit_in').notNull().default(false),
  status: text('status').notNull().default('planned'), noShowReason: text('no_show_reason'), notesCiphertext: text('notes_ciphertext'), notesNonce: text('notes_nonce'), notesKeyVersion: integer('notes_key_version'), deletedAt: timestamp('deleted_at', { withTimezone: true, mode: 'date' }),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(), updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
}, (t) => [foreignKey({ columns: [t.tenantId, t.patientId], foreignColumns: [patients.tenantId, patients.id], name: 'appointments_tenant_patient_fk' }), foreignKey({ columns: [t.professionalUserId, t.tenantId], foreignColumns: [userTenantMemberships.userId, userTenantMemberships.tenantId], name: 'appointments_professional_membership_fk' }), foreignKey({ columns: [t.arrivedByUserId, t.tenantId], foreignColumns: [userTenantMemberships.userId, userTenantMemberships.tenantId], name: 'appointments_arrived_by_membership_fk' }), index('appointments_tenant_professional_idx').on(t.tenantId, t.professionalUserId, t.startsAt), unique('appointments_tenant_id_unique').on(t.tenantId, t.id), index('appointments_tenant_status_starts_idx').on(t.tenantId, t.status, t.startsAt), check('appointments_interval_valid', sql`${t.endsAt} > ${t.startsAt}`), check('appointments_status_valid', sql`${t.status} in ('planned','confirmed','rescheduled','cancelled','no_show')`), check('appointments_notes_protected', sql`(${t.notesCiphertext} is null and ${t.notesNonce} is null and ${t.notesKeyVersion} is null) or (${t.notesCiphertext} is not null and ${t.notesNonce} is not null and ${t.notesKeyVersion} is not null)`), index('appointments_patient_fk_idx').on(t.tenantId, t.patientId)]);

export const appointmentItems = pgTable('appointment_items', {
  id: uuid('id').defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull(), appointmentId: uuid('appointment_id').notNull(), followupId: uuid('followup_id'), followupItemId: uuid('followup_item_id'), procedureId: uuid('procedure_id').notNull(), procedureName: text('procedure_name').notNull(), quantity: integer('quantity').notNull().default(1), minutesEach: integer('minutes_each').notNull(), confirmationStatus: text('confirmation_status').notNull().default('pending'), createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
}, (t) => [foreignKey({ columns: [t.tenantId, t.appointmentId], foreignColumns: [appointments.tenantId, appointments.id], name: 'appointment_items_tenant_appointment_fk' }), foreignKey({ columns: [t.tenantId, t.followupId], foreignColumns: [followups.tenantId, followups.id], name: 'appointment_items_tenant_followup_fk' }), foreignKey({ columns: [t.tenantId, t.followupId, t.followupItemId], foreignColumns: [followupItems.tenantId, followupItems.followupId, followupItems.id], name: 'appointment_items_tenant_followup_item_pair_fk' }), foreignKey({ columns: [t.tenantId, t.procedureId], foreignColumns: [procedures.tenantId, procedures.id], name: 'appointment_items_tenant_procedure_fk' }), unique('appointment_items_tenant_id_unique').on(t.tenantId, t.id), index('appointment_items_followup_idx').on(t.tenantId, t.followupItemId), check('appointment_items_quantity_positive', sql`${t.quantity} >= 1`), check('appointment_items_minutes_positive', sql`${t.minutesEach} >= 1`), check('appointment_items_confirmation_valid', sql`${t.confirmationStatus} in ('pending','selected','confirmed','deselected','cancelled')`), check('appointment_items_followup_pair_valid', sql`(${t.followupId} is null and ${t.followupItemId} is null) or (${t.followupId} is not null and ${t.followupItemId} is not null)`), index('appointment_items_appointment_fk_idx').on(t.tenantId, t.appointmentId), index('appointment_items_followup_fk_idx').on(t.tenantId, t.followupId).where(sql`${t.followupId} is not null`)]);

export const clinicPixSettings = pgTable('clinic_pix_settings', {
  tenantId: uuid('tenant_id').primaryKey().references(() => tenants.id), keyType: text('key_type').notNull(),
  keyCiphertext: text('key_ciphertext').notNull(), keyNonce: text('key_nonce').notNull(), keyKeyVersion: integer('key_key_version').notNull(),
  merchantName: text('merchant_name').notNull(), merchantCity: text('merchant_city').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(), updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
}, (t) => [check('clinic_pix_settings_key_type_valid', sql`${t.keyType} in ('cpf','cnpj','email','phone','random')`), check('clinic_pix_settings_merchant_name_not_empty', sql`length(trim(${t.merchantName})) > 0`), check('clinic_pix_settings_merchant_city_not_empty', sql`length(trim(${t.merchantCity})) > 0`)]);

export const clinicMessageTemplates = pgTable('clinic_message_templates', {
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id), kind: text('kind').notNull(), body: text('body').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(), updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.tenantId, t.kind], name: 'clinic_message_templates_pk' }), check('clinic_message_templates_kind_valid', sql`${t.kind} in ('confirmation','charge','return','recovery','quote','contract')`), check('clinic_message_templates_body_valid', sql`length(trim(${t.body})) > 0 and char_length(${t.body}) <= 1000`)]);

export const appointmentConfirmations = pgTable('appointment_confirmations', {
  id: uuid('id').defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull().references(() => tenants.id), appointmentId: uuid('appointment_id').notNull(),
  tokenHash: text('token_hash').notNull(), expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'date' }).notNull(),
  confirmedAt: timestamp('confirmed_at', { withTimezone: true, mode: 'date' }), revokedAt: timestamp('revoked_at', { withTimezone: true, mode: 'date' }),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(), updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
}, (t) => [foreignKey({ columns: [t.tenantId, t.appointmentId], foreignColumns: [appointments.tenantId, appointments.id], name: 'appointment_confirmations_appointment_fk' }), unique('appointment_confirmations_token_unique').on(t.tokenHash), uniqueIndex('appointment_confirmations_active_unique').on(t.tenantId, t.appointmentId).where(sql`${t.revokedAt} is null`), index('appointment_confirmations_appointment_fk_idx').on(t.tenantId, t.appointmentId)]);

export const clinicExpenses = pgTable('clinic_expenses', {
  id: uuid('id').defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  descriptionCiphertext: text('description_ciphertext').notNull(), descriptionNonce: text('description_nonce').notNull(), descriptionKeyVersion: integer('description_key_version').notNull(),
  category: text('category').notNull(), amountCents: integer('amount_cents').notNull(), dueOn: date('due_on', { mode: 'string' }).notNull(), paidOn: date('paid_on', { mode: 'string' }),
  createdByUserId: text('created_by_user_id').notNull(), deletedAt: timestamp('deleted_at', { withTimezone: true, mode: 'date' }),
  deletionReasonCiphertext: text('deletion_reason_ciphertext'), deletionReasonNonce: text('deletion_reason_nonce'), deletionReasonKeyVersion: integer('deletion_reason_key_version'),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(), updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
}, (t) => [foreignKey({ columns: [t.createdByUserId, t.tenantId], foreignColumns: [userTenantMemberships.userId, userTenantMemberships.tenantId], name: 'clinic_expenses_creator_fk' }), index('clinic_expenses_due_idx').on(t.tenantId, t.dueOn).where(sql`${t.deletedAt} is null`), index('clinic_expenses_open_idx').on(t.tenantId, t.dueOn).where(sql`${t.deletedAt} is null and ${t.paidOn} is null`), index('clinic_expenses_paid_idx').on(t.tenantId, t.paidOn).where(sql`${t.deletedAt} is null and ${t.paidOn} is not null`), check('clinic_expenses_category_valid', sql`${t.category} in ('rent','supplies','staff','equipment','marketing','taxes','services','other')`), check('clinic_expenses_amount_positive', sql`${t.amountCents} > 0`)]);

export const professionalCommissions = pgTable('professional_commissions', {
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id), userId: text('user_id').notNull(), basisPoints: integer('basis_points').notNull(),
  startsOn: date('starts_on', { mode: 'string' }).notNull(), createdByUserId: text('created_by_user_id').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.tenantId, t.userId, t.startsOn], name: 'professional_commissions_pk' }), foreignKey({ columns: [t.userId, t.tenantId], foreignColumns: [userTenantMemberships.userId, userTenantMemberships.tenantId], name: 'professional_commissions_member_fk' }), foreignKey({ columns: [t.createdByUserId, t.tenantId], foreignColumns: [userTenantMemberships.userId, userTenantMemberships.tenantId], name: 'professional_commissions_creator_fk' }), check('professional_commissions_basis_points_valid', sql`${t.basisPoints} between 0 and 10000`)]);

export const attendances = pgTable('attendances', {
  id: uuid('id').defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull(), patientId: uuid('patient_id').notNull(), followupId: uuid('followup_id'), followupItemId: uuid('followup_item_id'), appointmentId: uuid('appointment_id'), performedByUserId: text('performed_by_user_id'), procedureId: uuid('procedure_id').notNull(), procedureName: text('procedure_name').notNull(), performedAt: timestamp('performed_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(), durationMinutes: integer('duration_minutes'), dataCiphertext: text('data_ciphertext'), dataNonce: text('data_nonce'), dataKeyVersion: integer('data_key_version'), schemaSnapshot: jsonb('schema_snapshot').notNull(), notesCiphertext: text('notes_ciphertext'), notesNonce: text('notes_nonce'), notesKeyVersion: integer('notes_key_version'), status: text('status').notNull().default('performed'), cancellationReason: text('cancellation_reason'), applicationMapVersion: integer('application_map_version').notNull().default(0), createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(), updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
}, (t) => [foreignKey({ columns: [t.tenantId, t.patientId], foreignColumns: [patients.tenantId, patients.id], name: 'attendances_tenant_patient_fk' }), foreignKey({ columns: [t.performedByUserId, t.tenantId], foreignColumns: [userTenantMemberships.userId, userTenantMemberships.tenantId], name: 'attendances_performer_membership_fk' }), index('attendances_tenant_performer_idx').on(t.tenantId, t.performedByUserId, t.performedAt), foreignKey({ columns: [t.tenantId, t.followupId, t.patientId], foreignColumns: [followups.tenantId, followups.id, followups.patientId], name: 'attendances_tenant_followup_patient_fk' }), foreignKey({ columns: [t.tenantId, t.followupId, t.followupItemId], foreignColumns: [followupItems.tenantId, followupItems.followupId, followupItems.id], name: 'attendances_tenant_followup_item_pair_fk' }), foreignKey({ columns: [t.tenantId, t.appointmentId], foreignColumns: [appointments.tenantId, appointments.id], name: 'attendances_tenant_appointment_fk' }), unique('attendances_tenant_id_unique').on(t.tenantId, t.id), index('attendances_followup_item_idx').on(t.tenantId, t.followupItemId, t.status), index('attendances_patient_idx').on(t.tenantId, t.patientId, t.performedAt), check('attendances_duration_valid', sql`${t.durationMinutes} is null or ${t.durationMinutes} between 1 and 1440`), check('attendances_status_valid', sql`${t.status} in ('performed','cancelled')`), check('attendances_cancel_state_valid', sql`(${t.status} = 'cancelled' and ${t.cancellationReason} is not null and length(trim(${t.cancellationReason})) > 0) or (${t.status} = 'performed' and ${t.cancellationReason} is null)`), check('attendances_data_protected', sql`(${t.dataCiphertext} is null and ${t.dataNonce} is null and ${t.dataKeyVersion} is null) or (${t.dataCiphertext} is not null and ${t.dataNonce} is not null and ${t.dataKeyVersion} is not null)`), check('attendances_notes_protected', sql`(${t.notesCiphertext} is null and ${t.notesNonce} is null and ${t.notesKeyVersion} is null) or (${t.notesCiphertext} is not null and ${t.notesNonce} is not null and ${t.notesKeyVersion} is not null)`), index('attendances_appointment_fk_idx').on(t.tenantId, t.appointmentId).where(sql`${t.appointmentId} is not null`)]);

export const attendancePhotos = pgTable('attendance_photos', { id: uuid('id').defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull(), attendanceId: uuid('attendance_id').notNull(), objectKey: text('object_key').notNull(), contentHash: text('content_hash'), phase: text('phase').notNull(), notesCiphertext: text('notes_ciphertext'), notesNonce: text('notes_nonce'), notesKeyVersion: integer('notes_key_version'), deletedAt: timestamp('deleted_at', { withTimezone: true, mode: 'date' }), createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow() }, (t) => [foreignKey({ columns: [t.tenantId, t.attendanceId], foreignColumns: [attendances.tenantId, attendances.id], name: 'attendance_photos_tenant_attendance_fk' }), index('attendance_photos_attendance_idx').on(t.tenantId, t.attendanceId, t.createdAt), check('attendance_photos_phase_valid', sql`${t.phase} in ('before','during','after')`), check('attendance_photos_object_key_opaque', sql`is_object_key(${t.objectKey})`), check('attendance_photos_notes_protected', sql`(${t.notesCiphertext} is null and ${t.notesNonce} is null and ${t.notesKeyVersion} is null) or (${t.notesCiphertext} is not null and ${t.notesNonce} is not null and ${t.notesKeyVersion} is not null)`)]);

// Mapa de aplicações (ADR 0017): um ponto por linha, com todo o conteúdo num só valor cifrado. O id vem do navegador.
export const attendanceApplications = pgTable('attendance_applications', {
  id: uuid('id').primaryKey(), tenantId: uuid('tenant_id').notNull().references(() => tenants.id), attendanceId: uuid('attendance_id').notNull(), position: integer('position').notNull(),
  contentCiphertext: text('content_ciphertext').notNull(), contentNonce: text('content_nonce').notNull(), contentKeyVersion: integer('content_key_version').notNull(),
  createdByUserId: text('created_by_user_id').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(), updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
}, (t) => [
  // No banco é DEFERRABLE (conferida no fim da transação, para reordenar); o Drizzle não descreve isso.
  unique('attendance_applications_position_unique').on(t.tenantId, t.attendanceId, t.position),
  foreignKey({ columns: [t.tenantId, t.attendanceId], foreignColumns: [attendances.tenantId, attendances.id], name: 'attendance_applications_attendance_fk' }),
  foreignKey({ columns: [t.createdByUserId, t.tenantId], foreignColumns: [userTenantMemberships.userId, userTenantMemberships.tenantId], name: 'attendance_applications_author_fk' }),
  check('attendance_applications_position_valid', sql`${t.position} between 0 and 199`),
]);

export const applicationProducts = pgTable('application_products', {
  id: uuid('id').defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull().references(() => tenants.id), name: text('name').notNull(), nameKey: text('name_key').notNull(),
  unit: text('unit').notNull(), active: boolean('active').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(), updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
}, (t) => [
  unique('application_products_name_unique').on(t.tenantId, t.nameKey),
  check('application_products_name_not_empty', sql`length(trim(${t.name})) >= 1 and length(${t.nameKey}) >= 1`),
  check('application_products_unit_valid', sql`${t.unit} in ('U','ml','mg','ampoule')`),
]);

// CRM em Kanban (ADR 0014). `position` só ordena os cartões de uma etapa.
export const crmOpportunities = pgTable('crm_opportunities', {
  id: uuid('id').defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull().references(() => tenants.id), patientId: uuid('patient_id'), name: text('name').notNull(),
  phoneCiphertext: text('phone_ciphertext'), phoneNonce: text('phone_nonce'), phoneKeyVersion: integer('phone_key_version'),
  origin: text('origin').notNull(),
  interestCiphertext: text('interest_ciphertext'), interestNonce: text('interest_nonce'), interestKeyVersion: integer('interest_key_version'),
  procedureId: uuid('procedure_id'), valueCents: integer('value_cents'),
  notesCiphertext: text('notes_ciphertext'), notesNonce: text('notes_nonce'), notesKeyVersion: integer('notes_key_version'),
  stage: text('stage').notNull().default('new'), position: integer('position').notNull(), lostReason: text('lost_reason'),
  lostNoteCiphertext: text('lost_note_ciphertext'), lostNoteNonce: text('lost_note_nonce'), lostNoteKeyVersion: integer('lost_note_key_version'),
  lastMovedAt: timestamp('last_moved_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  createdByUserId: text('created_by_user_id'), deletedAt: timestamp('deleted_at', { withTimezone: true, mode: 'date' }),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(), updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
}, (t) => [
  unique('crm_opportunities_tenant_id_unique').on(t.tenantId, t.id),
  foreignKey({ columns: [t.tenantId, t.patientId], foreignColumns: [patients.tenantId, patients.id], name: 'crm_opportunities_patient_fk' }),
  foreignKey({ columns: [t.tenantId, t.procedureId], foreignColumns: [procedures.tenantId, procedures.id], name: 'crm_opportunities_procedure_fk' }),
  foreignKey({ columns: [t.createdByUserId, t.tenantId], foreignColumns: [userTenantMemberships.userId, userTenantMemberships.tenantId], name: 'crm_opportunities_creator_fk' }),
  index('crm_opportunities_board_idx').on(t.tenantId, t.stage, t.position).where(sql`${t.deletedAt} is null`),
  index('crm_opportunities_movement_idx').on(t.tenantId, t.stage, t.lastMovedAt).where(sql`${t.deletedAt} is null`),
  index('crm_opportunities_patient_idx').on(t.tenantId, t.patientId).where(sql`${t.patientId} is not null`),
  check('crm_opportunities_name_not_empty', sql`length(trim(${t.name})) >= 2`),
  check('crm_opportunities_origin_valid', sql`${t.origin} in ('manual','site','whatsapp','instagram','referral','other')`),
  check('crm_opportunities_stage_valid', sql`${t.stage} in ('new','contacted','evaluation_scheduled','quote','won','lost')`),
  check('crm_opportunities_value_nonnegative', sql`${t.valueCents} is null or ${t.valueCents} >= 0`),
  check('crm_opportunities_lost_reason_valid', sql`${t.lostReason} in ('price','no_response','competitor','not_interested','timing','other')`),
  check('crm_opportunities_lost_state_valid', sql`(${t.stage} = 'lost' and ${t.lostReason} is not null) or (${t.stage} <> 'lost' and ${t.lostReason} is null and ${t.lostNoteCiphertext} is null)`),
  check('crm_opportunities_protected_values', sql`(${t.phoneCiphertext} is null) = (${t.phoneNonce} is null) and (${t.phoneCiphertext} is null) = (${t.phoneKeyVersion} is null) and (${t.interestCiphertext} is null) = (${t.interestNonce} is null) and (${t.interestCiphertext} is null) = (${t.interestKeyVersion} is null) and (${t.notesCiphertext} is null) = (${t.notesNonce} is null) and (${t.notesCiphertext} is null) = (${t.notesKeyVersion} is null) and (${t.lostNoteCiphertext} is null) = (${t.lostNoteNonce} is null) and (${t.lostNoteCiphertext} is null) = (${t.lostNoteKeyVersion} is null)`),
]);

export const crmOpportunityEvents = pgTable('crm_opportunity_events', {
  id: uuid('id').defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull().references(() => tenants.id), opportunityId: uuid('opportunity_id').notNull(),
  type: text('type').notNull(), fromStage: text('from_stage'), toStage: text('to_stage'), actorUserId: text('actor_user_id'),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
}, (t) => [
  foreignKey({ columns: [t.tenantId, t.opportunityId], foreignColumns: [crmOpportunities.tenantId, crmOpportunities.id], name: 'crm_opportunity_events_opportunity_fk' }),
  foreignKey({ columns: [t.actorUserId, t.tenantId], foreignColumns: [userTenantMemberships.userId, userTenantMemberships.tenantId], name: 'crm_opportunity_events_actor_fk' }),
  index('crm_opportunity_events_opportunity_idx').on(t.tenantId, t.opportunityId, t.createdAt),
  check('crm_opportunity_events_shape_valid', sql`(${t.type} = 'created' and ${t.fromStage} is null and ${t.toStage} is not null) or (${t.type} = 'stage_changed' and ${t.fromStage} is not null and ${t.toStage} is not null) or (${t.type} = 'converted' and ${t.fromStage} is null and ${t.toStage} is null)`),
]);

// Site da clínica (ADR 0016): conteúdo público. A unicidade global do endereço está em `clinicSiteSlugs`.
export const clinicSiteSlugs = pgTable('clinic_site_slugs', {
  // Sem dono: endereço publicado de uma clínica apagada, que continua reservado.
  slug: text('slug').primaryKey(), tenantId: uuid('tenant_id').references(() => tenants.id),
  publishedAt: timestamp('published_at', { withTimezone: true, mode: 'date' }), createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
}, (t) => [unique('clinic_site_slugs_tenant_slug_unique').on(t.tenantId, t.slug), check('clinic_site_slugs_ownerless_published', sql`${t.tenantId} is not null or ${t.publishedAt} is not null`), check('clinic_site_slugs_format', sql`length(${t.slug}) between 3 and 40 and ${t.slug} ~ '^[a-z0-9]+(-[a-z0-9]+)*$'`)]);

export const clinicSites = pgTable('clinic_sites', {
  tenantId: uuid('tenant_id').primaryKey().references(() => tenants.id), slug: text('slug').notNull(), published: boolean('published').notNull().default(false),
  title: text('title').notNull().default(''), description: text('description').notNull().default(''), about: text('about'), theme: text('theme').notNull().default('rosa'),
  hours: text('hours'), address: text('address'), instagram: text('instagram'), whatsapp: text('whatsapp'), logoPlate: text('logo_plate'),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(), updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
}, (t) => [
  unique('clinic_sites_slug_unique').on(t.slug),
  foreignKey({ columns: [t.tenantId, t.slug], foreignColumns: [clinicSiteSlugs.tenantId, clinicSiteSlugs.slug], name: 'clinic_sites_slug_fk' }),
  check('clinic_sites_lengths', sql`char_length(${t.title}) <= 80 and char_length(${t.description}) <= 200 and char_length(${t.about}) <= 2000 and char_length(${t.hours}) <= 500 and char_length(${t.address}) <= 200`),
  check('clinic_sites_theme_valid', sql`${t.theme} in ('rosa','vinho','areia','oliva','ceu','grafite')`),
  check('clinic_sites_instagram_valid', sql`${t.instagram} ~ '^[a-z0-9._]{1,30}$'`),
  check('clinic_sites_whatsapp_valid', sql`${t.whatsapp} ~ '^55[0-9]{10,11}$'`),
  check('clinic_sites_logo_plate_valid', sql`${t.logoPlate} in ('light','dark','mid')`),
  check('clinic_sites_published_has_whatsapp', sql`not ${t.published} or ${t.whatsapp} is not null`),
]);

// No banco, a unicidade da posição é `DEFERRABLE` (o Drizzle não a declara), para a reordenação.
export const clinicSitePhotos = pgTable('clinic_site_photos', {
  id: uuid('id').defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull().references(() => tenants.id), position: integer('position').notNull(),
  alt: text('alt').notNull().default(''), width: integer('width').notNull(), height: integer('height').notNull(), objectKey: text('object_key').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
}, (t) => [
  unique('clinic_site_photos_tenant_id_unique').on(t.tenantId, t.id),
  unique('clinic_site_photos_position_unique').on(t.tenantId, t.position),
  check('clinic_site_photos_position_valid', sql`${t.position} between 0 and 7`),
  check('clinic_site_photos_alt_length', sql`char_length(${t.alt}) <= 200`),
  check('clinic_site_photos_size_valid', sql`${t.width} between 1 and 1600 and ${t.height} between 1 and 1600`),
  check('clinic_site_photos_object_key_opaque', sql`is_object_key(${t.objectKey})`),
]);

export const clinicSiteServices = pgTable('clinic_site_services', {
  tenantId: uuid('tenant_id').notNull().references(() => clinicSites.tenantId), procedureId: uuid('procedure_id').notNull(),
  position: integer('position').notNull(), showPrice: boolean('show_price').notNull().default(false),
}, (t) => [
  primaryKey({ columns: [t.tenantId, t.procedureId], name: 'clinic_site_services_pk' }),
  unique('clinic_site_services_position_unique').on(t.tenantId, t.position),
  foreignKey({ columns: [t.tenantId, t.procedureId], foreignColumns: [procedures.tenantId, procedures.id], name: 'clinic_site_services_procedure_fk' }),
  check('clinic_site_services_position_valid', sql`${t.position} between 0 and 23`),
]);

// Radar de recuperação (ADR 0015): só o que a equipe fez com cada item. As listas são calculadas na leitura.
export const recoveryActions = pgTable('recovery_actions', {
  id: uuid('id').defaultRandom().primaryKey(), tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  type: text('type').notNull(), itemKey: text('item_key').notNull(), cycle: text('cycle').notNull(),
  patientId: uuid('patient_id'), appointmentId: uuid('appointment_id'), opportunityId: uuid('opportunity_id'), followupId: uuid('followup_id'), procedureId: uuid('procedure_id'),
  action: text('action').notNull(), valueCents: integer('value_cents'), actorUserId: text('actor_user_id').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  undoneAt: timestamp('undone_at', { withTimezone: true, mode: 'date' }), undoneByUserId: text('undone_by_user_id'),
}, (t) => [
  foreignKey({ columns: [t.tenantId, t.patientId], foreignColumns: [patients.tenantId, patients.id], name: 'recovery_actions_patient_fk' }),
  foreignKey({ columns: [t.tenantId, t.appointmentId], foreignColumns: [appointments.tenantId, appointments.id], name: 'recovery_actions_appointment_fk' }),
  foreignKey({ columns: [t.tenantId, t.opportunityId], foreignColumns: [crmOpportunities.tenantId, crmOpportunities.id], name: 'recovery_actions_opportunity_fk' }),
  foreignKey({ columns: [t.tenantId, t.followupId], foreignColumns: [followups.tenantId, followups.id], name: 'recovery_actions_followup_fk' }),
  foreignKey({ columns: [t.tenantId, t.procedureId], foreignColumns: [procedures.tenantId, procedures.id], name: 'recovery_actions_procedure_fk' }),
  foreignKey({ columns: [t.actorUserId, t.tenantId], foreignColumns: [userTenantMemberships.userId, userTenantMemberships.tenantId], name: 'recovery_actions_actor_fk' }),
  foreignKey({ columns: [t.undoneByUserId, t.tenantId], foreignColumns: [userTenantMemberships.userId, userTenantMemberships.tenantId], name: 'recovery_actions_undoer_fk' }),
  uniqueIndex('recovery_actions_recovered_once').on(t.tenantId, t.itemKey, t.cycle).where(sql`${t.action} = 'recovered' and ${t.undoneAt} is null`),
  index('recovery_actions_item_idx').on(t.tenantId, t.itemKey, t.createdAt).where(sql`${t.undoneAt} is null`),
  index('recovery_actions_month_idx').on(t.tenantId, t.createdAt).where(sql`${t.action} = 'recovered' and ${t.undoneAt} is null`),
  index('recovery_actions_patient_idx').on(t.tenantId, t.patientId).where(sql`${t.patientId} is not null`),
  check('recovery_actions_action_valid', sql`${t.action} in ('contacted','recovered','dismissed')`),
  check('recovery_actions_value_valid', sql`(${t.action} = 'recovered' and ${t.valueCents} is not null and ${t.valueCents} > 0) or (${t.action} <> 'recovered' and ${t.valueCents} is null)`),
  check('recovery_actions_reference_valid', sql`(${t.type} = 'no_show_risk' and ${t.appointmentId} is not null and ${t.patientId} is not null) or (${t.type} = 'stale_quote' and ${t.opportunityId} is not null) or (${t.type} = 'overdue_return' and ${t.patientId} is not null and ${t.procedureId} is not null) or (${t.type} in ('open_balance', 'overdue_installment') and ${t.followupId} is not null and ${t.patientId} is not null)`),
  check('recovery_actions_undo_valid', sql`(${t.undoneAt} is null) = (${t.undoneByUserId} is null)`),
  index('recovery_actions_appointment_fk_idx').on(t.tenantId, t.appointmentId).where(sql`${t.appointmentId} is not null`),
  index('recovery_actions_followup_fk_idx').on(t.tenantId, t.followupId).where(sql`${t.followupId} is not null`),
  index('recovery_actions_opportunity_fk_idx').on(t.tenantId, t.opportunityId).where(sql`${t.opportunityId} is not null`),
]);

export type RelationalPlan = typeof plans.$inferSelect; export type RelationalPlanVersion = typeof planVersions.$inferSelect; export type RelationalAppointment = typeof appointments.$inferSelect; export type RelationalAppointmentItem = typeof appointmentItems.$inferSelect; export type RelationalAttendance = typeof attendances.$inferSelect;
