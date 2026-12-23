/**
 * Despesas da clínica (ADR 0013). A descrição é texto livre, cifrado; a auditoria guarda só valores, datas,
 * categoria e os nomes dos campos alterados.
 */
import { and, asc, eq, gte, isNotNull, isNull, lte, sql, type SQL } from 'drizzle-orm';
import { buildProtectedAad, clinicExpenses, decryptValue, encryptValue, getDatabase } from '@clinicare/db';
import type { ClinicSession } from './auth-routes';
import { civilDateOf } from './civil-date';
import { recordClinicAudit } from './clinic-audit';
import { invalidInput, requireCivilDate, requireMonth } from './finance-input';
import { isUuid } from './patients';

export const EXPENSE_CATEGORIES = ['rent', 'supplies', 'staff', 'equipment', 'marketing', 'taxes', 'services', 'other'] as const;
export type ExpenseCategory = (typeof EXPENSE_CATEGORIES)[number];

const DESCRIPTION_MAX_LENGTH = 200;
const REASON_MAX_LENGTH = 500;
const MAX_AMOUNT_CENTS = 2_147_483_647;

type ExpenseRow = typeof clinicExpenses.$inferSelect;
type Transaction = Parameters<Parameters<ReturnType<typeof getDatabase>['transaction']>[0]>[0];

const notFound = () => Object.assign(new Error('Despesa não encontrada.'), { status: 404 });
// O mesmo texto para todo caso: não revela se o id é de outra clínica.
const idConflict = () => Object.assign(new Error('Não foi possível registrar. Confira na lista se a despesa já está lá antes de salvar de novo.'), { status: 409, code: 'EXPENSE_ID_CONFLICT' });
const aad = (tenantId: string, id: string, column: 'description' | 'deletion_reason', keyVersion?: number) =>
  buildProtectedAad(tenantId, 'clinic_expenses', id, column, keyVersion);

function expenseResponse(row: ExpenseRow, today: string) {
  return {
    id: row.id,
    description: decryptValue(
      { ciphertext: row.descriptionCiphertext, nonce: row.descriptionNonce, keyVersion: row.descriptionKeyVersion },
      aad(row.tenantId, row.id, 'description', row.descriptionKeyVersion),
    ),
    category: row.category as ExpenseCategory,
    amountCents: row.amountCents,
    dueOn: row.dueOn,
    paidOn: row.paidOn,
    overdue: !row.paidOn && row.dueOn < today,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

const today = () => civilDateOf(new Date());

function requireText(value: unknown, label: string, max: number): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text || text.length > max) throw invalidInput(`${label} é obrigatório e aceita até ${max} caracteres.`);
  return text;
}

function parseFields(body: unknown) {
  const input = (body ?? {}) as Record<string, unknown>;
  const description = requireText(input.description, 'Descrição', DESCRIPTION_MAX_LENGTH);
  const category = EXPENSE_CATEGORIES.find((item) => item === input.category);
  if (!category) throw invalidInput('Categoria de despesa inválida.', 'EXPENSE_CATEGORY_INVALID');
  const amountCents = input.amountCents;
  if (typeof amountCents !== 'number' || !Number.isInteger(amountCents) || amountCents <= 0 || amountCents > MAX_AMOUNT_CENTS) {
    throw invalidInput('Valor da despesa inválido.');
  }
  return { description, category, amountCents, dueOn: requireCivilDate(input.dueOn, 'Data de vencimento') };
}

/** Pagamento é um fato: não se marca como pago num dia que ainda não chegou. */
function requirePaidOn(value: unknown): string {
  const paidOn = requireCivilDate(value, 'Data do pagamento');
  if (paidOn > today()) throw invalidInput('A data do pagamento não pode ser futura.', 'DATE_INVALID');
  return paidOn;
}

const protectedDescription = (tenantId: string, id: string, description: string) => {
  const encrypted = encryptValue(description, aad(tenantId, id, 'description'));
  return { descriptionCiphertext: encrypted.ciphertext, descriptionNonce: encrypted.nonce, descriptionKeyVersion: encrypted.keyVersion };
};

const audit = (tx: Transaction, actor: ClinicSession, action: string, targetId: string, detail: Record<string, unknown>) =>
  recordClinicAudit(tx, { tenantId: actor.tenantId, actorUserId: actor.userId, action: `finance.expense.${action}`, targetType: 'expense', targetId, detail });

/** Trava a despesa da própria clínica. */
async function lockExpense(tx: Transaction, tenantId: string, id: string) {
  if (!isUuid(id)) throw notFound();
  const [row] = await tx.select().from(clinicExpenses).where(and(eq(clinicExpenses.tenantId, tenantId), eq(clinicExpenses.id, id))).for('update');
  if (!row) throw notFound();
  return row;
}

async function lockLiveExpense(tx: Transaction, tenantId: string, id: string) {
  const row = await lockExpense(tx, tenantId, id);
  if (row.deletedAt) throw notFound();
  return row;
}

/**
 * Despesas pelo mês do vencimento. `status=open` sem mês traz tudo o que está em aberto, para uma despesa vencida
 * de outro mês não sumir da vista.
 */
export async function listExpenses(tenantId: string, query: { month?: string; status?: string }) {
  const status = query.status ?? 'all';
  if (status !== 'all' && status !== 'paid' && status !== 'open') throw invalidInput('Filtro inválido: use all, paid ou open.');
  const filters: SQL[] = [eq(clinicExpenses.tenantId, tenantId), isNull(clinicExpenses.deletedAt)];
  if (status !== 'open' || query.month !== undefined) {
    const month = requireMonth(query.month);
    const [year, number] = month.split('-').map(Number) as [number, number];
    filters.push(gte(clinicExpenses.dueOn, `${month}-01`), lte(clinicExpenses.dueOn, new Date(Date.UTC(year, number, 0)).toISOString().slice(0, 10)));
  }
  if (status === 'paid') filters.push(isNotNull(clinicExpenses.paidOn));
  if (status === 'open') filters.push(isNull(clinicExpenses.paidOn));
  const rows = await getDatabase().select().from(clinicExpenses).where(and(...filters))
    .orderBy(asc(clinicExpenses.dueOn), asc(clinicExpenses.createdAt), asc(clinicExpenses.id));
  const date = today();
  return rows.map((row) => expenseResponse(row, date));
}

/** Posição de hoje das despesas em aberto, somada no banco. */
export async function openExpenseTotals(tenantId: string) {
  const overdue = sql`${clinicExpenses.dueOn} < ${today()}`;
  const [row] = await getDatabase().select({
    count: sql<string>`count(*)`,
    amountCents: sql<string>`coalesce(sum(${clinicExpenses.amountCents}), 0)`,
    overdueCount: sql<string>`count(*) filter (where ${overdue})`,
    overdueCents: sql<string>`coalesce(sum(${clinicExpenses.amountCents}) filter (where ${overdue}), 0)`,
  }).from(clinicExpenses).where(and(eq(clinicExpenses.tenantId, tenantId), isNull(clinicExpenses.deletedAt), isNull(clinicExpenses.paidOn)));
  return { count: Number(row!.count), amountCents: Number(row!.amountCents), overdueCount: Number(row!.overdueCount), overdueCents: Number(row!.overdueCents) };
}

/** Contas em aberto já vencidas ou que vencem no dia. */
export async function countExpensesDue(tenantId: string, date: string) {
  const [row] = await getDatabase().select({ count: sql<string>`count(*)` }).from(clinicExpenses)
    .where(and(eq(clinicExpenses.tenantId, tenantId), isNull(clinicExpenses.deletedAt), isNull(clinicExpenses.paidOn), lte(clinicExpenses.dueOn, date)));
  return Number(row!.count);
}

/**
 * O `id` pode vir do navegador: repetir o envio (a resposta se perdeu) devolve a despesa já criada, sem auditar de novo.
 * Com outro conteúdo, excluída ou de outra clínica, é recusado.
 */
export async function createExpense(actor: ClinicSession, body: unknown) {
  const { description, ...fields } = parseFields(body);
  const input = (body ?? {}) as Record<string, unknown>;
  const paidOn = input.paidOn == null ? null : requirePaidOn(input.paidOn);
  if (input.id != null && !(typeof input.id === 'string' && isUuid(input.id))) throw invalidInput('Identificador da despesa inválido.');
  // Minúsculo como o banco guarda: o id entra na cifra da descrição.
  const id = typeof input.id === 'string' ? input.id.toLowerCase() : crypto.randomUUID();
  return getDatabase().transaction(async (tx) => {
    // Dois envios iguais ao mesmo tempo: o segundo espera o primeiro gravar e não insere nada.
    const [row] = await tx.insert(clinicExpenses).values({
      id, tenantId: actor.tenantId, createdByUserId: actor.userId, ...fields, paidOn,
      ...protectedDescription(actor.tenantId, id, description),
    }).onConflictDoNothing({ target: clinicExpenses.id }).returning();
    if (!row) {
      const [current] = await tx.select().from(clinicExpenses).where(and(eq(clinicExpenses.tenantId, actor.tenantId), eq(clinicExpenses.id, id)));
      if (!current || current.deletedAt) throw idConflict();
      const existing = expenseResponse(current, today());
      if (existing.description !== description || current.paidOn !== paidOn || (['category', 'amountCents', 'dueOn'] as const).some((field) => current[field] !== fields[field])) throw idConflict();
      return existing;
    }
    await audit(tx, actor, 'create', id, { ...fields, paidOn });
    return expenseResponse(row, today());
  });
}

/** Troca os dados da despesa; pagar e desfazer o pagamento têm rota própria. */
export async function updateExpense(actor: ClinicSession, id: string, body: unknown) {
  const { description, ...fields } = parseFields(body);
  return getDatabase().transaction(async (tx) => {
    const current = await lockLiveExpense(tx, actor.tenantId, id);
    const before = expenseResponse(current, today());
    const changed = [
      ...(before.description !== description ? ['description'] : []),
      ...(['category', 'amountCents', 'dueOn'] as const).filter((field) => current[field] !== fields[field]),
    ];
    if (!changed.length) return before;
    const [row] = await tx.update(clinicExpenses)
      .set({ ...fields, ...(changed.includes('description') ? protectedDescription(actor.tenantId, id, description) : {}), updatedAt: new Date() })
      .where(and(eq(clinicExpenses.tenantId, actor.tenantId), eq(clinicExpenses.id, id))).returning();
    await audit(tx, actor, 'update', id, { fields: changed, ...fields });
    return expenseResponse(row!, today());
  });
}

export async function setExpensePayment(actor: ClinicSession, id: string, body: unknown) {
  const input = (body ?? {}) as Record<string, unknown>;
  if (typeof input.paid !== 'boolean') throw invalidInput('Informe se a despesa foi paga.');
  const paidOn = input.paid ? (input.paidOn == null ? today() : requirePaidOn(input.paidOn)) : null;
  return getDatabase().transaction(async (tx) => {
    const current = await lockLiveExpense(tx, actor.tenantId, id);
    if (current.paidOn === paidOn) return expenseResponse(current, today());
    const [row] = await tx.update(clinicExpenses).set({ paidOn, updatedAt: new Date() })
      .where(and(eq(clinicExpenses.tenantId, actor.tenantId), eq(clinicExpenses.id, id))).returning();
    await audit(tx, actor, paidOn ? 'pay' : 'unpay', id, { amountCents: current.amountCents, paidOn, previousPaidOn: current.paidOn });
    return expenseResponse(row!, today());
  });
}

/** Exclusão lógica. Repetir não troca o motivo nem registra de novo. */
export async function deleteExpense(actor: ClinicSession, id: string, body: unknown) {
  const reason = requireText((body as Record<string, unknown> | null)?.reason, 'Motivo da exclusão', REASON_MAX_LENGTH);
  return getDatabase().transaction(async (tx) => {
    const current = await lockExpense(tx, actor.tenantId, id);
    if (current.deletedAt) return { id, deletedAt: current.deletedAt };
    const deletedAt = new Date();
    const encrypted = encryptValue(reason, aad(actor.tenantId, id, 'deletion_reason'));
    await tx.update(clinicExpenses).set({
      deletedAt, updatedAt: deletedAt,
      deletionReasonCiphertext: encrypted.ciphertext, deletionReasonNonce: encrypted.nonce, deletionReasonKeyVersion: encrypted.keyVersion,
    }).where(and(eq(clinicExpenses.tenantId, actor.tenantId), eq(clinicExpenses.id, id)));
    await audit(tx, actor, 'delete', id, { category: current.category, amountCents: current.amountCents, dueOn: current.dueOn, paidOn: current.paidOn });
    return { id, deletedAt };
  });
}
