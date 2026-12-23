/**
 * A migration sobre um banco em uso: espera curta por trava, novas tentativas e, se não der, a API não sobe e nada
 * muda. Cada cenário usa um banco próprio, clonado de um que parou na 0048 (antes das que travam tabelas em uso).
 */
import { afterAll, beforeAll, describe, expect, it, spyOn } from 'bun:test';
import { cp, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from 'pg';
import { closeDatabase, getDatabasePool } from './index';
import { migrateDatabase } from './migrate';

const integration = process.env.DATABASE_URL ? describe : describe.skip;
const API = join(import.meta.dir, '../../../apps/api');
const MIGRATIONS = join(import.meta.dir, '../drizzle');
const FIRST_PENDING = 49;
const originalUrl = process.env.DATABASE_URL ?? '';
const originalFolder = process.env.MIGRATIONS_FOLDER;
const suffix = crypto.randomUUID().slice(0, 8);
const template = `clinicare_lock_${suffix}_base`;
const databases: string[] = [];
let workdir: string;

const urlOf = (database: string) => Object.assign(new URL(originalUrl), { pathname: `/${database}` }).toString();

async function connect(url: string) {
  const client = new Client({ connectionString: url });
  await client.connect();
  return client;
}

async function server<T>(run: (client: Client) => Promise<T>, url = originalUrl) {
  const client = await connect(url);
  try { return await run(client); } finally { await client.end(); }
}

async function createDatabase(name: string, from?: string) {
  await server((client) => client.query(`CREATE DATABASE ${name}${from ? ` TEMPLATE ${from}` : ''}`));
  databases.push(name);
  return urlOf(name);
}

const copyOfBase = (name: string) => createDatabase(`clinicare_lock_${suffix}_${name}`, template);

/** Aponta o pacote do banco para `url` enquanto `run` roda. */
async function against<T>(url: string, run: () => Promise<T>) {
  await closeDatabase();
  process.env.DATABASE_URL = url;
  try { return await run(); } finally {
    await closeDatabase();
    process.env.DATABASE_URL = originalUrl;
  }
}

/** A pasta de migrations até antes das pendentes, para o banco de partida. */
async function migrationsUntil(index: number) {
  const folder = join(workdir, 'until');
  await cp(MIGRATIONS, folder, { recursive: true });
  const path = join(folder, 'meta/_journal.json');
  const journal = JSON.parse(await readFile(path, 'utf8'));
  journal.entries = journal.entries.filter((entry: { idx: number }) => entry.idx < index);
  await writeFile(path, JSON.stringify(journal));
  return folder;
}

/** O que as pendentes mudariam: nada pode mudar quando a migration desiste. */
const state = (url: string) => server(async (client) => (await client.query(`
  SELECT (SELECT count(*)::int FROM clinicare.__drizzle_migrations) AS applied,
    to_regclass('clinicare.clinic_expenses') IS NOT NULL AS expenses,
    to_regclass('clinicare.payments_tenant_received_idx') IS NOT NULL AS payments_index,
    EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'clinicare' AND table_name = 'attendances' AND column_name = 'application_map_version') AS map_column
`)).rows[0]!, url);

const totalMigrations = async () => (await readdir(MIGRATIONS)).filter((name) => name.endsWith('.sql')).length;

/** Uma transação da aplicação antiga escrevendo na tabela: a trava de linha da escrita. */
async function writing(url: string, table: string) {
  const client = await connect(url);
  await client.query('BEGIN');
  await client.query(`LOCK TABLE clinicare.${table} IN ROW EXCLUSIVE MODE`);
  return client;
}

function warnings(onWarning?: () => void) {
  const messages: string[] = [];
  const spy = spyOn(console, 'warn').mockImplementation((message: string) => { messages.push(message); onWarning?.(); });
  return { messages, restore: () => spy.mockRestore() };
}

integration('migration sobre banco em uso', () => {
  beforeAll(async () => {
    if (!['localhost', '127.0.0.1', '::1', 'postgres'].includes(new URL(originalUrl).hostname)) {
      throw new Error('Migration lock tests create and drop databases: use a local PostgreSQL DATABASE_URL.');
    }
    workdir = await mkdtemp(join(tmpdir(), 'clinicare-migration-'));
    const url = await createDatabase(template);
    process.env.MIGRATIONS_FOLDER = await migrationsUntil(FIRST_PENDING);
    try { await against(url, () => migrateDatabase()); } finally {
      if (originalFolder === undefined) delete process.env.MIGRATIONS_FOLDER; else process.env.MIGRATIONS_FOLDER = originalFolder;
    }
  }, 60_000);

  afterAll(async () => {
    await server(async (client) => {
      for (const name of [...databases].reverse()) await client.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    });
    if (workdir) await rm(workdir, { recursive: true, force: true });
  }, 60_000);

  it('com a trava presa até o fim, a API não sobe e o banco fica como estava', async () => {
    const url = await copyOfBase('held');
    const before = await state(url);
    expect(before).toEqual({ applied: FIRST_PENDING, expenses: false, payments_index: false, map_column: false });
    // `attendances` é travada depois de a 0049 já ter criado tabelas e o índice de `payments`.
    const holder = await writing(url, 'attendances');
    try {
      const probe = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response() });
      const port = probe.port;
      probe.stop(true);
      // Chaves de teste, só para a API carregar os módulos e chegar à migration.
      const key = (byte: number) => Buffer.alloc(32, byte).toString('base64');
      const env: Record<string, string | undefined> = {
        DATA_ENCRYPTION_KEY: key(1), SEARCH_HMAC_KEY: key(2), UPLOAD_SIGNING_KEY: key(3), BETTER_AUTH_SECRET: 'clinicare-integration-secret-change-me',
        ...process.env, DATABASE_URL: url, API_PORT: String(port), NODE_ENV: 'test',
      };
      delete env.MIGRATIONS_FOLDER;
      const api = Bun.spawn([process.execPath, 'src/index.ts'], { cwd: API, env, stdout: 'pipe', stderr: 'pipe' });
      const [exitCode, errors] = await Promise.all([api.exited, new Response(api.stderr).text()]);
      expect(exitCode).not.toBe(0);
      expect(errors).toContain('Migration attempt 1 of 5: could not get a table lock in time (55P03). Rolled back; retrying in 1000 ms.');
      expect(errors).toContain('Migration attempt 4 of 5');
      expect(errors).toContain('Migration failed after 5 attempts: could not get a table lock in time (55P03). Nothing was applied.');
      await expect(fetch(`http://127.0.0.1:${port}/api/health`)).rejects.toThrow();
      expect(await state(url)).toEqual(before);
    } finally {
      await holder.end();
    }
  }, 60_000);

  it('solta a trava no meio das tentativas, a migration entra e o limite não passa para o pool da API', async () => {
    const url = await copyOfBase('released');
    const holder = await writing(url, 'attendances');
    let release: Promise<unknown> | undefined;
    const warned = warnings(() => { release ??= holder.query('ROLLBACK'); });
    try {
      await against(url, async () => {
        await migrateDatabase({ lockTimeoutMs: 200, retryDelaysMs: Array<number>(20).fill(100) });
        expect((await getDatabasePool().query('SHOW lock_timeout')).rows[0]).toEqual({ lock_timeout: '0' });
      });
      await release;
      expect(warned.messages[0]).toContain('(55P03)');
      expect(await state(url)).toEqual({ applied: await totalMigrations(), expenses: true, payments_index: true, map_column: true });
    } finally {
      warned.restore();
      await holder.end();
    }
  }, 60_000);

  it('deadlock com outra transação: desfaz tudo e tenta de novo', async () => {
    const url = await copyOfBase('deadlock');
    const holder = await writing(url, 'attendances');
    const warned = warnings();
    try {
      await against(url, async () => {
        const migration = migrateDatabase({ lockTimeoutMs: 20_000, retryDelaysMs: [100] });
        // Quando a migration fica esperando `attendances`, ela já tem `payments`: pedir `payments` fecha o ciclo.
        await server(async (client) => {
          const waiting = `SELECT 1 FROM pg_locks l JOIN pg_database d ON d.oid = l.database
            WHERE d.datname = current_database() AND NOT l.granted AND l.relation = 'clinicare.attendances'::regclass`;
          while (!(await client.query(waiting)).rowCount);
        }, url);
        await holder.query('LOCK TABLE clinicare.payments IN ROW EXCLUSIVE MODE');
        await holder.query('COMMIT');
        await migration;
      });
      expect(warned.messages).toEqual(['Migration attempt 1 of 2: deadlock with another transaction (40P01). Rolled back; retrying in 100 ms.']);
      expect(await state(url)).toEqual({ applied: await totalMigrations(), expenses: true, payments_index: true, map_column: true });
    } finally {
      warned.restore();
      await holder.end();
    }
  }, 60_000);

  it('outro erro falha na primeira vez, sem nova tentativa', async () => {
    const url = await copyOfBase('broken');
    // O nome que a 0049 vai usar já está ocupado.
    await server((client) => client.query('CREATE TABLE clinicare.clinic_expenses (id int)'), url);
    const warned = warnings();
    try {
      await against(url, async () => {
        const failure = await migrateDatabase().then(() => null, (error: unknown) => error);
        expect((failure as { cause?: { code?: string } }).cause?.code).toBe('42P07');
      });
      expect(warned.messages).toEqual([]);
      expect((await state(url)).applied).toBe(FIRST_PENDING);
    } finally {
      warned.restore();
    }
  }, 60_000);
});
