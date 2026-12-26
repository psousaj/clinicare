/**
 * Apagamento de uma clínica (ADR 0027). A primeira metade prova o que NÃO é apagado: em todos esses casos, nenhuma
 * linha e nenhum objeto mudam, e o encerramento não passa a "apagando".
 */
import { afterAll, beforeAll, expect, it, spyOn } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import {
  authAccounts, authSessions, authUsers, authVerifications, clinicAuditLog, clinicClosures, clinicSites, clinicSiteSlugs, closeDatabase, crmOpportunities,
  documentCleanupJobs, getDatabase, migrateDatabase, patients, platformAdmins, tenants, userTenantMemberships,
} from '@clinicare/db';
import { reactivateTenant } from './admin-commands';
import { app } from './app';
import { closureStatus, reopenClinic } from './clinic-closure';
import { CLINIC_TABLES } from './clinic-data-map';
import { eraseClinic, type EraseConfirm } from './clinic-erase';
import { checkSiteSlug } from './clinic-site-editor';
import { retryDocumentCleanupJobs } from './clinical';
import { runDocumentCleanupRound } from './document-cleanup';
import { exportClinic } from './clinic-export';
import { clinicSnapshot, closedClinic, keysUnder, newClinic, newOperator, removeSeededClinics, seedWhatsapp } from './clinic-fixtures';
import { assertSafeIntegrationDatabase, integration } from './integration-support';
import { runManage } from './manage';
import * as storageModule from './storage';
import { storageOrphans } from './storage-orphans';

const tenantIds: string[] = [];
let operator: Awaited<ReturnType<typeof newOperator>>;
let neighbor: Awaited<ReturnType<typeof closedClinic>>;

type Clinic = Awaited<ReturnType<typeof closedClinic>>;
const clinicOf = async (tag: string, options?: Parameters<typeof closedClinic>[2]) => {
  const clinic = await closedClinic(tag, operator, options);
  tenantIds.push(clinic.tenantId);
  return clinic;
};
const yes = (clinic: { name: string }) => async () => ({ clinicName: clinic.name, word: 'APAGAR' });
const erase = (clinic: { tenantId: string; name: string }, confirm: EraseConfirm = yes(clinic), extra: { acceptMissingFiles?: boolean; operator?: string } = {}) =>
  eraseClinic({ tenantId: clinic.tenantId, operator: operator.email, ...extra }, confirm);

/** Roda `attempt`, que tem de ser recusado com `code`, e confere que nada da clínica mudou. */
async function refuses(clinic: { tenantId: string }, code: string, attempt: () => Promise<unknown>) {
  const before = await clinicSnapshot(clinic.tenantId);
  await expect(attempt()).rejects.toMatchObject({ code });
  expect(await clinicSnapshot(clinic.tenantId)).toEqual(before);
}

integration('apagar uma clínica: o que não apaga', () => {
  beforeAll(async () => {
    assertSafeIntegrationDatabase();
    await migrateDatabase();
    operator = await newOperator();
    neighbor = await clinicOf('vizinha');
  }, 120_000);

  afterAll(async () => {
    await removeSeededClinics(tenantIds);
    await getDatabase().delete(platformAdmins).where(eq(platformAdmins.id, operator.id));
  }, 60_000);

  it('sem encerramento em aberto', async () => {
    const clinic = await clinicOf('reaberta');
    await reopenClinic({ tenantId: clinic.tenantId, operator: operator.email });
    await refuses(clinic, 'CLOSURE_REQUIRED', () => erase(clinic));
  }, 60_000);

  it('antes de vencer a carência', async () => {
    const clinic = await clinicOf('cedo', { closedDaysAgo: 59 });
    await refuses(clinic, 'GRACE_PERIOD', () => erase(clinic));
  }, 60_000);

  it('sem exportação, e sem a confirmação de entrega', async () => {
    const unexported = await clinicOf('sem-exportacao', { export: false });
    await refuses(unexported, 'EXPORT_REQUIRED', () => erase(unexported));
    const undelivered = await clinicOf('sem-entrega', { deliver: false });
    await refuses(undelivered, 'DELIVERY_REQUIRED', () => erase(undelivered));
  }, 60_000);

  it('sem paciente mas com o funil preenchido, ainda exige a cópia', async () => {
    const clinic = await newClinic('funil');
    tenantIds.push(clinic.tenantId);
    await getDatabase().insert(crmOpportunities).values({ tenantId: clinic.tenantId, name: 'Só interessada', origin: 'site', createdByUserId: clinic.actor.userId, position: 0 });
    const { closeClinic } = await import('./clinic-closure');
    await closeClinic({ tenantId: clinic.tenantId, request: 'pedido', operator: operator.email }, new Date(Date.now() - 61 * 86_400_000));
    await refuses(clinic, 'EXPORT_REQUIRED', () => erase(clinic));
    expect(await closureStatus(clinic.tenantId)).toMatchObject({ patients: 0, opportunities: 1, pending: ['EXPORT_REQUIRED', 'DELIVERY_REQUIRED'] });
  }, 60_000);

  it('com arquivo faltando na exportação, sem --accept-missing-files', async () => {
    const clinic = await clinicOf('faltas');
    await getDatabase().update(clinicClosures).set({ exportMissingFiles: [`foto:${randomUUID()}`] }).where(eq(clinicClosures.tenantId, clinic.tenantId));
    await refuses(clinic, 'EXPORT_HAS_GAPS', () => erase(clinic));
  }, 60_000);

  it('com a clínica desbloqueada por fora', async () => {
    const clinic = await clinicOf('ativa');
    await getDatabase().update(tenants).set({ active: true }).where(eq(tenants.id, clinic.tenantId));
    await refuses(clinic, 'CLINIC_ACTIVE', () => erase(clinic));
  }, 60_000);

  it('sem o nome exato da clínica e a palavra APAGAR, e sem operador válido', async () => {
    const clinic = await clinicOf('confirma');
    for (const [clinicName, word] of [['', ''], [clinic.name, 'apagar'], [clinic.name, ''], [neighbor.name, 'APAGAR'], [clinic.name.toUpperCase(), 'APAGAR']]) {
      await refuses(clinic, 'CONFIRMATION_MISMATCH', () => erase(clinic, async () => ({ clinicName: clinicName!, word: word! })));
    }
    await refuses(clinic, 'OPERATOR_INVALID', () => erase(clinic, yes(clinic), { operator: 'ninguem@example.test' }));
  }, 60_000);

  it('pela CLI sem terminal, com ou sem atalho em opção, variável ou entrada redirecionada', async () => {
    const clinic = await clinicOf('sem-tty');
    const args = ['tenant', 'erase', '--tenant-id', clinic.tenantId, '--operator', operator.email];
    await refuses(clinic, 'INTERACTIVE_REQUIRED', () => runManage(args));
    const before = await clinicSnapshot(clinic.tenantId);
    const child = Bun.spawn(['bun', `${import.meta.dir}/manage.ts`, ...args, '--yes', '--force', '--confirm', 'APAGAR', '--name', clinic.name], {
      env: { ...process.env, CONFIRM: 'APAGAR', CLINIC_NAME: clinic.name, FORCE: '1' },
      stdin: new TextEncoder().encode(`${clinic.name}\nAPAGAR\n`), stdout: 'pipe', stderr: 'pipe',
    });
    expect(await child.exited).toBe(1);
    expect((await new Response(child.stderr).text()).split(':')[0]).toBe('INTERACTIVE_REQUIRED');
    expect(await clinicSnapshot(clinic.tenantId)).toEqual(before);
  }, 60_000);

  it('quando um arquivo dela é citado por outra clínica ou por uma conta de fora', async () => {
    const clinic = await clinicOf('compartilhada');
    const db = getDatabase();
    const [theirs] = await db.select({ logo: tenants.logoObjectKey }).from(tenants).where(eq(tenants.id, neighbor.tenantId));
    // Cadastro de outra clínica.
    await db.update(tenants).set({ logoObjectKey: clinic.level.logoKey }).where(eq(tenants.id, neighbor.tenantId));
    await refuses(clinic, 'OBJECT_SHARED', () => erase(clinic));
    await db.update(tenants).set({ logoObjectKey: theirs!.logo }).where(eq(tenants.id, neighbor.tenantId));
    // Foto de uma conta que fica.
    await db.update(authUsers).set({ photoObjectKey: clinic.seeded.originalKey }).where(eq(authUsers.id, neighbor.actor.userId));
    await refuses(clinic, 'OBJECT_SHARED', () => erase(clinic));
    await db.update(authUsers).set({ photoObjectKey: null }).where(eq(authUsers.id, neighbor.actor.userId));
    // Objeto que só está no prefixo da clínica, citado pela fila de outra (lista em jsonb).
    const loose = storageModule.newObjectKey({ tenantId: clinic.tenantId, kind: 'site' });
    await storageModule.uploadObjectBytes(loose, new Uint8Array([1]));
    const [job] = await db.insert(documentCleanupJobs).values({ tenantId: neighbor.tenantId, objectKeys: [loose], status: 'pending' }).returning({ id: documentCleanupJobs.id });
    await refuses(clinic, 'OBJECT_SHARED', () => erase(clinic));
    await db.delete(documentCleanupJobs).where(eq(documentCleanupJobs.id, job!.id));
  }, 60_000);

  it('com tabela sem classificação ou ciclo novo, antes de pedir confirmação', async () => {
    const clinic = await clinicOf('esquema');
    let asked = 0;
    const confirm = async () => { asked += 1; return { clinicName: clinic.name, word: 'APAGAR' }; };
    const db = getDatabase();
    await db.execute(sql`create table nova_com_clinica (tenant_id uuid)`);
    try {
      await refuses(clinic, 'TABLE_UNCLASSIFIED', () => erase(clinic, confirm));
    } finally {
      await db.execute(sql`drop table nova_com_clinica`);
    }
    await db.execute(sql`alter table procedures add column ciclo_de_teste uuid references followup_items (id)`);
    try {
      await refuses(clinic, 'FK_CYCLE', () => erase(clinic, confirm));
    } finally {
      await db.execute(sql`alter table procedures drop column ciclo_de_teste`);
    }
    expect(asked).toBe(0);
  }, 60_000);

  it('quando a condição muda enquanto a confirmação é digitada', async () => {
    const reopened = await clinicOf('reabre-no-meio');
    await expect(erase(reopened, async () => {
      await reopenClinic({ tenantId: reopened.tenantId, operator: operator.email });
      return { clinicName: reopened.name, word: 'APAGAR' };
    })).rejects.toMatchObject({ code: 'CLOSURE_REQUIRED' });
    expect(await closureStatus(reopened.tenantId)).toMatchObject({ state: 'ativa', patients: 1 });

    const exported = await clinicOf('reexporta-no-meio');
    const { mkdtemp, rm } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const out = await mkdtemp(`${tmpdir()}/clinicare-apagar-`);
    try {
      await expect(erase(exported, async () => {
        await exportClinic({ tenantId: exported.tenantId, out, operator: operator.email });
        return { clinicName: exported.name, word: 'APAGAR' };
      })).rejects.toMatchObject({ code: 'DELIVERY_REQUIRED' });
    } finally {
      await rm(out, { recursive: true, force: true });
    }
    expect(await closureStatus(exported.tenantId)).toMatchObject({ state: 'exportada', patients: 1, eraseStartedAt: null });
  }, 60_000);

  it('no banco, quando a condição muda depois do storage', async () => {
    const clinic = await clinicOf('muda-depois');
    const before = await clinicSnapshot(clinic.tenantId);
    const real = storageModule.deleteObject;
    let flipped = false;
    const spy = spyOn(storageModule, 'deleteObject').mockImplementation(async (key) => {
      if (!flipped) {
        flipped = true;
        await getDatabase().update(tenants).set({ active: true }).where(eq(tenants.id, clinic.tenantId));
      }
      return real(key);
    });
    try {
      await expect(erase(clinic)).rejects.toMatchObject({ code: 'CLINIC_ACTIVE' });
    } finally {
      spy.mockRestore();
    }
    const after = await clinicSnapshot(clinic.tenantId);
    for (const table of Object.keys(before.rows)) {
      if (table !== 'tenants' && table !== 'clinic_closures') expect([table, after.rows[table]]).toEqual([table, before.rows[table]!]);
    }
  }, 60_000);
});

// O que é apagado

const count = async (table: string, tenantId: string) =>
  Number(((await getDatabase().execute(sql`select count(*)::int as total from ${sql.identifier(table)} where tenant_id = ${tenantId}`)).rows[0] as { total: number }).total);

const put = async (key: string) => {
  await storageModule.uploadObjectBytes(key, new TextEncoder().encode(key));
  return key;
};

async function member(tenantIds_: string[], name: string, id: string = randomUUID()) {
  const db = getDatabase();
  const photo = await put(storageModule.newObjectKey({ userId: id, kind: 'foto' }));
  await db.insert(authUsers).values({ id, name, email: `integration-${randomUUID()}@example.test`, emailVerified: true, photoObjectKey: photo });
  await db.insert(authAccounts).values({ id: randomUUID(), accountId: id, providerId: 'credential', userId: id, password: 'hash-de-teste' });
  await db.insert(authSessions).values({ id: randomUUID(), userId: id, token: randomUUID(), expiresAt: new Date(Date.now() + 3_600_000) });
  await db.insert(authVerifications).values({ id: randomUUID(), identifier: `reset-password:${randomUUID()}`, value: id, expiresAt: new Date(Date.now() + 3_600_000) });
  for (const tenantId of tenantIds_) await db.insert(userTenantMemberships).values({ userId: id, tenantId, role: 'professional' });
  return { id, photo };
}

async function accountRows(userId: string) {
  const db = getDatabase();
  return {
    user: (await db.select().from(authUsers).where(eq(authUsers.id, userId))).length,
    account: (await db.select().from(authAccounts).where(eq(authAccounts.userId, userId))).length,
    session: (await db.select().from(authSessions).where(eq(authSessions.userId, userId))).length,
    verification: (await db.select().from(authVerifications).where(eq(authVerifications.value, userId))).length,
  };
}
const GONE = { user: 0, account: 0, session: 0, verification: 0 };
const KEPT = { user: 1, account: 1, session: 1, verification: 1 };

/** Roda o comando num pseudo-terminal e responde a cada pergunta quando ela aparece. */
const PTY = `
import json, os, pty, sys
answers = json.loads(sys.argv[1])
pid, fd = pty.fork()
if pid == 0:
    os.execvp(sys.argv[2], sys.argv[2:])
out = b''
seen = 0
while True:
    try:
        data = os.read(fd, 4096)
    except OSError:
        break
    if not data:
        break
    out += data
    if answers and answers[0][0].encode() in out[seen:]:
        os.write(fd, (answers.pop(0)[1] + '\\r').encode())
        seen = len(out)
sys.stdout.buffer.write(out)
sys.exit(os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1]))
`;
async function inTerminal(args: string[], answers: Array<[string, string]>) {
  const child = Bun.spawn(['python3', '-c', PTY, JSON.stringify(answers), 'bun', `${import.meta.dir}/manage.ts`, ...args], { env: process.env, stdout: 'pipe', stderr: 'pipe' });
  const output = await new Response(child.stdout).text();
  return { code: await child.exited, output: output.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').replace(/\r/g, '') };
}

integration('apagar uma clínica: o que apaga', () => {
  beforeAll(async () => {
    assertSafeIntegrationDatabase();
    await migrateDatabase();
    operator = await newOperator();
    tenantIds.length = 0;
    neighbor = await clinicOf('vizinha-de-quem-apaga');
  }, 120_000);

  afterAll(async () => {
    const slugs = sql`delete from clinic_site_slugs where tenant_id is null`;
    await getDatabase().execute(slugs);
    await removeSeededClinics(tenantIds);
    await getDatabase().delete(platformAdmins).where(eq(platformAdmins.id, operator.id));
    await closeDatabase();
  }, 60_000);

  it('leva todas as linhas e todos os arquivos dela, e não muda nada da vizinha', async () => {
    const db = getDatabase();
    const clinic = await clinicOf('alvo');
    const { tenantId } = clinic;
    // Contas: uma só desta clínica, uma das duas, uma só citada pela auditoria da outra.
    const exclusive = await member([tenantId], 'Só daqui');
    const both = await member([tenantId, neighbor.tenantId], 'Das duas');
    const cited = await member([tenantId], 'Citada pela outra');
    await db.insert(userTenantMemberships).values({ userId: cited.id, tenantId: neighbor.tenantId, role: 'reception', active: false });
    await db.insert(clinicAuditLog).values({ tenantId: neighbor.tenantId, actorUserId: cited.id, action: 'clinic.profile.update', targetType: 'clinic', targetId: neighbor.tenantId, detail: {} });
    await db.delete(userTenantMemberships).where(and(eq(userTenantMemberships.userId, cited.id), eq(userTenantMemberships.tenantId, neighbor.tenantId)));
    // Uma conta cujo id começa como o de quem sai: os arquivos dela não podem ir junto.
    const similar = await member([neighbor.tenantId], 'Id parecido', `${exclusive.id}_2`);
    await db.insert(authVerifications).values({ id: randomUUID(), identifier: `clinic-invitation-tenant:${tenantId}`, value: '1', expiresAt: new Date(Date.now() + 3_600_000) });
    // Envios abandonados: um no prefixo da clínica e um no da conta que sai.
    // O de paciente fica fundo no caminho; o prefixo da clínica tem de alcançá-lo.
    const abandoned = await put(storageModule.newObjectKey({ tenantId, patientId: randomUUID(), kind: 'anexos' }));
    const abandonedPhoto = await put(storageModule.newObjectKey({ userId: exclusive.id, kind: 'foto' }));
    const [site] = await db.select().from(clinicSites).where(eq(clinicSites.tenantId, tenantId));
    await db.insert(clinicSiteSlugs).values({ slug: `nunca-no-ar-${tenantId.slice(0, 8)}`, tenantId });

    // O WhatsApp é desconectado antes de tudo, num WuzAPI que aceita o logout e a exclusão.
    await seedWhatsapp(tenantId);
    const wuzapi = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => Response.json({ code: 200, data: {}, success: true }) });
    const environment = { url: process.env.WHATSAPP_API_URL, token: process.env.WHATSAPP_ADMIN_TOKEN };
    Object.assign(process.env, { WHATSAPP_API_URL: `http://127.0.0.1:${wuzapi.port}`, WHATSAPP_ADMIN_TOKEN: 'teste' });

    for (const table of Object.keys(CLINIC_TABLES)) expect([table, (await count(table, tenantId)) > 0]).toEqual([table, true]);
    const own = await clinicSnapshot(tenantId);
    const theirs = await clinicSnapshot(neighbor.tenantId);
    const ownKeys = [...Object.keys(own.objects).filter((key) => key !== both.photo && key !== cited.photo), abandonedPhoto];
    const bucketBefore = await keysUnder();
    const patientIds = (await db.select({ id: patients.id }).from(patients).where(eq(patients.tenantId, tenantId))).map((row) => row.id);

    const receipt = await erase(clinic).finally(async () => {
      for (const [name, value] of [['WHATSAPP_API_URL', environment.url], ['WHATSAPP_ADMIN_TOKEN', environment.token]] as const) {
        if (value === undefined) delete process.env[name]; else process.env[name] = value;
      }
      await wuzapi.stop(true);
    });

    for (const table of Object.keys(CLINIC_TABLES)) {
      if (table !== 'clinic_closures') expect([table, await count(table, tenantId)]).toEqual([table, 0]);
    }
    expect(await db.select().from(tenants).where(eq(tenants.id, tenantId))).toEqual([]);
    for (const userId of [clinic.actor.userId, clinic.professionalId, exclusive.id]) expect(await accountRows(userId)).toEqual(GONE);
    expect(await accountRows(both.id)).toEqual(KEPT);
    expect(await accountRows(cited.id)).toEqual(KEPT);
    expect(await accountRows(similar.id)).toEqual(KEPT);
    expect((await db.select().from(authVerifications).where(eq(authVerifications.identifier, `clinic-invitation-tenant:${tenantId}`)))).toEqual([]);

    // Do bucket saíram exatamente os arquivos dela.
    const bucketAfter = new Set(await keysUnder());
    expect(ownKeys.filter((key) => bucketAfter.has(key))).toEqual([]);
    expect(bucketBefore.filter((key) => !bucketAfter.has(key)).filter((key) => !ownKeys.includes(key))).toEqual([]);
    expect(await keysUnder(`clinicas/${tenantId}/`)).toEqual([]);
    for (const key of [both.photo, cited.photo, similar.photo]) expect(bucketAfter.has(key)).toBe(true);
    expect(bucketAfter.has(abandoned)).toBe(false);

    // A vizinha, linha a linha e objeto a objeto, inclusive a conta que é das duas.
    expect(await clinicSnapshot(neighbor.tenantId)).toEqual(theirs);

    // O endereço publicado fica sem dono e não é tomado; o que nunca foi ao ar some.
    const slugs = await db.select().from(clinicSiteSlugs).where(sql`${clinicSiteSlugs.slug} in (${site!.slug}, ${`nunca-no-ar-${tenantId.slice(0, 8)}`})`);
    expect(slugs.map((row) => [row.slug, row.tenantId])).toEqual([[site!.slug, null]]);
    expect(await checkSiteSlug(neighbor.tenantId, site!.slug)).toMatchObject({ available: false, problem: 'taken' });
    expect((await app.request(`/c/${site!.slug}`)).status).toBe(404);

    expect(receipt).toMatchObject({ tenantId, clinicName: clinic.name, state: 'apagada', operator: operator.email, requestReference: 'pedido alvo', deliveryReference: 'protocolo alvo', leftoverUnderPrefix: 0 });
    expect(receipt.erasedCounts).toMatchObject({ users: 3, missingFilesAccepted: 0 });
    expect(receipt.erasedCounts!.rows).toMatchObject({ patients: patientIds.length, releasedSiteAddresses: 1, platform_admin_audit_log: 1 });
    expect(receipt.erasedCounts!.objects).toBe(ownKeys.length);

    // O que sobrevive não diz nada de paciente.
    const [record] = await db.select().from(clinicClosures).where(eq(clinicClosures.tenantId, tenantId));
    const kept = JSON.stringify([record, receipt]);
    for (const value of [...patientIds, 'Titular alvo', 'titular-', '5585988887777', clinic.email]) expect([value, kept.includes(value)]).toEqual([value, false]);
    expect(await closureStatus(tenantId)).toMatchObject({ state: 'apagada', clinicName: clinic.name, patients: 0, opportunities: 0, pending: [] });
    await expect(erase(clinic)).rejects.toMatchObject({ code: 'TENANT_NOT_FOUND' });
    await expect(reopenClinic({ tenantId, operator: operator.email })).rejects.toMatchObject({ code: 'ERASE_STARTED' });
  }, 120_000);

  it('dispensa exportação e entrega sem paciente nem funil, e aceita faltas só com a opção', async () => {
    const empty = await newClinic('vazia');
    tenantIds.push(empty.tenantId);
    const { closeClinic } = await import('./clinic-closure');
    await closeClinic({ tenantId: empty.tenantId, request: 'pedido', operator: operator.email }, new Date(Date.now() - 61 * 86_400_000));
    expect(await erase(empty)).toMatchObject({ state: 'apagada', deliveredAt: null, erasedCounts: { users: 1 } });

    const gaps = await clinicOf('com-faltas');
    await getDatabase().update(clinicClosures).set({ exportMissingFiles: [`foto:${randomUUID()}`] }).where(eq(clinicClosures.tenantId, gaps.tenantId));
    expect(await erase(gaps, yes(gaps), { acceptMissingFiles: true })).toMatchObject({ state: 'apagada', erasedCounts: { missingFilesAccepted: 1 } });
  }, 120_000);

  it('com o storage falhando no meio, deixa o banco inteiro; repetir conclui', async () => {
    const clinic = await clinicOf('falha-no-storage');
    const before = await clinicSnapshot(clinic.tenantId);
    const real = storageModule.deleteObject;
    let calls = 0;
    const spy = spyOn(storageModule, 'deleteObject').mockImplementation(async (key) => {
      calls += 1;
      if (calls === 15) throw Object.assign(new Error('storage fora do ar'), { name: 'ServiceUnavailable' });
      return real(key);
    });
    try {
      await expect(erase(clinic)).rejects.toMatchObject({ code: 'STORAGE_INCOMPLETE' });
    } finally {
      spy.mockRestore();
    }
    const after = await clinicSnapshot(clinic.tenantId);
    for (const table of Object.keys(before.rows)) if (table !== 'clinic_closures') expect([table, after.rows[table]]).toEqual([table, before.rows[table]!]);
    const gone = Object.keys(before.objects).filter((key) => before.objects[key] !== 'ausente' && after.objects[key] === 'ausente');
    expect(gone.length).toBeGreaterThan(0);
    expect(Object.values(after.objects).filter((value) => value !== 'ausente').length).toBeGreaterThan(0);
    expect(await closureStatus(clinic.tenantId)).toMatchObject({ state: 'apagando', active: false });
    await expect(reopenClinic({ tenantId: clinic.tenantId, operator: operator.email })).rejects.toMatchObject({ code: 'ERASE_STARTED' });
    await expect(reactivateTenant(clinic.tenantId)).rejects.toMatchObject({ code: 'TENANT_CLOSING' });

    // De novo, com confirmação nova.
    await expect(erase(clinic, async () => ({ clinicName: clinic.name, word: '' }))).rejects.toMatchObject({ code: 'CONFIRMATION_MISMATCH' });
    let resuming: boolean | undefined;
    expect(await erase(clinic, async (preview) => { resuming = preview.resuming; return { clinicName: clinic.name, word: 'APAGAR' }; })).toMatchObject({ state: 'apagada', leftoverUnderPrefix: 0 });
    expect(resuming).toBe(true);
    expect((await keysUnder()).filter((key) => key in before.objects)).toEqual([]);
  }, 120_000);

  it('com o banco falhando no meio da transação, não perde nenhuma linha; repetir conclui', async () => {
    const clinic = await clinicOf('falha-no-banco');
    const db = getDatabase();
    const before = await clinicSnapshot(clinic.tenantId);
    // `patients` é das últimas tabelas: a essa altura quase tudo já foi apagado dentro da transação.
    await db.execute(sql`create function falha_de_teste() returns trigger language plpgsql as $$ begin raise exception 'falha injetada'; end $$`);
    await db.execute(sql.raw(`create trigger falha_de_teste before delete on patients for each row when (old.tenant_id = '${clinic.tenantId}') execute function falha_de_teste()`));
    try {
      await expect(erase(clinic)).rejects.toMatchObject({ cause: expect.objectContaining({ message: 'falha injetada' }) });
    } finally {
      await db.execute(sql`drop trigger falha_de_teste on patients`);
      await db.execute(sql`drop function falha_de_teste()`);
    }
    const after = await clinicSnapshot(clinic.tenantId);
    for (const table of Object.keys(before.rows)) if (table !== 'clinic_closures') expect([table, after.rows[table]]).toEqual([table, before.rows[table]!]);
    expect((await closureStatus(clinic.tenantId)).state).toBe('apagando');
    expect(await erase(clinic)).toMatchObject({ state: 'apagada' });
  }, 120_000);

  it('reabrir e apagar ao mesmo tempo: só um vence, sem meio-termo', async () => {
    const outcomes: string[] = [];
    for (const delay of [0, 15, 60]) {
      const clinic = await clinicOf(`corrida-${delay}`);
      const before = await clinicSnapshot(clinic.tenantId);
      const [erased, reopened] = await Promise.allSettled([
        erase(clinic),
        Bun.sleep(delay).then(() => reopenClinic({ tenantId: clinic.tenantId, operator: operator.email })),
      ]);
      outcomes.push(`${erased.status}/${reopened.status}`);
      expect([erased.status, reopened.status].sort()).toEqual(['fulfilled', 'rejected']);
      if (reopened.status === 'fulfilled') {
        expect((erased as PromiseRejectedResult).reason).toMatchObject({ code: 'CLOSURE_REQUIRED' });
        expect((await clinicSnapshot(clinic.tenantId)).objects).toEqual(before.objects);
        expect(await count('patients', clinic.tenantId)).toBe(1);
      } else {
        expect((reopened as PromiseRejectedResult).reason).toMatchObject({ code: 'ERASE_STARTED' });
        expect(await count('patients', clinic.tenantId)).toBe(0);
      }
    }
    // Depois da marca não se reabre, mesmo com o storage ainda no meio.
    const clinic = await clinicOf('reabre-no-storage');
    const real = storageModule.deleteObject;
    let attempt: Promise<unknown> | undefined;
    const spy = spyOn(storageModule, 'deleteObject').mockImplementation(async (key) => {
      attempt ??= reopenClinic({ tenantId: clinic.tenantId, operator: operator.email }).catch((error) => error);
      await attempt;
      return real(key);
    });
    try {
      expect(await erase(clinic)).toMatchObject({ state: 'apagada' });
    } finally {
      spy.mockRestore();
    }
    expect(await attempt).toMatchObject({ code: 'ERASE_STARTED' });
  }, 180_000);

  it('dois apagamentos ao mesmo tempo: um só roda', async () => {
    const clinic = await clinicOf('dois');
    let asked = 0;
    const confirm = async () => { asked += 1; return { clinicName: clinic.name, word: 'APAGAR' }; };
    const results = await Promise.allSettled([erase(clinic, confirm), erase(clinic, confirm)]);
    expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect((results.find((result) => result.status === 'rejected') as PromiseRejectedResult).reason).toMatchObject({ code: 'ERASE_RUNNING' });
    expect(asked).toBe(1);
  }, 60_000);

  it('a limpeza periódica rodando junto não atrapalha nem traz nada de volta', async () => {
    const clinic = await clinicOf('limpeza');
    const db = getDatabase();
    const { queued } = clinic.level;
    const round = () => runDocumentCleanupRound(async (tenantId) => (tenantId === clinic.tenantId ? retryDocumentCleanupJobs(tenantId) : []));
    // A limpeza pega o trabalho e fica parada apagando o objeto enquanto o apagamento da clínica acontece inteiro.
    const real = storageModule.deleteObject;
    let release!: () => void, started!: () => void, held = false;
    const blocked = new Promise<void>((resolve) => { release = resolve; });
    const claimed = new Promise<void>((resolve) => { started = resolve; });
    const spy = spyOn(storageModule, 'deleteObject').mockImplementation(async (key) => {
      if (key === queued && !held) {
        held = true;
        started();
        await blocked;
      }
      return real(key);
    });
    try {
      const running = round();
      await claimed;
      expect(await erase(clinic)).toMatchObject({ state: 'apagada' });
      release();
      expect(await running).toMatchObject({ failedClinics: 0 });
    } finally {
      release();
      spy.mockRestore();
    }
    expect(await db.select().from(documentCleanupJobs).where(eq(documentCleanupJobs.tenantId, clinic.tenantId))).toEqual([]);
    expect(await keysUnder(`${clinic.tenantId}_`)).toEqual([]);
    expect(await round()).toMatchObject({ failedClinics: 0, failedJobs: 0 });
  }, 60_000);

  it('relata no recibo o que aparecer no prefixo depois do banco, e a limpeza de órfãos o leva', async () => {
    const clinic = await clinicOf('envio-tardio');
    const late = storageModule.newObjectKey({ tenantId: clinic.tenantId, patientId: randomUUID(), kind: 'fotos-de-atendimento' });
    const real = storageModule.listObjects;
    let sent = false;
    // Um envio com URL assinada antes do encerramento que só chega depois de o banco ter sido apagado.
    const spy = spyOn(storageModule, 'listObjects').mockImplementation(async function* (prefix?: string) {
      if (!sent && !(await getDatabase().select().from(tenants).where(eq(tenants.id, clinic.tenantId))).length) {
        sent = true;
        await put(late);
      }
      yield* real(prefix);
    });
    try {
      expect(await erase(clinic)).toMatchObject({ state: 'apagada', leftoverUnderPrefix: 1 });
    } finally {
      spy.mockRestore();
    }
    const removed = await storageOrphans({ remove: true, confirm: async () => storageModule.bucket!, now: new Date(Date.now() + 25 * 3_600_000), only: (key) => key === late || key === neighbor.seeded.originalKey });
    expect(removed).toMatchObject({ deleted: 1 });
    expect(await keysUnder(`${clinic.tenantId}_`)).toEqual([]);
  }, 60_000);

  it('a conta que ganha outro vínculo durante o storage fica, com a foto e os envios dela', async () => {
    const clinic = await clinicOf('vinculo-no-meio');
    const joining = await member([clinic.tenantId], 'Entra na outra');
    const upload = await put(storageModule.newObjectKey({ userId: joining.id, kind: 'foto' }));
    const real = storageModule.deleteObject;
    let joined = false;
    const spy = spyOn(storageModule, 'deleteObject').mockImplementation(async (key) => {
      if (!joined) {
        joined = true;
        await getDatabase().insert(userTenantMemberships).values({ userId: joining.id, tenantId: neighbor.tenantId, role: 'professional' });
      }
      return real(key);
    });
    try {
      expect(await erase(clinic)).toMatchObject({ state: 'apagada', leftoverAccountObjects: [] });
    } finally {
      spy.mockRestore();
    }
    expect(await accountRows(joining.id)).toEqual(KEPT);
    const bucket = new Set(await keysUnder());
    expect([bucket.has(joining.photo), bucket.has(upload)]).toEqual([true, true]);
  }, 60_000);

  it('falha ao apagar o arquivo de uma conta, depois do banco, vai ao recibo como sobra', async () => {
    const clinic = await clinicOf('sobra-de-conta');
    const leaving = await member([clinic.tenantId], 'Sai');
    const real = storageModule.deleteObject;
    const spy = spyOn(storageModule, 'deleteObject').mockImplementation(async (key) => {
      if (key === leaving.photo) throw Object.assign(new Error('storage fora do ar'), { name: 'ServiceUnavailable' });
      return real(key);
    });
    let receipt: Awaited<ReturnType<typeof erase>>;
    try {
      receipt = await erase(clinic);
    } finally {
      spy.mockRestore();
    }
    expect(receipt).toMatchObject({ state: 'apagada', leftoverAccountObjects: [leaving.photo] });
    expect(await accountRows(leaving.id)).toEqual(GONE);
    expect(await keysUnder(`usuarios/${leaving.id}/`)).toEqual([leaving.photo]);
    await storageModule.deleteObject(leaving.photo);
  }, 60_000);

  it('pela CLI, num terminal: recusa o nome errado e apaga com o nome e APAGAR, devolvendo o recibo', async () => {
    const clinic = await clinicOf('terminal');
    const args = ['tenant', 'erase', '--tenant-id', clinic.tenantId, '--operator', operator.email];
    const before = await clinicSnapshot(clinic.tenantId);
    const wrong = await inTerminal(args, [['Digite o nome da clínica: ', 'outra clínica'], ['Digite APAGAR para confirmar: ', 'APAGAR']]);
    expect([wrong.code, wrong.output.includes('CONFIRMATION_MISMATCH: A confirmação não confere.')]).toEqual([1, true]);
    expect(await clinicSnapshot(clinic.tenantId)).toEqual(before);

    const right = await inTerminal(args, [['Digite o nome da clínica: ', clinic.name], ['Digite APAGAR para confirmar: ', 'APAGAR']]);
    expect(right.code).toBe(0);
    // O recibo numa linha e, depois da varredura do bucket, a sobra noutra.
    const [receipt, bucketLeftover] = right.output.trim().split('\n').slice(-2).map((line) => JSON.parse(line));
    expect(receipt).toMatchObject({ tenantId: clinic.tenantId, state: 'apagada', leftoverUnderPrefix: 0, leftoverAccountObjects: [] });
    expect(receipt).not.toHaveProperty('unreferencedObjectsInBucket');
    expect(bucketLeftover).toEqual({ tenantId: clinic.tenantId, unreferencedObjectsInBucket: expect.any(Number) });
    if (process.env.PRINT_RECEIPT) console.log(right.output);
  }, 60_000);
});
