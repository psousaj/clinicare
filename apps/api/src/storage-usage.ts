/**
 * Arquivos e espaço de cada clínica no bucket, medidos aqui e lidos pelo painel, que não tem credencial do storage
 * (ADR 0009). O dono de cada objeto é o mesmo de `manage storage list`: foto de perfil e arquivo sem dono não contam
 * para clínica nenhuma. Daqui só saem totais.
 */
import { sql } from 'drizzle-orm';
import { getDatabase, getDatabasePool } from '@clinicare/db';
import { logger } from './logger';
import { schedulePeriodically } from './periodic';
import { bucket, listObjects, storage } from './storage';
import { citations, ownerOf } from './storage-list';

const INTERVAL_MS = 6 * 3_600_000;
const FIRST_RUN_MS = 2 * 60 * 1000;
const LOCK = 'storage-usage';

type Total = { files: number; bytes: number };

/** Soma enquanto lista, página a página: a produção tem pouca memória, e só as citações ficam nela. */
async function totalsByClinic(pageTimeoutMs?: number) {
  const cited = await citations();
  const totals = new Map<string, Total>();
  for await (const { key, size } of listObjects(undefined, { pageTimeoutMs })) {
    const { tenantId } = ownerOf(key, cited.get(key));
    if (!tenantId) continue;
    const total = totals.get(tenantId) ?? { files: 0, bytes: 0 };
    total.files += 1;
    total.bytes += size;
    totals.set(tenantId, total);
  }
  return totals;
}

/** O relógio é o do banco, e o instante vai e volta como texto: um `Date` do JS perderia os microssegundos. */
async function databaseNow() {
  const { rows } = await getDatabase().execute(sql`select now()::text as now`);
  return (rows[0] as { now: string }).now;
}

/**
 * Um comando só, depois de a listagem inteira terminar; clínica sem arquivo grava zero. Só entra clínica que já existia
 * em `startedAt`, que vira o `measured_at`: a criada depois não teve os arquivos olhados e gravaria um zero falso. Clínica travada com `for update`
 * (apagamento ou encerramento em curso) é pulada em vez de esperada e fica com a medição anterior: a medição nunca
 * espera um apagamento, e a clínica apagada no meio não vira erro de chave estrangeira.
 */
async function save(totals: Map<string, Total>, startedAt: string) {
  const measured = JSON.stringify([...totals].map(([tenantId, total]) => ({ tenantId, ...total })));
  const result = await getDatabase().execute(sql`
    with alive as materialized (select id from tenants where created_at <= ${startedAt}::timestamptz for key share skip locked)
    insert into clinic_storage_usage (tenant_id, files, bytes, measured_at)
    select alive.id, coalesce(m.files, 0), coalesce(m.bytes, 0), ${startedAt}::timestamptz
    from alive left join jsonb_to_recordset(${measured}::jsonb) as m("tenantId" uuid, files integer, bytes bigint) on m."tenantId" = alive.id
    on conflict (tenant_id) do update set files = excluded.files, bytes = excluded.bytes, measured_at = excluded.measured_at
  `);
  return result.rowCount ?? 0;
}

/** Uma medição por vez entre instâncias da API. `null` quando outra já está medindo. */
async function whileHoldingLock<T>(operation: () => Promise<T>) {
  const connection = await getDatabasePool().connect();
  // A conexão fica parada durante a listagem: se cair, não pode derrubar o processo.
  const dropped = (error: Error) => logger.warn('storage_usage.lock_connection_lost', { error: error.name });
  connection.on('error', dropped);
  let broken = false;
  try {
    const { rows } = await connection.query('select pg_try_advisory_lock(hashtextextended($1, 0)) as held', [LOCK]);
    if (!rows[0].held) return null;
    try {
      return await operation();
    } finally {
      // Descartar a conexão também solta a trava.
      await connection.query('select pg_advisory_unlock(hashtextextended($1, 0))', [LOCK]).catch(() => { broken = true; });
    }
  } finally {
    connection.off('error', dropped);
    connection.release(broken);
  }
}

/** Sem storage configurado não há o que medir. Qualquer falha lança antes de gravar, e a medição anterior fica. */
export async function measureStorageUsage({ configured = Boolean(storage && bucket), pageTimeoutMs }: { configured?: boolean; pageTimeoutMs?: number } = {}) {
  if (!configured) return { state: 'unconfigured' as const };
  const clinics = await whileHoldingLock(async () => {
    // Antes das citações: o que vier depois deste instante fica para a próxima medição.
    const startedAt = await databaseNow();
    return save(await totalsByClinic(pageTimeoutMs), startedAt);
  });
  return clinics === null ? { state: 'busy' as const } : { state: 'measured' as const, clinics };
}

/** O log leva só contagem, nome e código do erro: a mensagem pode ter chave de objeto ou dado de linha. */
export async function runStorageUsageRound(measure = measureStorageUsage) {
  try {
    const result = await measure();
    if (result.state === 'measured') logger.info('storage_usage.measured', { clinics: result.clinics });
    return result;
  } catch (error) {
    const failure = (error ?? {}) as { code?: unknown; cause?: { code?: unknown } };
    const code = [failure.code, failure.cause?.code].find((value) => typeof value === 'string');
    logger.warn('storage_usage.round_failed', { error: error instanceof Error ? error.name : 'desconhecido', ...(code ? { code } : {}) });
    return { state: 'failed' as const };
  }
}

export function startStorageUsage(env: { NODE_ENV?: string } = process.env) {
  if (env.NODE_ENV === 'test') return undefined;
  // O `bun --hot` avalia o `index.ts` de novo no mesmo processo: o agendamento anterior para antes de outro começar.
  const state = globalThis as typeof globalThis & { stopStorageUsage?: () => void };
  state.stopStorageUsage?.();
  return (state.stopStorageUsage = schedulePeriodically({
    errorEvent: 'storage_usage.round_error', initialDelayMs: FIRST_RUN_MS, intervalMs: INTERVAL_MS, run: runStorageUsageRound,
  }));
}
