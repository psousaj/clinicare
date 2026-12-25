/**
 * As migrations da 2.1 sobre um banco parado na última da 2.0 (0053) e com linhas em uso: aplicam, não mudam o que
 * estava gravado, e um saldo antigo, sem cronograma, não vira atraso.
 */
import { afterAll, beforeAll, expect, it } from 'bun:test';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildPatientAad, buildProtectedAad, closeDatabase, encryptValue, getDatabasePool, migrateDatabase } from '@clinicare/db';
import { closeClinic, closureStatus, reopenClinic } from './clinic-closure';
import { assertSafeIntegrationDatabase, integration } from './integration-support';
import { permissionsFor } from './permissions';
import { listReceivables } from './receivables';
import { getRecovery } from './recovery';

const LAST_OF_2_0 = 53;
const MIGRATIONS = join(import.meta.dir, '../../../packages/db/drizzle');
const originalUrl = process.env.DATABASE_URL ?? '';
const originalFolder = process.env.MIGRATIONS_FOLDER;
const database = `clinicare_20_${crypto.randomUUID().slice(0, 8)}`;
const urlOf = (name: string) => Object.assign(new URL(originalUrl), { pathname: `/${name}` }).toString();

/** As tabelas da 2.0 que a clínica preenche, e o catálogo de planos do SaaS. */
const TABLES = [
  'tenants', 'user', 'user_tenant_memberships', 'patients', 'procedures', 'combos', 'combo_items', 'plans', 'plan_versions',
  'plan_version_items', 'events', 'followups', 'followup_items', 'appointments', 'attendances', 'payments',
  'crm_opportunities', 'recovery_actions', 'clinic_message_templates', 'saas_plans', 'clinic_subscriptions',
  'anamneses', 'applied_anamneses', 'applied_anamnesis_notes', 'clinic_site_slugs', 'clinic_sites',
];

const tenantId = crypto.randomUUID();
const userId = `user-${crypto.randomUUID()}`;
const id = () => crypto.randomUUID();
const patient = { owing: id(), paid: id(), deleted: id() };
const followup = { procedure: id(), combo: id(), plan: id(), event: id(), cancelled: id() };
const siteSlug = `em-uso-${tenantId.slice(0, 8)}`;
const noteId = id();
const past = (days: number) => new Date(Date.now() - days * 86_400_000);

let workdir: string;
const before: Record<string, { columns: string[]; rows: unknown[] }> = {};

/** O pool do `@clinicare/db`, apontado para o banco que `DATABASE_URL` disser. */
const query = (text: string, values?: unknown[]) => getDatabasePool().query(text, values);

async function admin(statement: string) {
  await closeDatabase();
  process.env.DATABASE_URL = originalUrl;
  await query(statement);
  await closeDatabase();
}

/** SQL direto: o schema do código já tem colunas que este banco ainda não tem. */
async function insert(table: string, row: Record<string, unknown>) {
  const columns = Object.keys(row);
  await query(
    `insert into clinicare."${table}" (${columns.map((column) => `"${column}"`).join(', ')}) values (${columns.map((_, index) => `$${index + 1}`).join(', ')})`,
    Object.values(row),
  );
}

async function rowsOf(table: string, columns: string[]) {
  const list = columns.map((column) => `"${column}"`).join(', ');
  const result = await query(`select ${list} from clinicare."${table}"`);
  return result.rows.map((row) => JSON.stringify(row)).sort();
}

async function seed() {
  await insert('tenants', { id: tenantId, name: 'Clínica em uso' });
  await insert('user', { id: userId, name: 'Ana Admin', email: `${userId}@example.com` });
  await insert('user_tenant_memberships', { user_id: userId, tenant_id: tenantId, role: 'admin' });
  await insert('clinic_subscriptions', { id: id(), tenant_id: tenantId, plan_id: 'free', status: 'inactive', started_at: past(400), ended_at: past(300) });
  await insert('clinic_subscriptions', { id: id(), tenant_id: tenantId, plan_id: 'pro', status: 'active', started_at: past(300) });

  for (const [key, patientId] of Object.entries(patient)) {
    const phone = encryptValue('85999990000', buildPatientAad(tenantId, patientId, 'phone', 1));
    await insert('patients', {
      id: patientId, tenant_id: tenantId, full_name: `Paciente ${key}`, phone_ciphertext: phone.ciphertext, phone_nonce: phone.nonce,
      phone_key_version: phone.keyVersion, created_at: past(250), deleted_at: key === 'deleted' ? past(100) : null,
    });
  }

  const procedureId = id(), comboId = id(), planId = id(), versionId = id(), eventId = id();
  await insert('procedures', { id: procedureId, tenant_id: tenantId, name: 'Laser', duration_minutes: 30, price_cents: 10_000, session_schema: {}, return_interval_days: 30 });
  await insert('combos', { id: comboId, tenant_id: tenantId, name: 'Combo antigo', price_cents: 18_000, valid_until: past(10) });
  await insert('combo_items', { id: id(), tenant_id: tenantId, combo_id: comboId, procedure_id: procedureId, sessions: 2 });
  await insert('plans', { id: planId, tenant_id: tenantId, name: 'Plano antigo', current_version: 1 });
  await insert('plan_versions', { id: versionId, tenant_id: tenantId, plan_id: planId, version: 1, price_cents: 36_000, validity_days: 90 });
  await insert('plan_version_items', { id: id(), tenant_id: tenantId, plan_version_id: versionId, procedure_id: procedureId, sessions: 4, procedure_name: 'Laser', duration_minutes: 30, price_cents: 10_000, session_schema: {}, offer_type: 'procedure' });
  await insert('events', { id: eventId, tenant_id: tenantId, name: 'Mutirão', event_date: past(60).toISOString().slice(0, 10) });

  const followupOf = (key: keyof typeof followup, row: Record<string, unknown>) => insert('followups', {
    id: followup[key], tenant_id: tenantId, patient_id: patient.owing, offer_name_snapshot: `Oferta ${key}`, status: 'active', created_at: past(200), ...row,
  });
  await followupOf('procedure', { offer_type: 'procedure', offer_id: procedureId, price_cents: 10_000 });
  await followupOf('combo', { offer_type: 'combo', offer_id: comboId, combo_id: comboId, price_cents: 18_000 });
  await followupOf('plan', { offer_type: 'plan', offer_id: planId, plan_id: planId, plan_version_id: versionId, price_cents: 36_000, valid_until: past(90) });
  await followupOf('event', { offer_type: 'event', offer_id: eventId, event_id: eventId, event_date: past(60).toISOString().slice(0, 10), price_cents: 0, status: 'completed', completed_at: past(60), patient_id: patient.paid });
  await followupOf('cancelled', { offer_type: 'procedure', offer_id: procedureId, price_cents: 9_000, status: 'cancelled', cancelled_at: past(50), cancellation_reason: 'Desistiu' });

  const items: Record<string, string> = {};
  for (const [key, followupId] of Object.entries(followup)) {
    items[key] = id();
    await insert('followup_items', { id: items[key], tenant_id: tenantId, followup_id: followupId, procedure_id: procedureId, procedure_name: 'Laser', sessions_total: 2, sessions_performed: 1, duration_minutes: 30, price_cents: 10_000, session_schema: {} });
  }

  const appointment: Record<string, string> = {};
  for (const [index, status] of ['planned', 'confirmed', 'rescheduled', 'cancelled', 'no_show', 'deleted'].entries()) {
    appointment[status] = id();
    await insert('appointments', {
      id: appointment[status], tenant_id: tenantId, patient_id: patient.owing, professional_user_id: userId,
      starts_at: past(120 - index), ends_at: new Date(past(120 - index).getTime() + 1_800_000),
      status: status === 'deleted' ? 'planned' : status, no_show_reason: status === 'no_show' ? 'Não avisou' : null,
      deleted_at: status === 'deleted' ? past(100) : null,
    });
  }
  for (const [key, followupId] of Object.entries(followup)) {
    await insert('attendances', {
      id: id(), tenant_id: tenantId, patient_id: key === 'event' ? patient.paid : patient.owing, followup_id: followupId, followup_item_id: items[key],
      appointment_id: key === 'combo' ? appointment.confirmed : null, procedure_id: procedureId, procedure_name: 'Laser', performed_at: past(119),
      duration_minutes: 30, schema_snapshot: {}, status: 'performed', performed_by_user_id: userId,
    });
  }

  const payment = (followupId: string, amount: number, method: string, row: Record<string, unknown> = {}) => insert('payments', {
    id: id(), tenant_id: tenantId, followup_id: followupId, amount_cents: amount, method, installments: 1, received_at: past(150), idempotency_key: id(), ...row,
  });
  await payment(followup.procedure, 4_000, 'cash');
  await payment(followup.combo, 5_000, 'pix');
  await payment(followup.plan, 12_000, 'credit_card', { installments: 3 });
  await payment(followup.plan, 24_000, 'cash', { deleted_at: past(140), deletion_reason: 'Lançado em dobro' });
  await payment(followup.cancelled, 1_000, 'pix');

  const opportunityId = id();
  await insert('crm_opportunities', { id: opportunityId, tenant_id: tenantId, patient_id: patient.owing, name: 'Interesse antigo', origin: 'manual', stage: 'quote', position: 0, value_cents: 25_000, last_moved_at: past(90), created_by_user_id: userId });
  const action = (type: string, row: Record<string, unknown>) => insert('recovery_actions', {
    id: id(), tenant_id: tenantId, type, item_key: `${type}:${id()}`, cycle: '1', action: 'contacted', actor_user_id: userId, created_at: past(80), ...row,
  });
  await action('no_show_risk', { appointment_id: appointment.no_show, patient_id: patient.owing });
  await action('stale_quote', { opportunity_id: opportunityId, action: 'recovered', value_cents: 25_000 });
  await action('overdue_return', { patient_id: patient.owing, procedure_id: procedureId, action: 'dismissed' });
  await action('open_balance', { followup_id: followup.procedure, patient_id: patient.owing, undone_at: past(79), undone_by_user_id: userId });
  for (const kind of ['confirmation', 'charge', 'return', 'recovery']) await insert('clinic_message_templates', { tenant_id: tenantId, kind, body: `Modelo ${kind}` });

  const anamnesisId = id(), appliedId = id();
  await insert('anamneses', { id: anamnesisId, tenant_id: tenantId, title: 'Ficha antiga' });
  await insert('applied_anamneses', { id: appliedId, tenant_id: tenantId, patient_id: patient.owing, followup_id: followup.procedure, anamnesis_id: anamnesisId, version: 1, title_snapshot: 'Ficha antiga', schema_snapshot: {} });
  const note = encryptValue('Observação antiga', buildProtectedAad(tenantId, 'applied_anamnesis_notes', noteId, 'content', 1));
  await insert('applied_anamnesis_notes', { id: noteId, tenant_id: tenantId, applied_anamnesis_id: appliedId, content_ciphertext: note.ciphertext, content_nonce: note.nonce, content_key_version: note.keyVersion });
  await insert('clinic_site_slugs', { slug: siteSlug, tenant_id: tenantId, published_at: past(30) });
  await insert('clinic_sites', { tenant_id: tenantId, slug: siteSlug, published: true, title: 'Site em uso', whatsapp: '5585999990000' });
}

integration('migrations da 2.1 sobre um banco da 2.0 em uso', () => {
  beforeAll(async () => {
    assertSafeIntegrationDatabase();
    workdir = await mkdtemp(join(tmpdir(), 'clinicare-20-'));
    await cp(MIGRATIONS, workdir, { recursive: true });
    const journalPath = join(workdir, 'meta/_journal.json');
    const journal = JSON.parse(await readFile(journalPath, 'utf8')) as { entries: Array<{ idx: number; tag: string }> };
    journal.entries = journal.entries.filter((entry) => entry.idx <= LAST_OF_2_0);
    expect(journal.entries.at(-1)!.tag).toBe('0053_application_map');
    await writeFile(journalPath, JSON.stringify(journal));

    await admin(`create database "${database}"`);
    process.env.DATABASE_URL = urlOf(database);
    process.env.MIGRATIONS_FOLDER = workdir;
    await migrateDatabase();
    await seed();
    for (const table of TABLES) {
      const columns = (await query(
        "select column_name from information_schema.columns where table_schema = 'clinicare' and table_name = $1 order by ordinal_position", [table],
      )).rows.map((row) => row.column_name as string);
      before[table] = { columns, rows: await rowsOf(table, columns) };
    }
    delete process.env.MIGRATIONS_FOLDER;
  }, 120_000);

  afterAll(async () => {
    if (originalFolder === undefined) delete process.env.MIGRATIONS_FOLDER;
    else process.env.MIGRATIONS_FOLDER = originalFolder;
    await admin(`drop database if exists "${database}" with (force)`);
    process.env.DATABASE_URL = originalUrl;
    if (workdir) await rm(workdir, { recursive: true, force: true });
  });

  it('aplica sem erro e preserva contagens e valores', async () => {
    const applied = async () => Number((await query('select count(*) from clinicare.__drizzle_migrations')).rows[0].count);
    expect(await applied()).toBe(LAST_OF_2_0 + 1);
    await migrateDatabase();
    expect(await applied()).toBeGreaterThanOrEqual(64);
    for (const table of TABLES) {
      expect(before[table]!.rows.length).toBeGreaterThan(0);
      expect({ table, rows: await rowsOf(table, before[table]!.columns) }).toEqual({ table, rows: before[table]!.rows as string[] });
    }
    // O que a 2.1 acrescenta começa neutro.
    const fresh = await query('select (select count(*) from clinicare.followup_installments) as installments, (select count(*) from clinicare.quotes) as quotes, (select count(*) from clinicare.appointments where fit_in) as fit_ins, (select count(*) from clinicare.payments where appointment_id is not null) as linked_payments');
    expect(fresh.rows[0]).toEqual({ installments: '0', quotes: '0', fit_ins: '0', linked_payments: '0' });
  }, 120_000);

  it('o pagamento antigo não muda de vínculo, e o novo só liga a agendamento da própria clínica', async () => {
    const appointmentId = (await query("select id from clinicare.appointments where tenant_id = $1 and status = 'planned' and deleted_at is null", [tenantId])).rows[0].id as string;
    await expect(query('update clinicare.payments set appointment_id = $1 where tenant_id = $2', [appointmentId, tenantId])).rejects.toMatchObject({ code: '55000' });

    const otherTenant = id(), otherPatient = id(), foreign = id();
    await insert('tenants', { id: otherTenant, name: 'Outra clínica' });
    await insert('patients', { id: otherPatient, tenant_id: otherTenant, full_name: 'Paciente de fora' });
    await insert('appointments', { id: foreign, tenant_id: otherTenant, patient_id: otherPatient, starts_at: past(1), ends_at: new Date() });
    const linked = (appointment: string) => insert('payments', { id: id(), tenant_id: tenantId, followup_id: followup.cancelled, amount_cents: 100, method: 'pix', appointment_id: appointment });
    await expect(linked(foreign)).rejects.toMatchObject({ code: '23503' });
    await linked(appointmentId);
  });

  it('o que já existia aceita o encerramento: observação presa à clínica, endereço reservado sem dono', async () => {
    const operator = `operador-${id()}@example.test`;
    await insert('platform_admins', { id: id(), name: 'Operador', email: operator, password_hash: 'sem-login', active: true });
    expect((await query('select count(*) from clinicare.clinic_closures')).rows[0].count).toBe('0');

    // A observação continua imutável; só a transação que nomeia a clínica dela pode apagá-la.
    const remove = () => query('delete from clinicare.applied_anamnesis_notes where id = $1', [noteId]);
    await expect(remove()).rejects.toMatchObject({ code: '55000' });
    await expect(query('update clinicare.applied_anamnesis_notes set content_key_version = 2 where id = $1', [noteId])).rejects.toMatchObject({ code: '55000' });

    await closeClinic({ tenantId, request: 'pedido da clínica', operator });
    expect(await closureStatus(tenantId)).toMatchObject({ state: 'encerrada', patients: 3 });
    await reopenClinic({ tenantId, operator });

    const client = await getDatabasePool().connect();
    try {
      await client.query('begin');
      await client.query("select set_config('app.purging_clinic', $1, true)", [tenantId]);
      expect((await client.query('delete from clinicare.applied_anamnesis_notes where id = $1', [noteId])).rowCount).toBe(1);
      // O endereço publicado pode ficar sem dono, depois que o site sai.
      await client.query('delete from clinicare.clinic_sites where tenant_id = $1', [tenantId]);
      expect((await client.query('update clinicare.clinic_site_slugs set tenant_id = null where slug = $1', [siteSlug])).rowCount).toBe(1);
    } finally {
      await client.query('rollback');
      client.release();
    }
    await expect(query('insert into clinicare.clinic_site_slugs (slug, tenant_id) values ($1, null)', [`sem-dono-${tenantId.slice(0, 8)}`])).rejects.toMatchObject({ code: '23514' });
  });

  it('um saldo antigo aparece sem vencimento, e não como atraso', async () => {
    const session = { tenantId, userId, permissions: permissionsFor('admin') } as never;
    const list = (status: string) => listReceivables(session, { status });
    expect((await list('overdue')).items).toEqual([]);
    expect((await list('upcoming')).items).toEqual([]);
    // 10.000 − 4.000 (avulso) + 18.000 − 5.000 (combo) + 36.000 − 12.000 (plano); o pagamento excluído não conta.
    expect((await list('undated')).items).toMatchObject([{ patient: { id: patient.owing }, amountCents: 43_000, dueOn: null }]);
    const radar = await getRecovery(tenantId);
    const radarList = (type: string) => radar.lists.find((entry) => entry.type === type)!;
    expect(radarList('overdue_installment')).toMatchObject({ available: true, total: 0, items: [] });
    expect(radarList('open_balance').items.map((item: any) => item.followupId).sort()).toEqual([followup.procedure, followup.combo, followup.plan].sort());
  });
});
