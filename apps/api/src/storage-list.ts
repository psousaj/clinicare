/**
 * O que há no bucket, de que tipo e de quem (`manage storage list`, ADR 0027). O tipo e o dono vêm da coluna do banco
 * que cita o objeto; sem citação, do caminho da chave. Só leitura: lista o bucket e consulta o banco por coluna, sem
 * baixar conteúdo. Não serve para decidir o que apagar: isso é do `storage orphans`, que também olha dentro dos JSON.
 */
import { inArray, sql, type SQL } from 'drizzle-orm';
import { authUsers, getDatabase, patients, tenants } from '@clinicare/db';
import { assertTenantId } from './clinic-closure';
import { readClinicSchema } from './clinic-data-map';
import { type FileKind, listObjects, parseObjectKey } from './storage';

type Owner = { tenantId: string | null; patientId: string | null; userId: string | null };
type Citation = Owner & { key: string; kind: FileKind | null };

/** `from` junta a linha que cita com a que diz o dono; `t` é sempre a tabela da coluna. */
const cite = (column: SQL, from: SQL, kind: FileKind | SQL | null, { tenant = sql`t.tenant_id`, patient = sql`null`, user = sql`null` } = {}) =>
  sql`select ${column} as key, ${typeof kind === 'string' ? sql.raw(`'${kind}'`) : kind ?? sql`null`} as kind, ${tenant} as "tenantId", ${patient} as "patientId", ${user} as "userId" from ${from} where ${column} is not null`;

const patientOfContract = (contractId: SQL) => sql`join followup_contracts fc on fc.tenant_id = t.tenant_id and fc.id = ${contractId}
  join followups f on f.tenant_id = fc.tenant_id and f.id = fc.followup_id`;
const patient = { patient: sql`f.patient_id` };
const ofDocument = (table: SQL) => sql`${table} t join applied_documents d on d.tenant_id = t.tenant_id and d.id = t.document_id
  ${patientOfContract(sql`d.followup_contract_id`)}`;
const ofParticipant = (table: SQL) => sql`${table} t join signature_participants sp on sp.tenant_id = t.tenant_id and sp.id = t.participant_id
  join signature_processes pr on pr.tenant_id = sp.tenant_id and pr.id = sp.process_id
  ${patientOfContract(sql`pr.followup_contract_id`)}`;
const ofFollowupContract = (table: SQL) => sql`${table} t ${patientOfContract(sql`t.followup_contract_id`)}`;
const followupContractRows = sql`followup_contracts t join followups f on f.tenant_id = t.tenant_id and f.id = t.followup_id`;
const template = (table: SQL, column: SQL) => cite(column, sql`${table} t`, 'modelos-de-contrato');

/**
 * Toda coluna que guarda chave do storage. A ordem é a precedência: o mesmo objeto é citado por várias, e a primeira diz
 * o que ele é. O que é da clínica vem antes, para um modelo copiado no contrato de um paciente não virar dele. `null` é
 * fila de limpeza: não diz o tipo, que sai do caminho. Coluna nova sem linha aqui falha no teste e para a listagem.
 */
export const LISTED_COLUMNS: Record<string, SQL> = {
  'tenants.logo_object_key': cite(sql`t.logo_object_key`, sql`tenants t`, 'logo', { tenant: sql`t.id` }),
  'user.photo_object_key': cite(sql`t.photo_object_key`, sql`"user" t`, 'foto', { tenant: sql`null::uuid`, user: sql`t.id` }),
  'clinic_site_photos.object_key': cite(sql`t.object_key`, sql`clinic_site_photos t`, 'site'),
  'contracts.draft_docx_object_key': template(sql`contracts`, sql`t.draft_docx_object_key`),
  'contract_versions.source_docx_object_key': template(sql`contract_versions`, sql`t.source_docx_object_key`),
  'contract_versions.source_object_key': template(sql`contract_versions`, sql`t.source_object_key`),
  'contract_versions.rendered_pdf_object_key': template(sql`contract_versions`, sql`t.rendered_pdf_object_key`),
  'plan_version_contracts.source_object_key': template(sql`plan_version_contracts`, sql`t.source_object_key`),
  'contract_version_pdf_upload_intents.object_key': template(sql`contract_version_pdf_upload_intents`, sql`t.object_key`),
  'followup_contracts.source_object_key': template(sql`followup_contracts`, sql`t.source_object_key`),
  'patient_attachments.object_key': cite(sql`t.object_key`, sql`patient_attachments t`, 'anexos', { patient: sql`t.patient_id` }),
  'attendance_photos.object_key': cite(sql`t.object_key`, sql`attendance_photos t join attendances a on a.tenant_id = t.tenant_id and a.id = t.attendance_id`, 'fotos-de-atendimento', { patient: sql`a.patient_id` }),
  'signature_operations.signature_image_object_key': cite(sql`t.signature_image_object_key`, ofParticipant(sql`signature_operations`), 'assinaturas', patient),
  'applied_document_revisions.object_key': cite(sql`t.object_key`, ofDocument(sql`applied_document_revisions`), sql`case when t.origin = 'initial' then 'contratos' else 'contratos-assinados' end`, patient),
  'signature_operations.candidate_object_key': cite(sql`t.candidate_object_key`, ofParticipant(sql`signature_operations`), 'contratos-assinados', patient),
  'signature_external_attempts.import_object_key': cite(sql`t.import_object_key`, ofParticipant(sql`signature_external_attempts`), 'contratos-assinados', patient),
  'signature_external_receipts.object_key': cite(sql`t.object_key`, sql`signature_external_receipts t
    join signature_external_attempts at on at.tenant_id = t.tenant_id and at.id = t.attempt_id
    join signature_participants sp on sp.tenant_id = at.tenant_id and sp.id = at.participant_id
    join signature_processes pr on pr.tenant_id = sp.tenant_id and pr.id = sp.process_id
    ${patientOfContract(sql`pr.followup_contract_id`)}`, 'contratos-assinados', patient),
  'signature_preview_candidates.object_key': cite(sql`t.object_key`, ofParticipant(sql`signature_preview_candidates`), 'contratos-assinados', patient),
  'followup_contracts.materialized_docx_object_key': cite(sql`t.materialized_docx_object_key`, followupContractRows, 'contratos', patient),
  'followup_contracts.rendered_pdf_object_key': cite(sql`t.rendered_pdf_object_key`, followupContractRows, 'contratos', patient),
  'applied_documents.original_object_key': cite(sql`t.original_object_key`, ofFollowupContract(sql`applied_documents`), 'contratos', patient),
  'applied_documents.object_key': cite(sql`t.object_key`, ofFollowupContract(sql`applied_documents`), 'contratos', patient),
  'pdf_upload_intents.object_key': cite(sql`t.object_key`, ofFollowupContract(sql`pdf_upload_intents`), 'contratos', patient),
  // O que foi baixado para assinar no GOV.BR é a própria revisão atual; só sobra para esta linha se ela sumiu.
  'signature_external_attempts.export_object_key': cite(sql`t.export_object_key`, ofParticipant(sql`signature_external_attempts`), 'contratos', patient),
  'document_cleanup_jobs.object_keys': cite(sql`item.key`, sql`document_cleanup_jobs t cross join lateral jsonb_array_elements_text(t.object_keys) as item(key)`, null),
  'signature_storage_cleanup_jobs.object_key': cite(sql`t.object_key`, sql`signature_storage_cleanup_jobs t`, null),
};

export type StorageRow = {
  key: string;
  size: number;
  lastModified: Date;
  kind: FileKind | null;
  /** `queued`: só a fila de limpeza cita. */
  cited: 'yes' | 'queued' | 'no';
  tenantId: string | null;
  clinic: string | null;
  patient: string | null;
  user: string | null;
};

/** Quem cita cada objeto, pela primeira coluna do mapa que o citar. */
export async function citations() {
  const database = getDatabase();
  const missing = (await readClinicSchema(database)).objectKeyColumns.map(({ table, column }) => `${table}.${column}`)
    .filter((column) => !Object.hasOwn(LISTED_COLUMNS, column));
  if (missing.length) throw Object.assign(new Error(`Coluna com arquivos sem tipo na listagem: ${missing.join(', ')}.`), { code: 'TABLE_UNCLASSIFIED' });
  const found = new Map<string, Citation>();
  for (const query of Object.values(LISTED_COLUMNS)) {
    for (const row of (await database.execute(query)).rows as Citation[]) if (!found.has(row.key)) found.set(row.key, row);
  }
  return found;
}

/** De quem é o objeto e o que ele é: quem o cita diz; sem citação (ou só na fila de limpeza), o caminho. */
export function ownerOf(key: string, citation?: Citation) {
  if (citation?.kind) return citation;
  const path = parseObjectKey(key);
  return { kind: path?.kind ?? null, tenantId: path?.tenantId ?? citation?.tenantId ?? null, patientId: path?.patientId ?? null, userId: path?.userId ?? null };
}

/** Os nomes de uma vez só, para os ids que aparecem. */
async function namesOf(ids: Array<string | null>, read: (ids: string[]) => Promise<Array<{ id: string; name: string }>>) {
  const wanted = [...new Set(ids.filter((id): id is string => !!id))];
  return new Map(wanted.length ? (await read(wanted)).map((row) => [row.id, row.name]) : []);
}

/** Com `tenantId`, só o que é da clínica: foto de perfil (é da pessoa) e arquivo sem dono conhecido ficam de fora. */
export async function listStorage(tenantId?: string) {
  if (tenantId !== undefined) assertTenantId(tenantId);
  const database = getDatabase();
  const cited = await citations();
  const found: Array<Omit<StorageRow, 'clinic' | 'patient' | 'user'> & Owner> = [];
  for await (const { key, size, lastModified } of listObjects()) {
    const row = cited.get(key);
    const owner = ownerOf(key, row);
    if (tenantId !== undefined && owner.tenantId !== tenantId.toLowerCase()) continue;
    found.push({
      key, size, lastModified, kind: owner.kind, cited: row ? (row.kind ? 'yes' : 'queued') : 'no',
      tenantId: owner.tenantId, patientId: owner.patientId, userId: owner.userId,
    });
  }
  const clinics = await namesOf(found.map((row) => row.tenantId), (ids) => database.select({ id: tenants.id, name: tenants.name }).from(tenants).where(inArray(tenants.id, ids)));
  const people = await namesOf(found.map((row) => row.patientId), (ids) => database.select({ id: patients.id, name: patients.fullName }).from(patients).where(inArray(patients.id, ids)));
  const users = await namesOf(found.map((row) => row.userId), (ids) => database.select({ id: authUsers.id, name: authUsers.name }).from(authUsers).where(inArray(authUsers.id, ids)));
  // Quem já não tem cadastro aparece pelo id.
  const named = (names: Map<string, string>, id: string | null) => (id ? names.get(id) ?? id : null);
  const rows: StorageRow[] = found.map(({ patientId, userId, ...row }) => ({
    ...row, clinic: named(clinics, row.tenantId), patient: named(people, patientId), user: named(users, userId),
  }));
  const sortKey = (row: StorageRow) => [row.clinic ?? '￿', row.patient ?? row.user ?? '', row.kind ?? '', row.lastModified.toISOString(), row.key].join('\u0000');
  rows.sort((a, b) => (sortKey(a) < sortKey(b) ? -1 : 1));
  return {
    rows,
    objects: rows.length,
    uncited: rows.filter((row) => row.cited === 'no').length,
    bytes: rows.reduce((total, row) => total + row.size, 0),
  };
}

/** Nome é texto digitado: sem caracteres de controle, para não bagunçar o terminal nem forjar uma linha. */
const clean = (value: string) => value.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ');
const MARKS = { yes: null, queued: 'na fila de limpeza', no: 'não citado' };

export function formatStorageRow(row: StorageRow) {
  const owner = row.patient ? `paciente: ${row.patient}` : row.user ? `usuário: ${row.user}` : '-';
  return [row.kind ?? 'desconhecido', row.clinic ?? '-', owner, `${row.lastModified.toISOString().slice(0, 16).replace('T', ' ')} UTC`, `${row.size} B`, row.key, MARKS[row.cited]]
    .filter((part) => part !== null).map((part) => clean(part!)).join(' | ');
}
