import { afterAll, beforeAll, expect, it, spyOn } from 'bun:test';
import { eq, inArray } from 'drizzle-orm';
import { closeDatabase, documentCleanupJobs, getDatabase, migrateDatabase } from '@clinicare/db';
import { app } from './app';
import { retryDocumentCleanupJobs } from './clinical';
import * as cleanup from './document-cleanup';
import { assertSafeIntegrationDatabase, cleanupIntegrationClinics, integration, provisionIntegrationClinic } from './integration-support';
import { logger } from './logger';
import { headObject, uploadObjectBytes } from './storage';

const tenantIds: string[] = [];
const db = () => getDatabase();
const exists = (key: string) => headObject(key).then(() => true, () => false);
const past = () => new Date(Date.now() - 60_000);
const future = () => new Date(Date.now() + 3_600_000);

async function job(tenantId: string, data: Partial<{ status: string; claimExpiresAt: Date; reservationExpiresAt: Date; claimToken: string }> = {}) {
  const key = crypto.randomUUID();
  await uploadObjectBytes(key, new TextEncoder().encode('%PDF-1.4 sobra'));
  const [row] = await db().insert(documentCleanupJobs).values({ tenantId, objectKeys: [key], ...data }).returning({ id: documentCleanupJobs.id });
  return { id: row!.id as string, key };
}
const statusOf = async (id: string) => (await db().select().from(documentCleanupJobs).where(eq(documentCleanupJobs.id, id)))[0]!.status;

integration('fila de limpeza de arquivos com PostgreSQL e storage', () => {
  beforeAll(async () => {
    assertSafeIntegrationDatabase();
    await migrateDatabase();
    for (const label of ['a', 'b']) tenantIds.push((await provisionIntegrationClinic(app, `cleanup-${label}`)).tenantId);
  }, 60_000);

  afterAll(async () => {
    if (tenantIds.length) {
      await db().delete(documentCleanupJobs).where(inArray(documentCleanupJobs.tenantId, tenantIds));
      await cleanupIntegrationClinics(tenantIds);
    }
    await closeDatabase();
  });

  it('a rodada processa o que está pendente em cada clínica e deixa o que ainda tem dono', async () => {
    const [one, two] = tenantIds as [string, string];
    const due = [
      await job(one), await job(one, { status: 'failed' }), await job(two, { status: 'processing', claimExpiresAt: past(), claimToken: 'x' }),
      await job(two, { status: 'reserved', reservationExpiresAt: past() }),
    ];
    const held = [await job(one, { status: 'reserved', reservationExpiresAt: future() }), await job(two, { status: 'processing', claimExpiresAt: future(), claimToken: 'y' })];
    const result = await cleanup.runDocumentCleanupRound();
    expect(result).toMatchObject({ failedClinics: 0, failedJobs: 0 });
    for (const { id, key } of due) expect([await statusOf(id), await exists(key)]).toEqual(['completed', false]);
    for (const { key } of held) expect(await exists(key)).toBe(true);
  });

  it('a falha numa clínica não para as outras, e o log só conta', async () => {
    const [one, two] = tenantIds as [string, string];
    const broken = await job(one), fine = await job(two);
    const warned = spyOn(logger, 'warn');
    try {
      const result = await cleanup.runDocumentCleanupRound((tenantId) => (tenantId === one ? Promise.reject(new Error(`falhou ${broken.key}`)) : retryDocumentCleanupJobs(tenantId)));
      expect(result.failedClinics).toBe(1);
      expect(JSON.stringify(warned.mock.calls)).not.toContain(broken.key);
      expect(warned).toHaveBeenCalledWith('document_cleanup.round_failed', expect.objectContaining({ failedClinics: 1 }));
    } finally {
      warned.mockRestore();
    }
    expect(await statusOf(fine.id)).toBe('completed');
    expect(await statusOf(broken.id)).toBe('pending');
  });

  it('dois executores ao mesmo tempo: cada trabalho é reservado por um só', async () => {
    const [one] = tenantIds as [string];
    const storage = await import('./storage');
    const jobs = [await job(one), await job(one), await job(one)];
    const removed = spyOn(storage, 'deleteObject');
    try {
      await Promise.all([retryDocumentCleanupJobs(one), retryDocumentCleanupJobs(one)]);
      for (const { key } of jobs) expect(removed.mock.calls.filter(([called]) => called === key)).toHaveLength(1);
    } finally {
      removed.mockRestore();
    }
  });

  it('a API liga o executor ao subir', async () => {
    const started = spyOn(cleanup, 'startDocumentCleanup').mockReturnValue(undefined);
    try {
      await import('./index');
      expect(started).toHaveBeenCalledTimes(1);
    } finally {
      started.mockRestore();
    }
  });
});
