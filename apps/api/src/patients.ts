import { and, asc, desc, eq, ilike, isNotNull, isNull, or, sql, type Column } from 'drizzle-orm';
import { normalizeWhatsappPhone } from '@clinicare/config/whatsapp';
import {
  appliedAnamneses,
  appointments,
  attendances,
  buildPatientAad,
  decryptValue,
  encryptValue,
  followupContracts,
  followups,
  getDatabase,
  normalizeCpf,
  normalizeEmail,
  normalizePhone,
  patients,
  tenants,
  SEARCH_HMAC_KEY_VERSION,
  searchHmac,
  type RelationalPatient as PatientRow,
} from '@clinicare/db';
import { applyPatientPhoneChange } from './signature-phone';

export const DEFAULT_TENANT_ID = '00000000-0000-0000-0000-000000000001';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export function isUuid(value: string): boolean { return UUID.test(value); }

type Transaction = Parameters<Parameters<ReturnType<typeof getDatabase>['transaction']>[0]>[0];

/**
 * Toda escrita sobre um paciente começa por aqui: trava a linha até o fim da transação, para arquivar ou apagar
 * não correr junto. Chame antes de gravar qualquer linha que aponte para o paciente: a FK já o trava de leve,
 * e subir essa trava depois pode dar deadlock entre duas escritas.
 */
export async function requireActivePatient(tx: Transaction, tenantId: string, patientId: string): Promise<PatientRow> {
  const [patient] = isUuid(patientId)
    ? await tx.select().from(patients).where(and(eq(patients.tenantId, tenantId), eq(patients.id, patientId))).for('update')
    : [];
  if (!patient) throw Object.assign(new Error('Paciente não encontrado.'), { status: 404 });
  if (patient.deletedAt) throw Object.assign(new Error('Este paciente está arquivado.'), { status: 409, code: 'PATIENT_ARCHIVED' });
  return patient;
}

/**
 * `requireActivePatient` para quem só tem o id de um registro do paciente. Registro que não é da clínica passa: quem
 * chama responde o seu próprio 404. Mesma regra de ordem: antes de travar ou gravar o registro.
 */
export async function requireActiveOwner(
  tx: Transaction, tenantId: string, source: typeof followups | typeof appointments | typeof attendances | typeof appliedAnamneses, id: string,
) {
  const [row] = isUuid(id) ? await tx.select({ patientId: source.patientId }).from(source).where(and(eq(source.tenantId, tenantId), eq(source.id, id))) : [];
  if (row) await requireActivePatient(tx, tenantId, row.patientId);
}

/** O mesmo, a partir do contrato de um acompanhamento. */
export async function requireActiveContractOwner(tx: Transaction, tenantId: string, followupContractId: string) {
  const [row] = isUuid(followupContractId)
    ? await tx.select({ followupId: followupContracts.followupId }).from(followupContracts)
      .where(and(eq(followupContracts.tenantId, tenantId), eq(followupContracts.id, followupContractId)))
    : [];
  if (row) await requireActiveOwner(tx, tenantId, followups, row.followupId);
}

/** Para as listas que leem outra tabela: deixa de fora o que é de paciente arquivado. Linha sem paciente fica. */
export const notOfArchivedPatient = (tenantId: string, patientId: Column) => sql`not exists (select 1 from patients archived
  where archived.tenant_id = ${tenantId} and archived.id = ${patientId} and archived.deleted_at is not null)`;

export type PatientInput = { fullName?: unknown; email?: unknown; phone?: unknown; cpf?: unknown; birthDate?: unknown; notes?: unknown; rg?: unknown; address?: unknown; maritalStatus?: unknown; profession?: unknown };

export const MARITAL_STATUSES = ['single', 'married', 'stable_union', 'separated', 'divorced', 'widowed'] as const;
export type MaritalStatus = (typeof MARITAL_STATUSES)[number];

/** Textos de uma linha do cadastro, todos opcionais: o que se vê na mensagem e o tamanho máximo. */
const TEXT_FIELDS = { rg: ['RG', 30], address: ['Endereço', 200], profession: ['Profissão', 80] } as const;
type TextField = keyof typeof TEXT_FIELDS;
// Quebras de linha e espaços repetidos viram um espaço: o valor entra no meio de uma frase do contrato.
const oneLine = (value: unknown) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() || null : null);

/** O nome da coluna de cada campo cifrado; é também o que entra no AAD. */
const PROTECTED_COLUMNS = { email: 'email', phone: 'phone', cpf: 'cpf', notes: 'notes', rg: 'rg', address: 'address', maritalStatus: 'marital_status', profession: 'profession' } as const;
type ProtectedField = keyof typeof PROTECTED_COLUMNS;
const PROTECTED_FIELDS = Object.keys(PROTECTED_COLUMNS) as ProtectedField[];
const SEARCHABLE = ['email', 'phone', 'cpf'] as const;

function encrypted(row: PatientRow, field: ProtectedField): string | null {
  const value = row[`${field}Ciphertext` as keyof PatientRow] as string | null;
  if (!value) return null;
  const nonce = row[`${field}Nonce` as keyof PatientRow] as string | null;
  const keyVersion = row[`${field}KeyVersion` as keyof PatientRow] as number | null;
  if (!nonce || !keyVersion) throw new Error(`Invalid encrypted patient ${field} value.`);
  return decryptValue({ ciphertext: value, nonce, keyVersion }, buildPatientAad(row.tenantId, row.id, PROTECTED_COLUMNS[field], keyVersion));
}

/** Os dados protegidos do cadastro em claro, para quem os usa fora da resposta, como o contrato. */
export function patientIdentity(row: PatientRow) {
  return {
    email: encrypted(row, 'email'),
    phone: encrypted(row, 'phone'),
    cpf: encrypted(row, 'cpf'),
    rg: encrypted(row, 'rg'),
    address: encrypted(row, 'address'),
    maritalStatus: encrypted(row, 'maritalStatus') as MaritalStatus | null,
    profession: encrypted(row, 'profession'),
  };
}

// `includeNotes: false` é para quem não tem dado clínico: a resposta sai sem o campo, que nem é decifrado.
export function patientResponse(row: PatientRow, actorId?: string | null, includeNotes = true) {
  const canDecrypt = Boolean(actorId);
  return {
    _id: row.id,
    id: row.id,
    fullName: row.fullName,
    // Protected fields are deliberately null without the transitional actor context.
    email: canDecrypt ? encrypted(row, 'email') : null,
    phone: canDecrypt ? encrypted(row, 'phone') : null,
    cpf: canDecrypt ? encrypted(row, 'cpf') : null,
    rg: canDecrypt ? encrypted(row, 'rg') : null,
    address: canDecrypt ? encrypted(row, 'address') : null,
    maritalStatus: canDecrypt ? encrypted(row, 'maritalStatus') as MaritalStatus | null : null,
    profession: canDecrypt ? encrypted(row, 'profession') : null,
    ...(includeNotes ? { notes: canDecrypt ? encrypted(row, 'notes') : null } : {}),
    birthDate: row.birthDate,
    active: !row.deletedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

const invalidField = (message: string) => Object.assign(new Error(message), { status: 400 });

export function validatePatientInput(input: PatientInput, partial = false) {
  if (!partial && (typeof input.fullName !== 'string' || input.fullName.trim().length < 2)) throw new Error('Nome completo é obrigatório.');
  if (input.birthDate != null && (typeof input.birthDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(input.birthDate) || Number.isNaN(new Date(`${input.birthDate}T00:00:00Z`).getTime()) || new Date(`${input.birthDate}T00:00:00Z`).toISOString().slice(0, 10) !== input.birthDate)) throw new Error('Data de nascimento inválida.');
  if (partial && input.fullName !== undefined && (typeof input.fullName !== 'string' || input.fullName.trim().length < 2)) throw new Error('Nome completo é obrigatório.');
  if (input.email != null && (typeof input.email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizeEmail(input.email) ?? ''))) throw new Error('E-mail inválido.');
  if (input.phone != null && typeof input.phone !== 'string') throw new Error('Telefone inválido.');
  if (input.cpf != null) normalizeCpf(input.cpf);
  if (input.notes != null && typeof input.notes !== 'string') throw new Error('Notas inválidas.');
  for (const [field, [label, max]] of Object.entries(TEXT_FIELDS)) {
    const value = input[field as TextField];
    if (value == null) continue;
    if (typeof value !== 'string') throw invalidField(`${label}: valor inválido.`);
    if ((oneLine(value)?.length ?? 0) > max) throw invalidField(`${label}: use até ${max} caracteres.`);
  }
  if (input.maritalStatus != null && input.maritalStatus !== '' && !(MARITAL_STATUSES as readonly unknown[]).includes(input.maritalStatus)) throw invalidField('Estado civil inválido.');
}

const normalizedValue = (input: PatientInput, field: ProtectedField): string | null => {
  if (field === 'email') return normalizeEmail(input.email);
  if (field === 'phone') return normalizePhone(input.phone);
  if (field === 'cpf') return normalizeCpf(input.cpf);
  if (field === 'notes') return typeof input.notes === 'string' && input.notes.trim() ? input.notes.trim() : null;
  return oneLine(input[field]);
};

function encryptedColumns(tenantId: string, id: string, input: PatientInput, fields: ProtectedField[] = PROTECTED_FIELDS) {
  const result: Record<string, unknown> = {};
  for (const field of fields) {
    const value = normalizedValue(input, field);
    const encryptedValue = value == null ? null : encryptValue(value, buildPatientAad(tenantId, id, PROTECTED_COLUMNS[field]));
    result[`${field}Ciphertext`] = encryptedValue?.ciphertext ?? null;
    result[`${field}Nonce`] = encryptedValue?.nonce ?? null;
    result[`${field}KeyVersion`] = encryptedValue?.keyVersion ?? null;
    if ((SEARCHABLE as readonly string[]).includes(field)) {
      result[`${field}SearchHash`] = value == null ? null : searchHmac(tenantId, field as (typeof SEARCHABLE)[number], value);
      result[`${field}SearchKeyVersion`] = value == null ? null : SEARCH_HMAC_KEY_VERSION;
    }
  }
  return result;
}

/** O banco ou a transação de quem chama. */
type PatientExecutor = Pick<ReturnType<typeof getDatabase>, 'select' | 'insert'>;

async function ensureTenant(tenantId: string, executor: PatientExecutor = getDatabase()) {
  const [tenant] = await executor.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, tenantId));
  if (!tenant) throw new Error('Tenant não encontrado.');
}

/** `archived` troca a lista pela dos arquivados; quem chama confere `patients.remove`. */
export async function listPatients(tenantId: string, query?: string, actorId?: string | null, includeNotes = true, archived = false) {
  const database = getDatabase();
  await ensureTenant(tenantId);
  const conditions = [eq(patients.tenantId, tenantId), archived ? isNotNull(patients.deletedAt) : isNull(patients.deletedAt)];
  const value = query?.trim();
  if (value) {
    const sensitive = [] as ReturnType<typeof eq>[];
    const email = normalizeEmail(value); if (email) sensitive.push(eq(patients.emailSearchHash, searchHmac(tenantId, 'email', email)));
    const phone = normalizePhone(value); if (phone) sensitive.push(eq(patients.phoneSearchHash, searchHmac(tenantId, 'phone', phone)));
    if (/^\d{11}$/.test(phone ?? '')) sensitive.push(eq(patients.cpfSearchHash, searchHmac(tenantId, 'cpf', phone!)));
    const search = [ilike(patients.fullName, `%${value}%`), ...sensitive];
    conditions.push(or(...search)!);
  }
  const rows = await database.select().from(patients).where(and(...conditions)).orderBy(desc(patients.createdAt));
  return rows.map((row) => patientResponse(row, actorId, includeNotes));
}

export async function getPatient(tenantId: string, id: string, actorId?: string | null, includeNotes = true, includeArchived = false) {
  if (!isUuid(id)) return null;
  const [row] = await getDatabase().select().from(patients)
    .where(and(eq(patients.tenantId, tenantId), eq(patients.id, id), includeArchived ? undefined : isNull(patients.deletedAt)));
  return row ? patientResponse(row, actorId, includeNotes) : null;
}

// Quem não vê as notas também não as grava: o que vier no corpo é ignorado e o valor existente fica intacto.
const withoutNotes = ({ notes: _notes, ...input }: PatientInput): PatientInput => input;

/** As formas em que o mesmo número pode ter sido gravado: a digitada e, sendo brasileiro válido, com e sem o 55. */
function phoneForms(value: unknown): string[] {
  const phone = normalizePhone(value);
  if (!phone) return [];
  const brazilian = normalizeWhatsappPhone(value as string);
  return brazilian ? [phone, brazilian, brazilian.slice(2)] : [phone];
}

/**
 * Cadastros da clínica com o mesmo telefone, e-mail ou CPF, pelos mesmos índices de busca exata da listagem.
 * Só a conversão do CRM usa: o telefone casa também com ou sem o código do país, sem mudar o que está gravado.
 * Inclui os desativados (`deletedAt`): quem chama decide o que fazer com eles.
 */
export async function findPatientsByContact(executor: PatientExecutor, tenantId: string, contact: { phones?: unknown[]; email?: unknown; cpf?: unknown }) {
  const email = normalizeEmail(contact.email), cpf = normalizeCpf(contact.cpf);
  const phones = (contact.phones ?? []).flatMap(phoneForms);
  const matches = [
    ...[...new Set(phones)].map((phone) => eq(patients.phoneSearchHash, searchHmac(tenantId, 'phone', phone))),
    ...(email ? [eq(patients.emailSearchHash, searchHmac(tenantId, 'email', email))] : []),
    ...(cpf ? [eq(patients.cpfSearchHash, searchHmac(tenantId, 'cpf', cpf))] : []),
  ];
  if (!matches.length) return [];
  return executor.select({ id: patients.id, fullName: patients.fullName, deletedAt: patients.deletedAt }).from(patients)
    .where(and(eq(patients.tenantId, tenantId), or(...matches))).orderBy(asc(patients.fullName), asc(patients.id));
}

export async function createPatient(tenantId: string, body: PatientInput, actorId?: string | null, includeNotes = true, executor: PatientExecutor = getDatabase()) {
  const input = includeNotes ? body : withoutNotes(body);
  validatePatientInput(input);
  await ensureTenant(tenantId, executor);
  const id = crypto.randomUUID();
  const [row] = await executor.insert(patients).values({ tenantId, id, fullName: (input.fullName as string).trim(), birthDate: input.birthDate as string | null ?? null, ...encryptedColumns(tenantId, id, input) }).returning();
  return patientResponse(row, actorId, includeNotes);
}

export async function updatePatient(tenantId: string, id: string, body: PatientInput, actorId?: string | null, includeNotes = true) {
  if (!isUuid(id)) return null;
  const input = includeNotes ? body : withoutNotes(body);
  validatePatientInput(input, true);
  const values: Record<string, unknown> = { updatedAt: new Date() };
  if (input.fullName !== undefined) values.fullName = (input.fullName as string).trim();
  if (input.birthDate !== undefined) values.birthDate = input.birthDate as string | null;

  // Only encrypt fields explicitly present in a patch. This avoids decrypting
  // existing protected values merely to update an unrelated public field.
  const protectedFields = PROTECTED_FIELDS.filter((field) => input[field] !== undefined);
  if (protectedFields.length) Object.assign(values, encryptedColumns(tenantId, id, input, protectedFields));

  const { row, revokedContractLinks } = await getDatabase().transaction(async (tx) => {
    const previous = await requireActivePatient(tx, tenantId, id);
    const [updated] = await tx.update(patients).set(values).where(and(eq(patients.tenantId, tenantId), eq(patients.id, id))).returning();
    // Telefone que muda revoga os links de assinatura pendentes (ADR 0029).
    const revokedContractLinks = input.phone === undefined ? 0 : await applyPatientPhoneChange(tx, {
      tenantId, patientId: id, previous: encrypted(previous, 'phone'), next: normalizedValue(input, 'phone'), userId: actorId ?? undefined,
    });
    return { row: updated!, revokedContractLinks };
  });
  return { ...patientResponse(row, actorId, includeNotes), revokedContractLinks };
}
