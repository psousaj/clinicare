/**
 * Medição de arquivos e espaço por clínica (ADR 0009). O bucket tem objetos de outras execuções, mas cada asserção olha
 * só as clínicas criadas aqui.
 */
import { afterAll, beforeAll, expect, it, spyOn } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { S3Client } from '@aws-sdk/client-s3';
import { eq, inArray, sql } from 'drizzle-orm';
import { getTableConfig, PgDialect } from 'drizzle-orm/pg-core';
import { authUsers, clinicStorageUsage, closeDatabase, contracts, documentCleanupJobs, getDatabase, migrateDatabase, tenants } from '@clinicare/db';
import { newClinic, newPatient, removeSeededClinics, store } from './clinic-fixtures';
import { assertSafeIntegrationDatabase, integration } from './integration-support';
import { logger } from './logger';
import * as storageModule from './storage';
import { listStorage } from './storage-list';
import { measureStorageUsage, runStorageUsageRound, startStorageUsage } from './storage-usage';

type Clinic = Awaited<ReturnType<typeof newClinic>>;
let first: Clinic, second: Clinic, empty: Clinic;
const clinics: string[] = [];
const created: string[] = [];
let uncited = '';

async function clinic(label: string) {
  const made = await newClinic(label);
  clinics.push(made.tenantId);
  return made;
}
async function put(size: number, owner?: storageModule.ObjectOwner) {
  const key = await store(new Uint8Array(size), undefined, owner);
  created.push(key);
  return key;
}
async function usage(...ids: string[]) {
  const rows = await getDatabase().select().from(clinicStorageUsage).where(inArray(clinicStorageUsage.tenantId, ids));
  return ids.map((id) => rows.find((row) => row.tenantId === id));
}
const totals = async (...ids: string[]) => (await usage(...ids)).map((row) => row && [row.files, row.bytes]);

/** A listagem real, com `before` rodando no meio: depois das citações lidas e antes de qualquer gravação. */
function duringListing(before: () => Promise<unknown>) {
  const real = storageModule.listObjects;
  const spy = spyOn(storageModule, 'listObjects').mockImplementation(async function* (...args: Parameters<typeof real>) {
    spy.mockRestore();
    await before();
    yield* real(...args);
  });
  return spy;
}

integration('medição do storage por clínica', () => {
  beforeAll(async () => {
    assertSafeIntegrationDatabase();
    await migrateDatabase();
    const db = getDatabase();
    first = await clinic('medida-um');
    second = await clinic('medida-dois');
    empty = await clinic('medida-vazia');
    const patientId = await newPatient(first.tenantId, 'Titular Medida');

    // Da primeira: logo nova citada, anexo novo que nada cita, modelo antigo citado e antigo só na fila de limpeza.
    const logo = await put(11, { tenantId: first.tenantId, kind: 'logo' });
    uncited = await put(13, { tenantId: first.tenantId, patientId, kind: 'anexos' });
    const draft = await put(17);
    await db.update(tenants).set({ logoObjectKey: logo }).where(eq(tenants.id, first.tenantId));
    await db.insert(contracts).values({ tenantId: first.tenantId, title: 'Modelo', kind: 'standard', draftDocxObjectKey: draft, draftDocxHash: '0'.repeat(64), draftDocxSize: 17 });
    await db.insert(documentCleanupJobs).values({ tenantId: first.tenantId, objectKeys: [await put(19)], status: 'pending' });
    // Da segunda: um novo sem citação e uma logo antiga.
    await put(23, { tenantId: second.tenantId, kind: 'site' });
    await db.update(tenants).set({ logoObjectKey: await put(29) }).where(eq(tenants.id, second.tenantId));
    // De ninguém: foto de perfil, nova ou antiga, e antigo sem citação.
    await db.update(authUsers).set({ photoObjectKey: await put(31, { userId: first.actor.userId, kind: 'foto' }) }).where(eq(authUsers.id, first.actor.userId));
    await db.update(authUsers).set({ photoObjectKey: await put(37) }).where(eq(authUsers.id, second.actor.userId));
    await put(41);
  }, 120_000);

  afterAll(async () => {
    for (const key of created) await storageModule.deleteObject(key);
    await removeSeededClinics(clinics);
    await closeDatabase();
  }, 60_000);

  it('o schema do drizzle é o do banco', async () => {
    const config = getTableConfig(clinicStorageUsage);
    const columns = (await getDatabase().execute(sql`
      select column_name as name, data_type as type, is_nullable = 'YES' as nullable from information_schema.columns
      where table_schema = current_schema() and table_name = 'clinic_storage_usage' order by ordinal_position
    `)).rows;
    expect(columns).toEqual(config.columns.map((column) => ({ name: column.name, type: column.getSQLType(), nullable: !column.notNull })));

    const constraints = async (executor: Pick<ReturnType<typeof getDatabase>, 'execute'>) => Object.fromEntries(((await executor.execute(sql`
      select conname as name, pg_get_constraintdef(oid) as definition from pg_constraint
      where conrelid = 'clinic_storage_usage'::regclass and contype <> 'n'
    `)).rows as Array<{ name: string; definition: string }>).map((row) => [row.name, row.definition.replace(/ NOT VALID$/, '')]));
    const actual = await constraints(getDatabase());
    expect(Object.keys(actual).sort()).toEqual(['clinic_storage_usage_pkey', ...config.foreignKeys.map((key) => key.getName()), ...config.checks.map((check) => check.name)].sort());
    expect(actual.clinic_storage_usage_tenant_fk).toBe('FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE');
    expect(config.foreignKeys.map((key) => key.onDelete)).toEqual(['cascade']);
    // O PostgreSQL reescreve a expressão: a do drizzle só é comparável depois de reescrita também. Nada é gravado.
    const rollback = new Error('rollback');
    await expect(getDatabase().transaction(async (tx) => {
      for (const check of config.checks) {
        await tx.execute(sql`alter table clinic_storage_usage add constraint drizzle_probe check (${sql.raw(new PgDialect().sqlToQuery(check.value).sql)}) not valid`);
        expect((await constraints(tx)).drizzle_probe).toBe(actual[check.name]!);
        await tx.execute(sql`alter table clinic_storage_usage drop constraint drizzle_probe`);
      }
      throw rollback;
    })).rejects.toBe(rollback);
  });

  it('conta o novo, citado ou não, e o antigo citado; foto de perfil e sem dono ficam de fora; sem arquivo, zero', async () => {
    const before = Date.now();
    const result = await measureStorageUsage();
    expect(result.state).toBe('measured');
    expect(await totals(first.tenantId, second.tenantId, empty.tenantId)).toEqual([[4, 11 + 13 + 17 + 19], [2, 23 + 29], [0, 0]]);
    for (const row of await usage(first.tenantId, empty.tenantId)) expect(row!.measuredAt.getTime()).toBeGreaterThanOrEqual(before - 1_000);
    // O mesmo critério de dono da listagem.
    const listed = await listStorage(first.tenantId);
    expect([listed.objects, listed.bytes]).toEqual([4, 60]);
  }, 60_000);

  it('a medição seguinte substitui a anterior', async () => {
    const [previous] = await usage(first.tenantId);
    await storageModule.deleteObject(uncited);
    await measureStorageUsage();
    const [current] = await usage(first.tenantId);
    expect([current!.files, current!.bytes]).toEqual([3, 47]);
    expect(current!.measuredAt.getTime()).toBeGreaterThan(previous!.measuredAt.getTime());
  }, 60_000);

  it('falha no meio da listagem mantém a medição anterior, e o log não leva chave nem mensagem', async () => {
    const previous = await usage(first.tenantId, second.tenantId);
    const key = `clinicas/${first.tenantId}/clinica/logo/${randomUUID()}`;
    const listing = spyOn(storageModule, 'listObjects').mockImplementation(async function* () {
      yield { key, size: 1, lastModified: new Date() };
      throw Object.assign(new Error(`falhou em ${key}`), { name: 'TimeoutError' });
    });
    const logs = [spyOn(logger, 'info'), spyOn(logger, 'warn'), spyOn(logger, 'error')];
    try {
      expect(await runStorageUsageRound()).toEqual({ state: 'failed' });
      expect(await usage(first.tenantId, second.tenantId)).toEqual(previous);
      expect(logs.flatMap((spy) => spy.mock.calls)).toEqual([['storage_usage.round_failed', { error: 'TimeoutError' }]] as never);
    } finally {
      listing.mockRestore();
      for (const spy of logs) spy.mockRestore();
    }
  }, 60_000);

  it('o log de falha leva o nome e o código em texto, nunca a mensagem', async () => {
    const key = `clinicas/${first.tenantId}/clinica/logo/${randomUUID()}`;
    const failures: Array<[Record<string, unknown>, Record<string, string>]> = [
      [{ name: 'Error', code: 'ECONNRESET' }, { error: 'Error', code: 'ECONNRESET' }],
      // Como o erro de consulta do Drizzle: o código do PostgreSQL fica na causa.
      [{ name: 'DrizzleQueryError', cause: { code: '42P01', message: key } }, { error: 'DrizzleQueryError', code: '42P01' }],
      [{ name: 'DrizzleQueryError', code: 7, cause: { code: '57014' } }, { error: 'DrizzleQueryError', code: '57014' }],
      [{ name: 'AbortError', code: 20 }, { error: 'AbortError' }],
    ];
    const warn = spyOn(logger, 'warn');
    try {
      for (const [props, logged] of failures) {
        warn.mockClear();
        await runStorageUsageRound(() => Promise.reject(Object.assign(new Error(`falhou em ${key}`), props)));
        expect(warn.mock.calls).toEqual([['storage_usage.round_failed', logged]] as never);
      }
    } finally {
      warn.mockRestore();
    }
  });

  it('listagem sem resposta vira falha no tempo limite e solta a trava', async () => {
    const previous = await usage(first.tenantId);
    // Um storage que aceita o pedido e não responde; o pedido e o cancelamento são os do SDK de verdade.
    let requests = 0;
    const held: Array<() => void> = [];
    const silent = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => { requests += 1; return new Promise<Response>((resolve) => { held.push(() => resolve(new Response(null))); }); } });
    const client = new S3Client({ region: 'us-east-1', endpoint: `http://127.0.0.1:${silent.port}`, forcePathStyle: true, credentials: { accessKeyId: 'test', secretAccessKey: 'test' } });
    const send = spyOn(storageModule.storage!, 'send').mockImplementation(((command: never, options: never) => client.send(command, options)) as never);
    const warn = spyOn(logger, 'warn');
    try {
      expect(await runStorageUsageRound(() => measureStorageUsage({ pageTimeoutMs: 200 }))).toEqual({ state: 'failed' });
      expect(requests).toBe(1);
      expect(warn.mock.calls).toEqual([['storage_usage.round_failed', { error: 'AbortError' }]] as never);
      expect(await usage(first.tenantId)).toEqual(previous);
    } finally {
      warn.mockRestore();
      send.mockRestore();
      client.destroy();
      // No Bun 1.3 o `stop` espera o pedido em aberto: sem soltar a resposta presa, o teste nunca terminava.
      for (const release of held) release();
      await silent.stop(true);
    }
    expect((await measureStorageUsage()).state).toBe('measured');
  }, 10_000);

  it('clínica criada depois do início não é gravada como zero, e measured_at é o início, com os microssegundos', async () => {
    let late = '', listedAt = '';
    const listing = duringListing(async () => {
      listedAt = ((await getDatabase().execute(sql`select clock_timestamp()::text as now`)).rows[0] as { now: string }).now;
      late = (await clinic('medida-tardia')).tenantId;
    });
    try {
      expect((await measureStorageUsage()).state).toBe('measured');
    } finally {
      listing.mockRestore();
    }
    expect(await usage(late)).toEqual([undefined]);
    const measured = async () => (await getDatabase().execute(sql`
      select measured_at < ${listedAt}::timestamptz as "beforeListing", (extract(microseconds from measured_at)::bigint % 1000)::int as microseconds
      from clinic_storage_usage where tenant_id = ${first.tenantId}
    `)).rows[0] as { beforeListing: boolean; microseconds: number };
    let { beforeListing, microseconds } = await measured();
    expect(beforeListing).toBe(true);
    // Um instante que passasse por `Date` do JS perderia os microssegundos. Zero de verdade é 1 em 1000: tenta 3 vezes.
    for (let attempt = 1; attempt < 3 && microseconds === 0; attempt += 1) {
      await measureStorageUsage();
      ({ microseconds } = await measured());
    }
    expect(microseconds).not.toBe(0);
    await measureStorageUsage();
    expect(await totals(late)).toEqual([[0, 0]]);
  }, 60_000);

  it('sem storage configurado não roda nem falha', async () => {
    const previous = await usage(first.tenantId);
    const listing = spyOn(storageModule, 'listObjects');
    try {
      expect(await runStorageUsageRound(() => measureStorageUsage({ configured: false }))).toEqual({ state: 'unconfigured' });
      expect(listing).not.toHaveBeenCalled();
      expect(await usage(first.tenantId)).toEqual(previous);
    } finally {
      listing.mockRestore();
    }
  });

  it('uma medição por vez, e durante a listagem nenhuma clínica fica travada', async () => {
    let concurrent: unknown, locked = 0;
    const listing = duringListing(async () => {
      concurrent = await measureStorageUsage();
      // O apagamento trava assim a clínica: com a medição listando, ele não espera.
      locked = (await getDatabase().execute(sql`select id from tenants where id = ${first.tenantId} for update nowait`)).rows.length;
    });
    try {
      expect((await measureStorageUsage()).state).toBe('measured');
      expect(concurrent).toEqual({ state: 'busy' });
      expect(locked).toBe(1);
      // A trava é solta no fim.
      expect((await measureStorageUsage()).state).toBe('measured');
    } finally {
      listing.mockRestore();
    }
  }, 60_000);

  it('clínica em apagamento não é esperada, e a apagada no meio não derruba a rodada', async () => {
    const erased = await clinic('medida-apagada');
    const previous = await usage(first.tenantId, second.tenantId);
    const listing = duringListing(() => removeSeededClinics([erased.tenantId]));
    try {
      // Como no apagamento: a clínica fica travada com `for update` enquanto a medição grava.
      await getDatabase().transaction(async (tx) => {
        await tx.execute(sql`select id from tenants where id = ${second.tenantId} for update`);
        expect((await measureStorageUsage()).state).toBe('measured');
      });
    } finally {
      listing.mockRestore();
    }
    const [current, skipped] = await usage(first.tenantId, second.tenantId);
    expect(current!.measuredAt.getTime()).toBeGreaterThan(previous[0]!.measuredAt.getTime());
    expect(skipped).toEqual(previous[1]!);
    expect(await usage(erased.tenantId)).toEqual([undefined]);
  }, 30_000);

  it('a rotina não roda em testes', () => {
    expect(startStorageUsage({ NODE_ENV: 'test' })).toBeUndefined();
    startStorageUsage({ NODE_ENV: 'production' })!();
  });
});
