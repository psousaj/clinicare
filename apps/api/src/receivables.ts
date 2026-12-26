/**
 * A receber por vencimento (spec 2.1 D). A mesma população do "a receber" do relatório (acompanhamentos não
 * cancelados de pacientes não arquivados), repartida por `settle`.
 */
import { and, eq, sql } from 'drizzle-orm';
import { followups, getDatabase, patients } from '@clinicare/db';
import type { ClinicSession } from './auth-routes';
import { civilDateOf } from './civil-date';
import { invalidInput, requireCivilDate } from './finance-input';
import { outstandingCents, paidByFollowup } from './finance-overview';
import { loadSchedules } from './installment-store';
import { settle, type ReceivableParts } from './installments';
import { isUuid } from './patients';

type Executor = Pick<ReturnType<typeof getDatabase>, 'select'>;

export const RECEIVABLE_STATUSES = ['overdue', 'upcoming', 'undated'] as const;
export type ReceivableStatus = (typeof RECEIVABLE_STATUSES)[number];
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

/** Todo acompanhamento com saldo, já repartido. `dueBefore` restringe aos que têm parcela vencendo antes do dia. */
export async function readDebts(executor: Executor, tenantId: string, today: string, { dueBefore }: { dueBefore?: string } = {}) {
  const paid = paidByFollowup(executor, tenantId);
  const rows = await executor.select({
    id: followups.id, offerType: followups.offerType, offerName: followups.offerNameSnapshot, priceCents: followups.priceCents,
    paidCents: sql<string>`coalesce(${paid.cents}, 0)`, patientId: patients.id, patientName: patients.fullName,
  }).from(followups)
    .innerJoin(patients, and(eq(patients.tenantId, followups.tenantId), eq(patients.id, followups.patientId)))
    .leftJoin(paid, eq(paid.followupId, followups.id))
    .where(and(
      eq(followups.tenantId, tenantId), sql`${followups.status} <> 'cancelled'`, sql`${patients.deletedAt} is null`,
      sql`${outstandingCents(paid)} > 0`,
      dueBefore === undefined ? undefined : sql`exists (select 1 from followup_installments i where i.tenant_id = ${followups.tenantId}
        and i.followup_id = ${followups.id} and i.due_on < ${dueBefore})`,
    ));
  const scheduleOf = await loadSchedules(executor, tenantId, rows.map((row) => row.id));
  return rows.map((row) => ({ ...row, ...settle({ priceCents: row.priceCents, paidCents: Number(row.paidCents), installments: scheduleOf(row.id), today }) }));
}
type Debt = Awaited<ReturnType<typeof readDebts>>[number];

const BUCKETS: Record<ReceivableStatus, { cents: (debt: Debt) => number; dueOn: (debt: Debt) => string | null }> = {
  overdue: { cents: (debt) => debt.overdueCents, dueOn: (debt) => debt.overdueSince },
  upcoming: { cents: (debt) => debt.upcomingCents, dueOn: (debt) => debt.nextDueOn },
  undated: { cents: (debt) => debt.undatedCents, dueOn: () => null },
};

type Item = {
  patient: { id: string; name: string };
  amountCents: number;
  dueOn: string | null;
  followups: Array<{ id: string; offerType: string; offerName: string; priceCents: number; amountCents: number; dueOn: string | null }>;
};

const names = new Intl.Collator('pt-BR');
type SortKey = { dueOn: string | null; name: string; id: string };
const keyOf = (item: Item): SortKey => ({ dueOn: item.dueOn, name: item.patient.name, id: item.patient.id });
/** Do vencimento mais antigo (ou mais próximo) em diante e, no empate ou sem data, por nome. */
const compare = (one: SortKey, other: SortKey) => (one.dueOn ?? '').localeCompare(other.dueOn ?? '') || names.compare(one.name, other.name) || one.id.localeCompare(other.id);

function byPatient(debts: Debt[], status: ReceivableStatus) {
  const { cents, dueOn } = BUCKETS[status];
  const items = new Map<string, Item>();
  for (const debt of debts) {
    const amountCents = cents(debt);
    if (!amountCents) continue;
    const item = items.get(debt.patientId) ?? { patient: { id: debt.patientId, name: debt.patientName }, amountCents: 0, dueOn: null, followups: [] };
    const date = dueOn(debt);
    item.amountCents += amountCents;
    if (date !== null && (item.dueOn === null || date < item.dueOn)) item.dueOn = date;
    item.followups.push({ id: debt.id, offerType: debt.offerType, offerName: debt.offerName, priceCents: debt.priceCents, amountCents, dueOn: date });
    items.set(debt.patientId, item);
  }
  for (const item of items.values()) item.followups.sort((one, other) => (one.dueOn ?? '').localeCompare(other.dueOn ?? '') || one.id.localeCompare(other.id));
  return [...items.values()].sort((one, other) => compare(keyOf(one), keyOf(other)));
}

const badCursor = () => invalidInput('Cursor inválido. Recarregue a lista.', 'RECEIVABLES_CURSOR_INVALID');

// O cursor vai na URL, então não leva o nome: só a lista, a data e o id do último paciente.
const encodeCursor = (status: ReceivableStatus, item: Item) => Buffer.from(`${status}|${item.dueOn ?? ''}|${item.patient.id}`).toString('base64url');

async function decodeCursor(executor: Executor, tenantId: string, status: ReceivableStatus, value: string): Promise<SortKey> {
  const [list, dueOn, id, ...rest] = Buffer.from(value, 'base64url').toString().split('|');
  if (list !== status || dueOn === undefined || !id || rest.length || !isUuid(id)) throw badCursor();
  if (dueOn) requireCivilDate(dueOn, 'Data do cursor');
  const [patient] = await executor.select({ name: patients.fullName }).from(patients).where(and(eq(patients.tenantId, tenantId), eq(patients.id, id)));
  if (!patient) throw badCursor();
  return { dueOn: dueOn || null, name: patient.name, id };
}

function requireLimit(value: string | undefined) {
  if (value === undefined || value === '') return DEFAULT_LIMIT;
  const limit = /^\d{1,3}$/.test(value) ? Number(value) : 0;
  if (limit < 1 || limit > MAX_LIMIT) throw invalidInput(`Limite inválido: informe de 1 a ${MAX_LIMIT}.`, 'RECEIVABLES_LIMIT_INVALID');
  return limit;
}

export async function listReceivables(
  { tenantId, permissions }: ClinicSession, query: { status?: string; cursor?: string; limit?: string }, now = new Date(),
) {
  const status = RECEIVABLE_STATUSES.find((value) => value === query.status);
  if (!status) throw invalidInput('Situação inválida: use overdue, upcoming ou undated.', 'RECEIVABLES_STATUS_INVALID');
  const limit = requireLimit(query.limit);
  const today = civilDateOf(now);
  return getDatabase().transaction(async (tx) => {
    const debts = await readDebts(tx, tenantId, today);
    const items = byPatient(debts, status);
    const after = query.cursor ? await decodeCursor(tx, tenantId, status, query.cursor) : null;
    const rest = after ? items.filter((item) => compare(keyOf(item), after) > 0) : items;
    const page = rest.slice(0, limit);
    const total = (part: keyof ReceivableParts) => debts.reduce((sum, debt) => sum + debt[part], 0);
    return {
      status,
      today,
      items: page,
      nextCursor: rest.length > limit ? encodeCursor(status, page.at(-1)!) : null,
      // Somas da clínica são de `finance`; quem só cobra vê a lista.
      ...(permissions.includes('finance') ? {
        totals: {
          outstandingCents: total('outstandingCents'), overdueCents: total('overdueCents'),
          upcomingCents: total('upcomingCents'), undatedCents: total('undatedCents'),
        },
      } : {}),
    };
  }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
}
