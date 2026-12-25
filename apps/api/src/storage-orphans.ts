/**
 * Objetos do bucket que nada no banco cita (ADR 0027). Na dúvida, o objeto fica: a chave precisa estar num formato que o
 * sistema gera, a parte aleatória dela não pode aparecer em nenhuma coluna de texto ou JSON do banco, e o objeto precisa
 * ter mais de 24 horas. O bucket não pode ser dividido com outro ambiente: para este banco, os arquivos de lá são
 * órfãos.
 */
import { sql } from 'drizzle-orm';
import { getDatabase } from '@clinicare/db';
import { ClosureError } from './clinic-closure';
import { logger } from './logger';
import { bucket, deleteObject, listObjects, ORPHAN_MIN_AGE_MS } from './storage';

/** As referências são relidas antes de cada lote. */
const LOT = 100;
const PARALLEL = 10;
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
/** `<uuid>` (antes da 2.1), `<clínica>_<uuid>` ou `user_<pessoa>_<uuid>`. */
const KEY = new RegExp(`^(?:${UUID}_|user_[\\w-]+_)?(${UUID})$`, 'i');

export type OrphanPreview = { bucket: string; objects: number; referenced: number; recent: number; unrecognized: number; orphans: number; bytes: number };

/**
 * Todo UUID que aparece em alguma coluna de texto ou JSON. Mais largo que as colunas `*object_key` de propósito: uma
 * cópia da chave guardada dentro de um JSON também segura o objeto.
 */
async function referencedIds() {
  const database = getDatabase();
  const columns = (await database.execute(sql`
    select c.table_name as "table", c.column_name as "column" from information_schema.columns c
    join information_schema.tables t using (table_schema, table_name)
    where c.table_schema = current_schema() and t.table_type = 'BASE TABLE' and c.data_type in ('text', 'jsonb', 'json', 'character varying', 'ARRAY')
  `)).rows as Array<{ table: string; column: string }>;
  const found = new Set<string>();
  for (const { table, column } of columns) {
    const { rows } = await database.execute(sql`
      select distinct lower(match[1]) as id from (
        select regexp_matches(${sql.identifier(column)}::text, ${`(${UUID})`}, 'gi') as match from ${sql.identifier(table)}
        where ${sql.identifier(column)} is not null
      ) matches
    `);
    for (const row of rows as Array<{ id: string }>) found.add(row.id);
  }
  return found;
}

const randomPart = (key: string) => KEY.exec(key)?.[1]?.toLowerCase();

/** `only` restringe a varredura; só os testes usam, para não tocar no que não criaram. */
export async function scanBucket({ now = new Date(), only }: { now?: Date; only?: (key: string) => boolean } = {}) {
  const referenced = await referencedIds();
  const result = { objects: 0, referenced: 0, recent: 0, unrecognized: 0, orphans: [] as Array<{ key: string; size: number }> };
  for await (const object of listObjects()) {
    if (only && !only(object.key)) continue;
    result.objects += 1;
    const id = randomPart(object.key);
    if (!id) result.unrecognized += 1;
    else if (referenced.has(id)) result.referenced += 1;
    else if (now.getTime() - object.lastModified.getTime() < ORPHAN_MIN_AGE_MS) result.recent += 1;
    else result.orphans.push({ key: object.key, size: object.size });
  }
  return result;
}

/**
 * Sem `remove`, só lista. Com `remove`, apaga depois de o operador digitar o nome do bucket; `confirm` vem do terminal no
 * comando.
 */
export async function storageOrphans(input: { remove?: boolean; confirm?: (preview: OrphanPreview) => Promise<string>; now?: Date; only?: (key: string) => boolean } = {}) {
  const scan = await scanBucket(input);
  const summary: OrphanPreview = {
    bucket: bucket!, objects: scan.objects, referenced: scan.referenced, recent: scan.recent, unrecognized: scan.unrecognized,
    orphans: scan.orphans.length, bytes: scan.orphans.reduce((total, object) => total + object.size, 0),
  };
  const keys = scan.orphans.map((object) => object.key);
  if (!input.remove || !keys.length) return { ...summary, keys, deleted: 0, failed: 0 };
  // Um bucket em uso sempre tem algo citado: se nada é, o mais provável é o banco ser outro.
  if (!scan.referenced) throw new ClosureError('NO_REFERENCED_OBJECTS', 'Nenhum objeto do bucket é citado por este banco: confira se o banco é o certo. Nada foi apagado.');
  if ((await input.confirm?.(summary))?.trim() !== bucket) throw new ClosureError('CONFIRMATION_MISMATCH', 'O nome do bucket não confere. Nada foi apagado.');

  let deleted = 0, failed = 0;
  for (let start = 0; start < keys.length; start += LOT) {
    const referenced = await referencedIds();
    const lot = keys.slice(start, start + LOT).filter((key) => !referenced.has(randomPart(key)!));
    for (let index = 0; index < lot.length; index += PARALLEL) {
      for (const result of await Promise.allSettled(lot.slice(index, index + PARALLEL).map((key) => deleteObject(key)))) {
        if (result.status === 'fulfilled') deleted += 1;
        else failed += 1;
      }
    }
  }
  if (failed) logger.warn('storage_orphans.delete_failed', { failed });
  return { ...summary, keys, deleted, failed };
}
