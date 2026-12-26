/**
 * Execução periódica, dentro do processo da API, da fila `document_cleanup_jobs`: o que ficou para trás (envio de anexo
 * abandonado, cópia de materialização sem documento, exclusão que o storage recusou) é apagado. Várias instâncias podem
 * rodar juntas, porque cada trabalho é reservado por um `update` condicional.
 */
import { sql } from 'drizzle-orm';
import { documentCleanupJobs, getDatabase } from '@clinicare/db';
import { retryDocumentCleanupJobs } from './clinical';
import { logger } from './logger';

const INTERVAL_MS = 15 * 60 * 1000;
const FIRST_RUN_MS = 30 * 1000;

/** Uma passada pelas clínicas com trabalho vencido. O log só conta: chave de objeto e mensagem de erro ficam de fora. */
export async function runDocumentCleanupRound(processClinic = retryDocumentCleanupJobs) {
  const { status, claimExpiresAt, reservationExpiresAt, tenantId } = documentCleanupJobs;
  const clinics = await getDatabase().selectDistinct({ tenantId }).from(documentCleanupJobs).where(sql`${status} in ('pending', 'failed')
    or (${status} = 'processing' and ${claimExpiresAt} < now())
    or (${status} = 'reserved' and ${reservationExpiresAt} < now())`);
  let failedClinics = 0, failedJobs = 0;
  for (const clinic of clinics) {
    try {
      const results = await processClinic(clinic.tenantId);
      failedJobs += results.filter((result) => result.status === 'failed').length;
    } catch {
      failedClinics += 1;
    }
  }
  const summary = { clinics: clinics.length, failedClinics, failedJobs };
  if (failedClinics || failedJobs) logger.warn('document_cleanup.round_failed', summary);
  return summary;
}

/** Primeira rodada pouco depois de subir, as seguintes no intervalo, nunca duas ao mesmo tempo. Devolve como parar. */
export function scheduleDocumentCleanup({ initialDelayMs = FIRST_RUN_MS, intervalMs = INTERVAL_MS, run = runDocumentCleanupRound as () => Promise<unknown> } = {}) {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await run();
    } catch (error) {
      logger.error('document_cleanup.round_error', { error: error instanceof Error ? error.name : 'desconhecido' });
    } finally {
      running = false;
    }
  };
  const first = setTimeout(tick, initialDelayMs);
  const every = setInterval(tick, intervalMs);
  // Os temporizadores não seguram o processo aberto.
  first.unref();
  every.unref();
  return () => {
    clearTimeout(first);
    clearInterval(every);
  };
}

export function startDocumentCleanup(env: { NODE_ENV?: string } = process.env) {
  if (env.NODE_ENV === 'test') return undefined;
  // O `bun --hot` avalia o `index.ts` de novo no mesmo processo: o agendamento anterior para antes de outro começar.
  const state = globalThis as typeof globalThis & { stopDocumentCleanup?: () => void };
  state.stopDocumentCleanup?.();
  return (state.stopDocumentCleanup = scheduleDocumentCleanup());
}
