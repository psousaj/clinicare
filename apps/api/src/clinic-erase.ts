/**
 * Apagamento definitivo de uma clínica (ADR 0027). A ordem é: conferir, confirmar, desconectar o WhatsApp,
 * marcar, storage da clínica, banco,
 * storage das contas que saíram, recibo. Nada é escrito antes da confirmação; a marca (`erase_started_at`) não se desfaz;
 * o banco sai numa transação só. Se o storage da clínica ou o banco falhar, o banco continua inteiro e repetir o comando,
 * com nova confirmação, conclui. Depois do banco, o que o storage não apagar vai listado no recibo.
 */
import { createHash } from 'node:crypto';
import { and, eq, isNull, sql, type SQL } from 'drizzle-orm';
import { authAccounts, authSessions, authUsers, authVerifications, clinicClosures, getDatabase, getDatabasePool, tenants } from '@clinicare/db';
import { assertTenantId, ClosureError, clinicPeople, closureBlockers, disconnectWhatsappOrStop, lockClosure, notClosed, notFound, operatorId } from './clinic-closure';
import { CLINIC_TABLES, eraseOrder, objectKeysOf, readClinicSchema, type ClinicSchema } from './clinic-data-map';
import { logger } from './logger';
import { deleteObject, listObjects, objectKeyPrefix, parseObjectKey } from './storage';
import { scanBucket } from './storage-orphans';

type Database = ReturnType<typeof getDatabase>;
type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];

export type ErasePreview = {
  tenantId: string;
  clinicName: string;
  /** Uma tentativa anterior já marcou o apagamento e não terminou. */
  resuming: boolean;
  closedAt: Date;
  deliveredAt: Date | null;
  deliveryReference: string | null;
  missingFiles: number;
  rows: Record<string, number>;
  users: number;
  objects: number;
};
/** O que o operador digitou. No comando vem sempre do terminal; só os testes passam outra coisa. */
export type EraseConfirm = (preview: ErasePreview) => Promise<{ clinicName: string; word: string }>;

export const ERASE_WORD = 'APAGAR';
const BLOCKERS = {
  GRACE_PERIOD: 'a carência não venceu',
  EXPORT_REQUIRED: 'falta exportar os dados',
  DELIVERY_REQUIRED: 'falta a confirmação de entrega',
  EXPORT_HAS_GAPS: 'a exportação tem arquivos faltando (para apagar assim mesmo, use --accept-missing-files)',
};
/** Saem junto com a conta, pela própria chave estrangeira; não prendem ninguém. */
const PARTS_OF_USER = new Set(['session', 'account']);
/** Quantos objetos o storage apaga de cada vez. */
const STORAGE_BATCH = 10;

const idList = (ids: string[]) => sql`(select jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb))`;
const rowsOf = async <Row>(tx: Transaction, query: SQL) => (await tx.execute(query)).rows as Row[];

/**
 * As contas que só existem para esta clínica: citadas por ela em alguma chave estrangeira para `user` e por nenhuma
 * linha de fora (outro vínculo, auditoria ou convite de outra clínica). As chaves vêm do catálogo do PostgreSQL.
 */
async function exclusiveUsers(tx: Transaction, tenantId: string, schema: ClinicSchema): Promise<string[]> {
  const citations = schema.foreignKeys.filter((key) => key.references === 'user' && !PARTS_OF_USER.has(key.table));
  const own = citations.filter((key) => schema.tenantTables.includes(key.table))
    .map((key) => sql`select ${sql.identifier(key.columns[0]!)} as id from ${sql.identifier(key.table)} where tenant_id = ${tenantId} and ${sql.identifier(key.columns[0]!)} is not null`);
  if (!own.length) return [];
  const elsewhere = citations.map((key) => sql`not exists (select 1 from ${sql.identifier(key.table)} other where other.${sql.identifier(key.columns[0]!)} = cited.id ${
    schema.tenantTables.includes(key.table) ? sql`and other.tenant_id <> ${tenantId}` : sql``})`);
  return (await rowsOf<{ id: string }>(tx, sql`select cited.id from (${sql.join(own, sql` union `)}) cited where ${sql.join(elsewhere, sql` and `)} order by 1`)).map((row) => row.id);
}

/**
 * Os arquivos da clínica: os citados pelas linhas dela e tudo o que está no prefixo dela. O prefixo nunca é vazio: o id
 * já foi conferido como UUID.
 */
async function clinicKeys(tx: Transaction, tenantId: string, schema: ClinicSchema) {
  const keys = await objectKeysOf(tx, tenantId, schema);
  for await (const object of listObjects(objectKeyPrefix({ tenantId }))) keys.add(object.key);
  return keys;
}

/** Os arquivos das contas informadas: a foto de cada uma e o que ela enviou. Só saem depois da própria conta. */
async function accountKeys(tx: Transaction, schema: ClinicSchema, users: string[]) {
  const keys = new Set<string>();
  if (!users.length) return keys;
  for (const { column } of schema.objectKeyColumns.filter(({ table }) => table === 'user')) {
    for (const { key } of await rowsOf<{ key: string | null }>(tx, sql`select ${sql.identifier(column)} as key from "user" where id in ${idList(users)}`)) if (key) keys.add(key);
  }
  for (const userId of users) {
    for await (const object of listObjects(objectKeyPrefix({ userId }))) keys.add(object.key);
  }
  return keys;
}

/** Recusa se qualquer um dos arquivos for citado por outra clínica, pelo cadastro dela ou por uma conta que fica. */
async function assertNotShared(tx: Transaction, tenantId: string, schema: ClinicSchema, users: string[], keys: Set<string>) {
  if (!keys.size) return;
  const wanted = idList([...keys]);
  const shared: string[] = [];
  for (const { table, column, list } of schema.objectKeyColumns) {
    const outside = table === 'tenants' ? sql`id <> ${tenantId}`
      : table === 'user' ? sql`id not in ${idList(users)}`
      : sql`tenant_id <> ${tenantId}`;
    const cites = list
      ? sql`exists (select 1 from jsonb_array_elements_text(${sql.identifier(column)}) item where item in ${wanted})`
      : sql`${sql.identifier(column)} in ${wanted}`;
    if ((await rowsOf(tx, sql`select 1 from ${sql.identifier(table)} where ${outside} and ${cites} limit 1`)).length) shared.push(`${table}.${column}`);
  }
  if (shared.length) throw new ClosureError('OBJECT_SHARED', `Há arquivo desta clínica citado fora dela (em ${shared.join(', ')}). Nada foi apagado.`);
}

/** As condições para apagar, com a clínica e o encerramento travados. */
async function assertErasable(tx: Transaction, tenantId: string, acceptMissingFiles: boolean, now: Date) {
  const { clinic, closure } = await lockClosure(tx, tenantId);
  if (!clinic) {
    if (closure?.erasedAt) throw new ClosureError('TENANT_NOT_FOUND', `Clínica não encontrada: foi apagada em ${closure.erasedAt.toISOString()}.`);
    throw notFound();
  }
  if (!closure) throw notClosed();
  if (clinic.active) throw new ClosureError('CLINIC_ACTIVE', 'A clínica está desbloqueada. Apagar só vale com ela bloqueada.');
  const blockers = closureBlockers(closure, await clinicPeople(tx, tenantId), now).filter((blocker) => !(acceptMissingFiles && blocker === 'EXPORT_HAS_GAPS'));
  if (blockers.length) throw new ClosureError(blockers[0]!, `Ainda não dá para apagar: ${blockers.map((blocker) => BLOCKERS[blocker]).join('; ')}.`);
  return { clinic, closure };
}

/** Tudo o que se confere antes de tocar em alguma coisa. Não escreve. */
async function inspect(tx: Transaction, tenantId: string, acceptMissingFiles: boolean, now: Date) {
  const { clinic, closure } = await assertErasable(tx, tenantId, acceptMissingFiles, now);
  const schema = await readClinicSchema(tx);
  // Tabela desconhecida ou ciclo novo param aqui.
  const order = eraseOrder(schema);
  const users = await exclusiveUsers(tx, tenantId, schema);
  const accounts = await accountKeys(tx, schema, users);
  const own = await clinicKeys(tx, tenantId, schema);
  const keys = new Set([...own, ...accounts]);
  await assertNotShared(tx, tenantId, schema, users, keys);
  // O que é de conta fica: quem decide quais contas saem é a transação final.
  const beforeAccounts = new Set([...own].filter((key) => !accounts.has(key) && !parseObjectKey(key)?.userId));
  const rows: Record<string, number> = {};
  for (const table of order) {
    const [{ total }] = await rowsOf<{ total: number }>(tx, sql`select count(*)::int as total from ${sql.identifier(table)} where tenant_id = ${tenantId}`) as [{ total: number }];
    if (total) rows[table] = total;
  }
  const preview: ErasePreview = {
    tenantId, clinicName: clinic.name, resuming: !!closure.eraseStartedAt, closedAt: closure.closedAt, deliveredAt: closure.deliveredAt,
    deliveryReference: closure.deliveryReference, missingFiles: closure.exportMissingFiles?.length ?? 0, rows, users: users.length, objects: keys.size,
  };
  return { closure, beforeAccounts, preview };
}

/** Só segue com tudo apagado e o prefixo vazio. Objeto que já não existe conta como apagado. */
async function eraseObjects(tenantId: string, keys: Set<string>) {
  const incomplete = (detail: string) => new ClosureError('STORAGE_INCOMPLETE', `O storage não apagou tudo (${detail}). O banco está intacto: repita o comando.`);
  const list = [...keys];
  for (let start = 0; start < list.length; start += STORAGE_BATCH) {
    const results = await Promise.allSettled(list.slice(start, start + STORAGE_BATCH).map((key) => deleteObject(key)));
    const failed = results.filter((result) => result.status === 'rejected');
    if (failed.length) {
      const reason = failed[0]!.reason;
      logger.error('clinic_erase.storage_failed', { tenantId, errorName: reason instanceof Error ? reason.name : 'UnknownError' });
      throw incomplete(`${list.length - start} ainda por apagar`);
    }
  }
  for await (const _ of listObjects(objectKeyPrefix({ tenantId }))) throw incomplete('ainda há objeto no prefixo da clínica');
}

/** As chaves dos contadores de e-mail que dá para refazer: as das contas que saem e a dos convites da clínica. */
const verificationKeys = (tenantId: string, emails: string[]) => [
  `clinic-invitation-tenant:${tenantId}`,
  ...emails.flatMap((email) => {
    const hash = createHash('sha256').update(email.trim().toLowerCase()).digest('hex');
    return ['verification-resend', 'verification-signup', 'verification-email-change'].map((kind) => `${kind}:${hash}`);
  }),
];

async function eraseRows(tx: Transaction, tenantId: string) {
  const schema = await readClinicSchema(tx);
  const order = eraseOrder(schema);
  // Trava as contas antes de decidir quais saem: um vínculo novo espera e a decisão vale até o fim.
  const candidates = await exclusiveUsers(tx, tenantId, schema);
  await tx.execute(sql`select id from "user" where id in ${idList(candidates)} for update`);
  const users = await exclusiveUsers(tx, tenantId, schema);
  const emails = (await rowsOf<{ email: string }>(tx, sql`select email from "user" where id in ${idList(users)}`)).map((row) => row.email);
  // Lido antes de as contas saírem; apagado só depois do commit.
  const accountFiles = await accountKeys(tx, schema, users);

  // Liberam, só nesta transação e só para esta clínica, o que os gatilhos proíbem apagar.
  await tx.execute(sql`select set_config('app.purging_clinic', ${tenantId}, true), set_config('app.purging_applied_document', 'on', true)`);
  await tx.execute(sql`update applied_documents set current_revision_id = null where tenant_id = ${tenantId}`);
  const rows: Record<string, number> = {};
  for (const table of order) {
    // O endereço publicado perde o dono e continua reservado (ADR 0016).
    if (CLINIC_TABLES[table]!.erase === 'release') {
      const released = await tx.execute(sql`update ${sql.identifier(table)} set tenant_id = null where tenant_id = ${tenantId} and published_at is not null`);
      if (released.rowCount) rows.releasedSiteAddresses = released.rowCount;
    }
    const deleted = await tx.execute(sql`delete from ${sql.identifier(table)} where tenant_id = ${tenantId}`);
    if (deleted.rowCount) rows[table] = deleted.rowCount;
  }

  await tx.execute(sql`delete from ${authVerifications} where ${authVerifications.identifier} in ${idList(verificationKeys(tenantId, emails))} or ${authVerifications.value} in ${idList(users)}`);
  await tx.execute(sql`delete from ${authSessions} where ${authSessions.userId} in ${idList(users)}`);
  await tx.execute(sql`delete from ${authAccounts} where ${authAccounts.userId} in ${idList(users)}`);
  await tx.execute(sql`delete from ${authUsers} where ${authUsers.id} in ${idList(users)}`);
  const clinic = await tx.delete(tenants).where(and(eq(tenants.id, tenantId), eq(tenants.active, false))).returning({ id: tenants.id });
  if (clinic.length !== 1) throw new ClosureError('CLINIC_ACTIVE', 'A clínica foi desbloqueada durante o apagamento. O banco está intacto.');
  return { rows, users: users.length, accountFiles };
}

/** As contas já saíram: uma falha aqui vira sobra no recibo, nunca um erro que o esconda. */
async function eraseAccountObjects(tenantId: string, keys: Set<string>) {
  const list = [...keys];
  const left: string[] = [];
  for (let start = 0; start < list.length; start += STORAGE_BATCH) {
    const batch = list.slice(start, start + STORAGE_BATCH);
    const results = await Promise.allSettled(batch.map((key) => deleteObject(key)));
    left.push(...batch.filter((_, index) => results[index]!.status === 'rejected'));
  }
  if (left.length) logger.warn('clinic_erase.account_objects_left', { tenantId, left: left.length });
  return left;
}

/** Um apagamento por clínica de cada vez, entre processos. A trava some junto com a conexão. */
async function whileHoldingEraseLock<T>(tenantId: string, operation: () => Promise<T>) {
  const connection = await getDatabasePool().connect();
  const name = `clinic-erase:${tenantId}`;
  // A conexão fica parada enquanto o operador digita: se cair, não pode derrubar o processo.
  const dropped = (error: Error) => logger.warn('clinic_erase.lock_connection_lost', { tenantId, errorName: error.name });
  connection.on('error', dropped);
  let broken = false;
  try {
    const { rows } = await connection.query('select pg_try_advisory_lock(hashtextextended($1, 0)) as held', [name]);
    if (!rows[0].held) throw new ClosureError('ERASE_RUNNING', 'Já há um apagamento desta clínica em andamento.');
    try {
      return await operation();
    } finally {
      // Falhar aqui não pode esconder o recibo. Descartar a conexão também solta a trava.
      await connection.query('select pg_advisory_unlock(hashtextextended($1, 0))', [name]).catch(() => { broken = true; });
    }
  } finally {
    connection.off('error', dropped);
    connection.release(broken);
  }
}

/** O banco já foi apagado: uma falha ao olhar o storage não pode impedir o recibo de sair. */
async function orUnknown(tenantId: string, count: () => Promise<number>) {
  try {
    return await count();
  } catch (error) {
    logger.warn('clinic_erase.leftovers_unknown', { tenantId, errorName: error instanceof Error ? error.name : 'UnknownError' });
    return null;
  }
}

const underPrefix = (tenantId: string) => orUnknown(tenantId, async () => {
  let total = 0;
  for await (const _ of listObjects(objectKeyPrefix({ tenantId }))) total += 1;
  return total;
});

/** Varre o bucket inteiro e o banco, o que demora: quem chama mostra o recibo antes. */
export const unreferencedInBucket = (tenantId: string) => orUnknown(tenantId, async () => {
  const scan = await scanBucket();
  return scan.orphans.length + scan.recent;
});

export async function eraseClinic(input: { tenantId: string; operator: string; acceptMissingFiles?: boolean }, confirm: EraseConfirm, now = new Date()) {
  const { tenantId } = input;
  const acceptMissingFiles = !!input.acceptMissingFiles;
  assertTenantId(tenantId);
  const database = getDatabase();
  const adminId = await operatorId(database, input.operator);
  return whileHoldingEraseLock(tenantId, async () => {
    const check = () => database.transaction((tx) => inspect(tx, tenantId, acceptMissingFiles, now));
    const { preview } = await check();
    const typed = await confirm(preview);
    if (typed.clinicName.trim() !== preview.clinicName.trim() || typed.word.trim() !== ERASE_WORD) {
      throw new ClosureError('CONFIRMATION_MISMATCH', 'A confirmação não confere. Nada foi apagado.');
    }

    // Antes de marcar e de apagar qualquer coisa: se o WuzAPI não responder, para aqui.
    await database.transaction((tx) => disconnectWhatsappOrStop(tx, tenantId, 'Nada foi apagado.'));

    // Confere tudo de novo e marca na mesma transação: daqui não há volta.
    const marked = await database.transaction(async (tx) => {
      const current = await inspect(tx, tenantId, acceptMissingFiles, now);
      if (current.preview.clinicName !== preview.clinicName) throw new ClosureError('CONFIRMATION_MISMATCH', 'O nome da clínica mudou. Nada foi apagado.');
      await tx.update(clinicClosures).set({ eraseStartedAt: current.closure.eraseStartedAt ?? new Date(), erasedByAdminId: adminId })
        .where(eq(clinicClosures.id, current.closure.id));
      return current;
    });

    await eraseObjects(tenantId, marked.beforeAccounts);

    const erased = await database.transaction(async (tx) => {
      await tx.execute(sql`set local lock_timeout = '5s'`);
      const { closure } = await assertErasable(tx, tenantId, acceptMissingFiles, now);
      const { accountFiles, ...counts } = await eraseRows(tx, tenantId);
      // Só contagens: este registro sobrevive à clínica.
      const erasedCounts = { ...counts, objects: marked.beforeAccounts.size + accountFiles.size, missingFilesAccepted: closure.exportMissingFiles?.length ?? 0 };
      const [record] = await tx.update(clinicClosures).set({ erasedAt: new Date(), erasedCounts })
        .where(and(eq(clinicClosures.id, closure.id), isNull(clinicClosures.erasedAt))).returning();
      return { record: record!, accountFiles };
    });
    const leftoverAccountObjects = await eraseAccountObjects(tenantId, erased.accountFiles);
    const { record } = erased;

    return {
      tenantId, clinicName: record.clinicName, state: 'apagada' as const, operator: input.operator.trim().toLowerCase(),
      requestReference: record.requestReference, closedAt: record.closedAt, eraseAfter: record.eraseAfter,
      exportedAt: record.exportedAt, exportManifestHash: record.exportManifestHash, deliveredAt: record.deliveredAt, deliveryReference: record.deliveryReference,
      eraseStartedAt: record.eraseStartedAt, erasedAt: record.erasedAt, erasedCounts: record.erasedCounts,
      leftoverAccountObjects, leftoverUnderPrefix: await underPrefix(tenantId),
    };
  });
}
