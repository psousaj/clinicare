/**
 * O que existe de uma clínica no banco (ADR 0027): toda tabela com `tenant_id`, o que o apagamento faz com ela e onde
 * ela sai na exportação. O resto (chaves estrangeiras e colunas que guardam chaves do storage) é lido do catálogo do
 * PostgreSQL, para não envelhecer. Tabela nova sem linha aqui falha no teste e não deixa a clínica ser apagada.
 */
import { sql } from 'drizzle-orm';
import { getDatabase } from '@clinicare/db';

export type ClinicTable = {
  /** `rows`: apagadas. `release`: o endereço publicado perde o dono e fica reservado. `keep`: sobrevive à clínica. */
  erase: 'rows' | 'release' | 'keep';
  /** Pasta do paciente, `clinica/`, as duas (cada uma com a sua parte) ou em nenhuma (controle interno). */
  export: 'patient' | 'clinic' | 'both' | 'none';
};

const table = (exported: ClinicTable['export'], erase: ClinicTable['erase'] = 'rows'): ClinicTable => ({ erase, export: exported });
const PATIENT = table('patient');
const CLINIC = table('clinic');
const BOTH = table('both');
/** Fila, intenção de envio ou cópia do que já sai por outro caminho. */
const INTERNAL = table('none');

export const CLINIC_TABLES: Record<string, ClinicTable> = {
  // Paciente e atendimento
  patients: PATIENT, patient_pending_operations: PATIENT, patient_problems: PATIENT, clinical_notes: PATIENT, patient_attachments: PATIENT,
  appointments: PATIENT, appointment_items: PATIENT, appointment_confirmations: PATIENT, whatsapp_deliveries: PATIENT, whatsapp_contract_deliveries: PATIENT,
  attendances: PATIENT, attendance_photos: PATIENT, attendance_applications: PATIENT,
  applied_anamneses: PATIENT, applied_anamnesis_notes: PATIENT,
  followups: PATIENT, followup_items: PATIENT, followup_installments: PATIENT, followup_contracts: PATIENT, followup_snapshots: INTERNAL,
  payments: PATIENT, payment_relations: PATIENT,
  // Documentos e assinaturas: o que é do paciente sai com ele; o representante e os resumos das revisões, na clínica.
  applied_documents: BOTH, applied_document_revisions: BOTH,
  signature_processes: BOTH, signature_participants: BOTH, signature_revisions: BOTH, signature_events: BOTH, signature_tokens: PATIENT,
  signature_evidence: BOTH, signature_operations: BOTH, signature_external_attempts: BOTH, signature_external_receipts: BOTH,
  signature_preview_candidates: PATIENT,
  // Funil e radar: com paciente, na pasta dele; sem paciente, na clínica.
  crm_opportunities: BOTH, crm_opportunity_events: BOTH, quotes: BOTH, recovery_actions: BOTH, public_consents: BOTH,
  // Catálogo
  procedures: CLINIC, procedure_versions: CLINIC, anamneses: CLINIC, anamnesis_versions: CLINIC, anamnesis_procedures: CLINIC,
  combos: CLINIC, combo_items: CLINIC, combo_anamneses: CLINIC, contracts: CLINIC, contract_versions: CLINIC,
  plans: CLINIC, plan_versions: CLINIC, plan_version_items: CLINIC, plan_version_contracts: CLINIC, plan_version_anamneses: CLINIC,
  events: CLINIC, event_items: CLINIC, event_contracts: CLINIC, event_anamneses: CLINIC, application_products: CLINIC,
  // Equipe, operação e site
  user_tenant_memberships: CLINIC, professionals: CLINIC, clinic_invitations: CLINIC, clinic_audit_log: CLINIC,
  clinic_expenses: CLINIC, professional_commissions: CLINIC, schedule_blocks: CLINIC,
  clinic_message_templates: CLINIC, clinic_pix_settings: CLINIC,
  clinic_sites: CLINIC, clinic_site_photos: CLINIC, clinic_site_services: CLINIC, clinic_site_slugs: table('clinic', 'release'),
  // Assinatura do SaaS
  clinic_subscriptions: CLINIC, saas_subscription_events: CLINIC, saas_plan_requests: CLINIC, clinic_entitlements: CLINIC,
  platform_admin_audit_log: INTERNAL,
  // Medição do bucket para o painel: totais derivados, refeitos pela API. Não é registro da clínica para exportar.
  clinic_storage_usage: INTERNAL,
  // Segredo e estado da sessão no WuzAPI; o encerramento desconecta e apaga (ADR 0028).
  clinic_whatsapp: INTERNAL,
  // Filas
  contract_version_pdf_upload_intents: INTERNAL, pdf_upload_intents: INTERNAL, document_cleanup_jobs: INTERNAL, signature_storage_cleanup_jobs: INTERNAL,
  clinic_closures: table('none', 'keep'),
};

/** Ciclos que o apagamento desfaz antes, anulando a coluna. */
const CYCLES_BROKEN_BY_HAND = new Set(['applied_documents.current_revision_id']);

type Executor = Pick<ReturnType<typeof getDatabase>, 'execute'>;
export type ForeignKey = { table: string; columns: string[]; references: string };
export type ObjectKeyColumn = { table: string; column: string; list: boolean };
export type ClinicSchema = { tables: string[]; tenantTables: string[]; foreignKeys: ForeignKey[]; objectKeyColumns: ObjectKeyColumn[] };

const failure = (code: 'TABLE_UNCLASSIFIED' | 'FK_CYCLE', message: string) => Object.assign(new Error(message), { code });

export async function readClinicSchema(executor: Executor = getDatabase()): Promise<ClinicSchema> {
  const columns = (await executor.execute(sql`
    select c.table_name as "table", c.column_name as "column", c.data_type as "type" from information_schema.columns c
    join information_schema.tables t using (table_schema, table_name)
    where c.table_schema = current_schema() and t.table_type = 'BASE TABLE'
  `)).rows as Array<{ table: string; column: string; type: string }>;
  const foreignKeys = (await executor.execute(sql`
    select child.relname as "table", parent.relname as "references",
      array(select a.attname::text from unnest(c.conkey) with ordinality k(attnum, position)
        join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.attnum order by k.position) as "columns"
    from pg_constraint c
    join pg_class child on child.oid = c.conrelid
    join pg_class parent on parent.oid = c.confrelid
    where c.contype = 'f' and child.relnamespace = current_schema()::regnamespace
    order by 1, 2
  `)).rows as ForeignKey[];
  return {
    tables: [...new Set(columns.map((row) => row.table))].sort(),
    tenantTables: columns.filter((row) => row.column === 'tenant_id').map((row) => row.table).sort(),
    foreignKeys,
    objectKeyColumns: columns.filter((row) => /object_keys?$/.test(row.column))
      .map((row) => ({ table: row.table, column: row.column, list: row.type === 'jsonb' })),
  };
}

/**
 * O que o mapa não cobre: tabela com `tenant_id` sem linha, tabela sem `tenant_id` que aponta para uma da clínica, e
 * linha do mapa sem tabela. Vazio quando está tudo classificado.
 */
export function unclassifiedTables(schema: ClinicSchema): string[] {
  const listed = (name: string) => Object.hasOwn(CLINIC_TABLES, name);
  const found = new Set<string>();
  for (const name of schema.tenantTables) if (!listed(name)) found.add(name);
  for (const key of schema.foreignKeys) {
    if (!schema.tenantTables.includes(key.table) && (key.references === 'tenants' || listed(key.references))) found.add(key.table);
  }
  for (const name of Object.keys(CLINIC_TABLES)) if (!schema.tenantTables.includes(name)) found.add(name);
  return [...found].sort();
}

export function assertClassified(schema: ClinicSchema) {
  const missing = unclassifiedTables(schema);
  if (missing.length) throw failure('TABLE_UNCLASSIFIED', `Tabelas sem classificação para o encerramento: ${missing.join(', ')}.`);
}

/** As tabelas a apagar (ou soltar), de quem aponta para quem é apontado. */
export function eraseOrder(schema: ClinicSchema): string[] {
  assertClassified(schema);
  const pending = new Set(Object.keys(CLINIC_TABLES).filter((name) => CLINIC_TABLES[name]!.erase !== 'keep'));
  const edges = schema.foreignKeys.filter((key) => key.table !== key.references && pending.has(key.table) && pending.has(key.references)
    && !key.columns.some((column) => CYCLES_BROKEN_BY_HAND.has(`${key.table}.${column}`)));
  const order: string[] = [];
  while (pending.size) {
    // Só sai a tabela para a qual nenhuma das que faltam aponta.
    const free = [...pending].filter((name) => !edges.some((key) => key.references === name && pending.has(key.table))).sort();
    if (!free.length) throw failure('FK_CYCLE', `Ciclo de chaves estrangeiras entre: ${[...pending].sort().join(', ')}.`);
    for (const name of free) {
      pending.delete(name);
      order.push(name);
    }
  }
  return order;
}

/**
 * Toda chave do storage que os registros da clínica citam, mais a logo e as fotos das pessoas informadas (as que só
 * pertencem a ela). Só leitura.
 */
export async function objectKeysOf(executor: Executor, tenantId: string, schema: ClinicSchema, userIds: string[] = []): Promise<Set<string>> {
  const keys = new Set<string>();
  const add = async (query: ReturnType<typeof sql>) => {
    for (const { key } of (await executor.execute(query)).rows as Array<{ key: string | null }>) if (key) keys.add(key);
  };
  for (const { table: name, column, list } of schema.objectKeyColumns) {
    if (name === 'tenants') await add(sql`select ${sql.identifier(column)} as key from tenants where id = ${tenantId}`);
    else if (name === 'user') {
      if (userIds.length) await add(sql`select ${sql.identifier(column)} as key from "user" where id in (${sql.join(userIds.map((id) => sql`${id}`), sql`, `)})`);
    } else if (!Object.hasOwn(CLINIC_TABLES, name)) throw failure('TABLE_UNCLASSIFIED', `Tabela com arquivos sem classificação: ${name}.`);
    else if (list) await add(sql`select jsonb_array_elements_text(${sql.identifier(column)}) as key from ${sql.identifier(name)} where tenant_id = ${tenantId}`);
    else await add(sql`select ${sql.identifier(column)} as key from ${sql.identifier(name)} where tenant_id = ${tenantId}`);
  }
  return keys;
}
