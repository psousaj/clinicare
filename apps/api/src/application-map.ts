/**
 * Mapa de aplicações (spec L, ADR 0017): onde foi aplicado, qual produto e quanto, por atendimento.
 *
 * Segue as regras de edição do atendimento: só o realizado é alterado, sem prazo e por qualquer pessoa com dado
 * clínico. O plano é conferido nas rotas. Cada ponto é um único valor cifrado, com vista e posição dentro.
 */
import { and, asc, desc, eq, exists, inArray, isNull, lt, ne, or, sql } from 'drizzle-orm';
import { isDeepStrictEqual } from 'node:util';
import {
  applicationProductKey, applicationTotals, APPLICATION_LIMITS, APPLICATION_SCALE, APPLICATION_UNITS, APPLICATION_VIEWS, canonicalQuantity,
  type ApplicationTotal, type ApplicationUnit, type ApplicationView,
} from '@clinicare/config/application-map';
import { applicationProducts, attendanceApplications, attendances, buildProtectedAad, decryptValue, encryptValue, getDatabase } from '@clinicare/db';
import { recordClinicAudit } from './clinic-audit';
import { isUuid, requireActiveOwner } from './patients';

type Database = ReturnType<typeof getDatabase>;
type Executor = Pick<Database, 'select'>;
type PointRow = typeof attendanceApplications.$inferSelect;
type Actor = { tenantId: string; userId: string };

/** O que vai cifrado de cada ponto. */
export type ApplicationContent = {
  view: ApplicationView;
  x: number;
  y: number;
  product: string;
  quantity: string;
  unit: ApplicationUnit;
  lot?: string;
  note?: string;
};
export type ApplicationPoint = { id: string } & ApplicationContent;

const fail = (message: string, status: 400 | 404 | 409, code?: string, extra: Record<string, unknown> = {}) =>
  Object.assign(new Error(message), { status, ...(code ? { code } : {}), ...extra });
const invalidMap = (message: string) => fail(message, 400, 'APPLICATION_MAP_INVALID');
const attendanceNotFound = () => fail('Atendimento não encontrado.', 404);
export const CANCELLED_ATTENDANCE = { code: 'ATTENDANCE_CANCELLED', message: 'Atendimentos cancelados não podem ser alterados.' } as const;
const TABLE = 'attendance_applications';

// Cifra

function seal(tenantId: string, id: string, content: ApplicationContent) {
  const encrypted = encryptValue(JSON.stringify(content), buildProtectedAad(tenantId, TABLE, id, 'content'));
  return { contentCiphertext: encrypted.ciphertext, contentNonce: encrypted.nonce, contentKeyVersion: encrypted.keyVersion };
}

function open(row: PointRow): ApplicationContent {
  const value = decryptValue(
    { ciphertext: row.contentCiphertext, nonce: row.contentNonce, keyVersion: row.contentKeyVersion },
    buildProtectedAad(row.tenantId, TABLE, row.id, 'content', row.contentKeyVersion),
  );
  return JSON.parse(value) as ApplicationContent;
}

// Lista fechada de campos: a linha tem as colunas cifradas, que não saem do servidor.
const pointOf = (row: PointRow): ApplicationPoint => ({ id: row.id, ...open(row) });

const rowsOf = (executor: Executor, tenantId: string, attendanceId: string) => executor.select().from(attendanceApplications)
  .where(and(eq(attendanceApplications.tenantId, tenantId), eq(attendanceApplications.attendanceId, attendanceId)))
  .orderBy(asc(attendanceApplications.position));

/** Pontos de vários atendimentos numa leitura só, na ordem de cada mapa. Atendimento sem mapa não aparece. */
export async function applicationPointsByAttendance(executor: Executor, tenantId: string, attendanceIds: string[]) {
  const result = new Map<string, ApplicationPoint[]>();
  if (!attendanceIds.length) return result;
  const rows = await executor.select().from(attendanceApplications)
    .where(and(eq(attendanceApplications.tenantId, tenantId), inArray(attendanceApplications.attendanceId, attendanceIds)))
    .orderBy(asc(attendanceApplications.attendanceId), asc(attendanceApplications.position));
  for (const row of rows) {
    const list = result.get(row.attendanceId) ?? [];
    list.push(pointOf(row));
    result.set(row.attendanceId, list);
  }
  return result;
}

/** O que o histórico do paciente mostra: quantos pontos e os totais, sem os pontos. */
export async function applicationSummaries(executor: Executor, tenantId: string, attendanceIds: string[]) {
  const points = await applicationPointsByAttendance(executor, tenantId, attendanceIds);
  return new Map<string, { points: number; totals: ApplicationTotal[] }>(
    [...points].map(([attendanceId, list]) => [attendanceId, { points: list.length, totals: applicationTotals(list) }]),
  );
}

// Validação

const text = (value: unknown, label: string, limit: number) => {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw invalidMap(`${label} inválido.`);
  const trimmed = value.trim();
  if (trimmed.length > limit) throw invalidMap(`${label}: use até ${limit} caracteres.`);
  return trimmed;
};
const coordinate = (value: unknown) => typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= APPLICATION_SCALE;
const isUnit = (value: unknown): value is ApplicationUnit => (APPLICATION_UNITS as readonly unknown[]).includes(value);

function parsePoint(input: unknown, number: number): ApplicationPoint {
  const bad = (message: string) => invalidMap(`Ponto ${number}: ${message}`);
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw bad('formato inválido.');
  const value = input as Record<string, unknown>;
  if (typeof value.id !== 'string' || !isUuid(value.id)) throw bad('identificador inválido.');
  if (!(APPLICATION_VIEWS as readonly unknown[]).includes(value.view)) throw bad('vista inválida.');
  if (!coordinate(value.x) || !coordinate(value.y)) throw bad(`a posição deve ser de 0 a ${APPLICATION_SCALE}, sem decimais.`);
  if (!isUnit(value.unit)) throw bad('unidade inválida.');
  const quantity = canonicalQuantity(value.quantity);
  if (!quantity) throw bad('a quantidade deve ser maior que zero, com até 6 inteiros e 3 casas decimais.');
  const product = text(value.product, `Ponto ${number}: produto`, APPLICATION_LIMITS.product);
  if (!product) throw bad('informe o produto.');
  const lot = text(value.lot, `Ponto ${number}: lote`, APPLICATION_LIMITS.lot);
  const note = text(value.note, `Ponto ${number}: observação`, APPLICATION_LIMITS.note);
  return {
    id: value.id.toLowerCase(), view: value.view as ApplicationView, x: value.x as number, y: value.y as number, product, quantity, unit: value.unit,
    ...(lot ? { lot } : {}), ...(note ? { note } : {}),
  };
}

export function parseApplicationMap(body: unknown): { version: number; points: ApplicationPoint[] } {
  const input = body as { version?: unknown; points?: unknown } | null;
  if (!input || !Number.isSafeInteger(input.version) || (input.version as number) < 0) throw invalidMap('Informe a versão do mapa.');
  if (!Array.isArray(input.points)) throw invalidMap('Informe os pontos do mapa.');
  if (input.points.length > APPLICATION_LIMITS.points) throw invalidMap(`O mapa aceita até ${APPLICATION_LIMITS.points} pontos.`);
  const points = input.points.map((point, index) => parsePoint(point, index + 1));
  if (new Set(points.map((point) => point.id)).size !== points.length) throw invalidMap('Há pontos com o mesmo identificador.');
  return { version: input.version as number, points };
}

// Mapa

async function attendanceOf(executor: Executor, tenantId: string, attendanceId: string) {
  if (!isUuid(attendanceId)) throw attendanceNotFound();
  const [row] = await executor.select({
    id: attendances.id, patientId: attendances.patientId, status: attendances.status,
    appointmentId: attendances.appointmentId, performedAt: attendances.performedAt, version: attendances.applicationMapVersion,
  }).from(attendances).where(and(eq(attendances.tenantId, tenantId), eq(attendances.id, attendanceId)));
  if (!row) throw attendanceNotFound();
  return row;
}

export type ApplicationMap = { attendanceId: string; status: string; version: number; points: ApplicationPoint[]; totals: ApplicationTotal[] };

const mapOf = (attendanceId: string, status: string, version: number, points: ApplicationPoint[]): ApplicationMap =>
  ({ attendanceId, status, version, points, totals: applicationTotals(points) });

export async function getApplicationMap(tenantId: string, attendanceId: string): Promise<ApplicationMap> {
  // A versão e os pontos saem do mesmo instante: senão uma gravação no meio daria pontos novos com versão antiga.
  return getDatabase().transaction(async (tx) => {
    const attendance = await attendanceOf(tx, tenantId, attendanceId);
    const points = (await rowsOf(tx, tenantId, attendance.id)).map(pointOf);
    return mapOf(attendance.id, attendance.status, attendance.version, points);
  }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
}

const isUniqueViolation = (error: unknown) => {
  const code = (value: unknown) => (value as { code?: unknown } | null)?.code;
  return code(error) === '23505' || code((error as { cause?: unknown } | null)?.cause) === '23505';
};

/** Substitui o mapa inteiro. Ponto mantido conserva o autor e a data de criação. */
export async function replaceApplicationMap(actor: Actor, attendanceId: string, body: unknown): Promise<ApplicationMap> {
  const { version, points } = parseApplicationMap(body);
  const { tenantId } = actor;
  if (!isUuid(attendanceId)) throw attendanceNotFound();
  try {
    return await getDatabase().transaction(async (tx) => {
      // A mesma trava da edição e do cancelamento do atendimento.
      await requireActiveOwner(tx, tenantId, attendances, attendanceId);
      await tx.execute(sql`select id from attendances where tenant_id = ${tenantId} and id = ${attendanceId} for update`);
      const attendance = await attendanceOf(tx, tenantId, attendanceId);
      if (attendance.status !== 'performed') throw fail(CANCELLED_ATTENDANCE.message, 409, CANCELLED_ATTENDANCE.code);
      if (version !== attendance.version) {
        throw fail('O mapa foi alterado em outra tela. Recarregue antes de salvar.', 409, 'APPLICATION_MAP_VERSION_CONFLICT', { currentVersion: attendance.version });
      }
      const stored = new Map((await rowsOf(tx, tenantId, attendance.id)).map((row) => [row.id, row]));
      const now = new Date();
      const added: Array<typeof attendanceApplications.$inferInsert> = [];
      let changed = 0;
      for (const [position, { id, ...content }] of points.entries()) {
        const row = stored.get(id);
        stored.delete(id);
        if (!row) {
          added.push({ id, tenantId, attendanceId: attendance.id, position, ...seal(tenantId, id, content), createdByUserId: actor.userId, createdAt: now, updatedAt: now });
          continue;
        }
        const sameContent = isDeepStrictEqual(open(row), content);
        if (sameContent && row.position === position) continue;
        changed += 1;
        await tx.update(attendanceApplications).set({ position, ...(sameContent ? {} : seal(tenantId, id, content)), updatedAt: now })
          .where(and(eq(attendanceApplications.tenantId, tenantId), eq(attendanceApplications.id, id)));
      }
      const removed = [...stored.keys()];
      // Gravar o mesmo mapa não muda nada: nem a versão, nem a auditoria.
      if (!added.length && !changed && !removed.length) return mapOf(attendance.id, attendance.status, attendance.version, points);
      if (removed.length) {
        await tx.delete(attendanceApplications).where(and(eq(attendanceApplications.tenantId, tenantId), inArray(attendanceApplications.id, removed)));
      }
      if (added.length) await tx.insert(attendanceApplications).values(added);
      const next = attendance.version + 1;
      await tx.update(attendances).set({ applicationMapVersion: next, updatedAt: now }).where(and(eq(attendances.tenantId, tenantId), eq(attendances.id, attendance.id)));
      // Só contagens: nem produto, nem texto, nem posição.
      await recordClinicAudit(tx, {
        tenantId, actorUserId: actor.userId, action: 'attendance.application_map.save', targetType: 'attendance', targetId: attendance.id,
        detail: { points: points.length, added: added.length, changed, removed: removed.length, version: next },
      });
      return mapOf(attendance.id, attendance.status, next, points);
    });
  } catch (error) {
    // Os ids mantidos deste mapa são atualizados, nunca inseridos: o que colide é id de outro atendimento ou clínica.
    if (isUniqueViolation(error)) throw fail('Um dos pontos usa um identificador já registrado. Crie o ponto de novo.', 409, 'APPLICATION_POINT_ID_IN_USE');
    throw error;
  }
}

/** O mapa mais recente do paciente em outra visita: atendimento realizado antes deste, fora do mesmo agendamento e não cancelado. */
export async function getPreviousApplicationMap(tenantId: string, attendanceId: string) {
  const db = getDatabase();
  const current = await attendanceOf(db, tenantId, attendanceId);
  const [previous] = await db.select({ id: attendances.id, performedAt: attendances.performedAt, procedureName: attendances.procedureName }).from(attendances)
    .where(and(
      eq(attendances.tenantId, tenantId), eq(attendances.patientId, current.patientId), eq(attendances.status, 'performed'),
      ne(attendances.id, current.id), lt(attendances.performedAt, current.performedAt),
      current.appointmentId ? or(isNull(attendances.appointmentId), ne(attendances.appointmentId, current.appointmentId)) : undefined,
      exists(db.select({ one: sql`1` }).from(attendanceApplications)
        .where(and(eq(attendanceApplications.tenantId, attendances.tenantId), eq(attendanceApplications.attendanceId, attendances.id)))),
    ))
    .orderBy(desc(attendances.performedAt), desc(attendances.createdAt), desc(attendances.id))
    .limit(1);
  if (!previous) return { previous: null };
  const points = (await rowsOf(db, tenantId, previous.id)).map(pointOf);
  return { previous: { attendanceId: previous.id, date: previous.performedAt, procedureName: previous.procedureName, points } };
}

// Produtos da clínica

const productShape = (row: typeof applicationProducts.$inferSelect) => ({ id: row.id, name: row.name, unit: row.unit as ApplicationUnit, active: row.active });
const productNotFound = () => fail('Produto não encontrado.', 404);
const nameTaken = () => fail('Já existe um produto com este nome. Se estiver desativado, reative-o.', 409, 'APPLICATION_PRODUCT_NAME_TAKEN');

function productValues(input: unknown, partial: boolean) {
  const body = input as { name?: unknown; unit?: unknown; active?: unknown } | null;
  const bad = (message: string) => fail(message, 400, 'APPLICATION_PRODUCT_INVALID');
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw bad('Dados do produto inválidos.');
  const values: { name?: string; nameKey?: string; unit?: ApplicationUnit; active?: boolean } = {};
  if (!partial || body.name !== undefined) {
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const nameKey = applicationProductKey(name);
    if (!nameKey || name.length > APPLICATION_LIMITS.product) throw bad(`Informe um nome de até ${APPLICATION_LIMITS.product} caracteres.`);
    Object.assign(values, { name, nameKey });
  }
  if (!partial || body.unit !== undefined) {
    if (!isUnit(body.unit)) throw bad('Unidade inválida.');
    values.unit = body.unit;
  }
  if (partial && body.active !== undefined) {
    if (typeof body.active !== 'boolean') throw bad('Situação do produto inválida.');
    values.active = body.active;
  }
  return values;
}

export async function listApplicationProducts(tenantId: string, includeInactive: boolean) {
  const rows = await getDatabase().select().from(applicationProducts)
    .where(and(eq(applicationProducts.tenantId, tenantId), includeInactive ? undefined : eq(applicationProducts.active, true)))
    .orderBy(asc(applicationProducts.nameKey));
  return rows.map(productShape);
}

export async function createApplicationProduct(tenantId: string, input: unknown) {
  const { name, nameKey, unit } = productValues(input, false);
  try {
    const [row] = await getDatabase().insert(applicationProducts).values({ tenantId, name: name!, nameKey: nameKey!, unit: unit! }).returning();
    return productShape(row!);
  } catch (error) {
    if (isUniqueViolation(error)) throw nameTaken();
    throw error;
  }
}

export async function updateApplicationProduct(tenantId: string, id: string, input: unknown) {
  const values = productValues(input, true);
  if (!isUuid(id)) throw productNotFound();
  try {
    const [row] = await getDatabase().update(applicationProducts).set({ ...values, updatedAt: new Date() })
      .where(and(eq(applicationProducts.tenantId, tenantId), eq(applicationProducts.id, id))).returning();
    if (!row) throw productNotFound();
    return productShape(row);
  } catch (error) {
    if (isUniqueViolation(error)) throw nameTaken();
    throw error;
  }
}
