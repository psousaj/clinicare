import { afterAll, describe, expect, it } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { closeDatabase, getDatabasePool } from './index';

const integration = process.env.DATABASE_URL ? describe : describe.skip;

function assertSafeIntegrationDatabase() {
  const url = new URL(process.env.DATABASE_URL!);
  if (!['localhost', '127.0.0.1', '::1', '[::1]', 'postgres'].includes(url.hostname)) {
    throw new Error('Membership integration tests require a local PostgreSQL database.');
  }
}

// Quem atualiza da 1.x ainda passa pela 0034. O schema atual já não tem `user.tenant_id` (a 0036 o remove),
// então a migration roda sobre tabelas no formato antigo, num schema à parte que é desfeito no fim.
integration('backfill de vínculos da 1.x (migration 0034) com PostgreSQL', () => {
  afterAll(async () => {
    await closeDatabase();
  });

  it('backfills legacy pairs idempotently and supports many-to-many membership with database constraints', async () => {
    assertSafeIntegrationDatabase();
    const migration = await readFile(new URL('../drizzle/0034_user_tenant_memberships.sql', import.meta.url), 'utf8');
    const schema = `membership_backfill_${crypto.randomUUID().replaceAll('-', '')}`;
    const legacyTenantA = crypto.randomUUID();
    const legacyTenantB = crypto.randomUUID();
    const sharedTenant = crypto.randomUUID();
    const additionalTenant = crypto.randomUUID();
    const database = await getDatabasePool().connect();

    const expectSqlState = async (statement: string, values: unknown[], expectedCode: string) => {
      await database.query('SAVEPOINT expected_error');
      const error = await database.query(statement, values).then(() => null, (reason: unknown) => reason as { code?: string });
      await database.query('ROLLBACK TO SAVEPOINT expected_error');
      expect(error?.code).toBe(expectedCode);
    };

    try {
      await database.query('BEGIN');
      await database.query(`CREATE SCHEMA "${schema}"`);
      await database.query(`SET LOCAL search_path TO "${schema}"`);
      await database.query('CREATE TABLE tenants (id uuid PRIMARY KEY)');
      await database.query('CREATE TABLE "user" (id text PRIMARY KEY, tenant_id uuid REFERENCES tenants(id))');
      await database.query(
        'INSERT INTO tenants (id) VALUES ($1), ($2), ($3), ($4)',
        [legacyTenantA, legacyTenantB, sharedTenant, additionalTenant],
      );
      await database.query(
        `INSERT INTO "user" (id, tenant_id) VALUES ('user-a', $1), ('user-b', $2), ('user-without-clinic', NULL)`,
        [legacyTenantA, legacyTenantB],
      );

      await database.query(migration);
      await database.query(migration);

      const backfilled = await database.query(
        'SELECT user_id, tenant_id, role FROM user_tenant_memberships ORDER BY user_id, tenant_id',
      );
      expect(backfilled.rows).toEqual([
        { user_id: 'user-a', tenant_id: legacyTenantA, role: 'admin' },
        { user_id: 'user-b', tenant_id: legacyTenantB, role: 'admin' },
      ]);
      // A aplicação anterior continua lendo `user.tenant_id` depois da 0034.
      const legacyRead = await database.query('SELECT id, tenant_id FROM "user" ORDER BY id');
      expect(legacyRead.rows).toEqual([
        { id: 'user-a', tenant_id: legacyTenantA },
        { id: 'user-b', tenant_id: legacyTenantB },
        { id: 'user-without-clinic', tenant_id: null },
      ]);

      await database.query(
        `ALTER TABLE user_tenant_memberships
         DROP CONSTRAINT user_tenant_memberships_role_valid,
         DROP CONSTRAINT user_tenant_memberships_pk`,
      );
      await database.query(migration);
      const restoredConstraints = await database.query<{ conname: string }>(
        `SELECT conname FROM pg_constraint
         WHERE conrelid = 'user_tenant_memberships'::regclass
           AND conname = ANY($1::text[])`,
        [['user_tenant_memberships_pk', 'user_tenant_memberships_role_valid']],
      );
      expect(restoredConstraints.rows.map(({ conname }) => conname).sort()).toEqual([
        'user_tenant_memberships_pk',
        'user_tenant_memberships_role_valid',
      ]);

      await database.query(
        `INSERT INTO user_tenant_memberships (user_id, tenant_id)
         VALUES ('user-a', $1), ('user-a', $2), ('user-b', $1)`,
        [sharedTenant, additionalTenant],
      );
      const userMembershipCount = await database.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM user_tenant_memberships WHERE user_id = 'user-a'`,
      );
      const tenantMembershipCount = await database.query<{ count: string }>(
        'SELECT count(*)::text AS count FROM user_tenant_memberships WHERE tenant_id = $1',
        [sharedTenant],
      );
      expect(userMembershipCount.rows[0]?.count).toBe('3');
      expect(tenantMembershipCount.rows[0]?.count).toBe('2');

      const insert = 'INSERT INTO user_tenant_memberships (user_id, tenant_id) VALUES ($1, $2)';
      await expectSqlState(insert, ['user-a', sharedTenant], '23505');
      await expectSqlState(insert, ['missing-user', sharedTenant], '23503');
      await expectSqlState(insert, ['user-a', crypto.randomUUID()], '23503');
      await expectSqlState(
        'INSERT INTO user_tenant_memberships (user_id, tenant_id, role) VALUES ($1, $2, $3)',
        ['user-without-clinic', sharedTenant, 'owner'],
        '23514',
      );
    } finally {
      await database.query('ROLLBACK');
      database.release();
    }
  });
});
