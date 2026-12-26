/** O banco (migration 0064) aceita as mesmas chaves que o código gera, além das que já aceitava. */
import { afterAll, beforeAll, expect, it } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { getTableConfig, PgDialect } from 'drizzle-orm/pg-core';
import {
  appliedDocumentRevisions, appliedDocuments, attendancePhotos, clinicSitePhotos, closeDatabase, contractVersionPdfUploadIntents, getDatabase,
  migrateDatabase, patientAttachments, pdfUploadIntents, signatureOperations,
} from '@clinicare/db';
import { assertSafeIntegrationDatabase, integration } from './integration-support';
import { CLINIC_FILE_KINDS, newObjectKey, parseObjectKey, PATIENT_FILE_KINDS } from './storage';

/** As tabelas cujo CHECK de chave a migration 0064 trocou. */
const CHECKED = [
  appliedDocumentRevisions, appliedDocuments, attendancePhotos, clinicSitePhotos, contractVersionPdfUploadIntents, patientAttachments,
  pdfUploadIntents, signatureOperations,
];

const accepted = async (key: string) => ((await getDatabase().execute(sql`select is_object_key(${key}) as ok`)).rows[0] as { ok: boolean }).ok;

integration('chaves do storage no banco', () => {
  beforeAll(async () => {
    assertSafeIntegrationDatabase();
    await migrateDatabase();
  }, 120_000);
  afterAll(async () => { await closeDatabase(); });

  it('aceita todo tipo de chave nova e a antiga', async () => {
    const tenantId = randomUUID(), patientId = randomUUID();
    const keys = [
      ...CLINIC_FILE_KINDS.map((kind) => newObjectKey({ tenantId, kind })),
      ...PATIENT_FILE_KINDS.map((kind) => newObjectKey({ tenantId, patientId, kind })),
      newObjectKey({ userId: 'AbC123_-x', kind: 'foto' }),
      randomUUID(),
    ];
    for (const key of keys) expect([key, await accepted(key)]).toEqual([key, true]);
  });

  it('recusa o caminho que o código não gera e o endereço completo', async () => {
    const tenantId = randomUUID(), file = randomUUID();
    const refused = [
      `clinicas/${tenantId}/${file}`, `clinicas/${tenantId}/clinica/anexos/${file}`, `clinicas/${tenantId}/pacientes/${file}`,
      `clinicas/${tenantId}/clinica/logo/../${file}`, `clinicas/${tenantId}/clinica/logo//${file}`, `clinicas/${tenantId}/clinica/logo/${file}/`,
      `x/clinicas/${tenantId}/clinica/logo/${file}`, `usuarios/ab/logo/${file}`, `https://storage.example.test/${file}`, 'r2://bucket',
    ];
    for (const key of refused) {
      expect([key, await accepted(key)]).toEqual([key, false]);
      expect([key, parseObjectKey(key)]).toEqual([key, null]);
    }
  });

  it('o schema do drizzle declara os mesmos CHECKs de chave que o banco', async () => {
    const inDatabase = (await getDatabase().execute(sql`
      select c.relname as "table", k.conname as name, pg_get_constraintdef(k.oid) as definition
      from pg_constraint k join pg_class c on c.oid = k.conrelid
      where k.contype = 'c' and k.connamespace = current_schema()::regnamespace and pg_get_constraintdef(k.oid) ~ 'is_object_key'
      order by 1
    `)).rows as Array<{ table: string; name: string; definition: string }>;
    expect(inDatabase.map((row) => row.table)).toEqual(CHECKED.map((table) => getTableConfig(table).name).sort());

    // O PostgreSQL reescreve a expressão: a do drizzle só é comparável depois de ele a reescrever também. Nada é gravado.
    const declared: Record<string, string> = {};
    const rollback = new Error('rollback');
    await expect(getDatabase().transaction(async (tx) => {
      for (const { table, name } of inDatabase) {
        const config = getTableConfig(CHECKED.find((candidate) => getTableConfig(candidate).name === table)!);
        const expression = new PgDialect().sqlToQuery(config.checks.find((check) => check.name === name)!.value).sql;
        await tx.execute(sql`alter table ${sql.identifier(table)} add constraint drizzle_probe check (${sql.raw(expression)}) not valid`);
        const [probe] = (await tx.execute(sql`
          select pg_get_constraintdef(oid) as definition from pg_constraint where conname = 'drizzle_probe' and conrelid = ${table}::regclass
        `)).rows as Array<{ definition: string }>;
        declared[name] = probe!.definition.replace(/ NOT VALID$/, '');
        await tx.execute(sql`alter table ${sql.identifier(table)} drop constraint drizzle_probe`);
      }
      throw rollback;
    })).rejects.toBe(rollback);
    expect(declared).toEqual(Object.fromEntries(inDatabase.map((row) => [row.name, row.definition])));
  });

  it('nenhum CHECK de chave ficou recusando barra', async () => {
    const constraints = (await getDatabase().execute(sql`
      select conname as name, pg_get_constraintdef(oid) as definition from pg_constraint
      where contype = 'c' and connamespace = current_schema()::regnamespace and pg_get_constraintdef(oid) ~ 'object_key'
    `)).rows as Array<{ name: string; definition: string }>;
    expect(constraints.filter((row) => row.definition.includes('[/:]')).map((row) => row.name)).toEqual([]);
    expect(constraints.filter((row) => row.definition.includes('is_object_key'))).toHaveLength(8);
  });
});
