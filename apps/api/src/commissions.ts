/**
 * Repasse por profissional (ADR 0013): cálculo gerencial, refeito a cada leitura a partir das sessões realizadas,
 * do preço do acompanhamento e do que o paciente já pagou. Nada é gravado além dos percentuais.
 */
import { and, asc, eq, gte, inArray, isNull, lt, or } from 'drizzle-orm';
import { union } from 'drizzle-orm/pg-core';
import {
  attendances, authUsers, followupItems, followups, getDatabase, patients, payments, professionalCommissions, userTenantMemberships,
} from '@clinicare/db';
import type { ClinicSession } from './auth-routes';
import { recordClinicAudit } from './clinic-audit';
import { commissionReport } from './commission';
import { invalidInput, requireCivilDate, requireMonth } from './finance-input';
import { monthBoundsUtc } from './finance-report';
import { isClinicRole, roleAllows } from './permissions';
import { memberNames } from './professionals';
import { sessionValues, type ValuedAttendance, type ValuedItem } from './session-values';

type Transaction = Parameters<Parameters<ReturnType<typeof getDatabase>['transaction']>[0]>[0];

const notFound = (message: string) => Object.assign(new Error(message), { status: 404 });
/** Quem atende é quem pode ter percentual; o papel atual, esteja o vínculo ativo ou não. */
const attends = (role: string) => isClinicRole(role) && roleAllows(role, 'professional.self');

const groupBy = <T, K>(rows: readonly T[], key: (row: T) => K) => {
  const groups = new Map<K, T[]>();
  for (const row of rows) {
    const group = groups.get(key(row));
    if (group) group.push(row);
    else groups.set(key(row), [row]);
  }
  return groups;
};

/**
 * Repasse do mês. Parte dos acompanhamentos com pagamento ou sessão no mês: só neles algo pode ser liberado. O valor
 * de cada sessão depende de todos os itens e atendimentos do acompanhamento, inclusive os de outros meses, lidos em
 * lote. Leia numa única fotografia do banco: transação `repeatable read`. O relatório gerencial parte daqui.
 */
export async function readCommissionMonth(tx: Transaction, tenantId: string, month: string, now: Date) {
  const period = monthBoundsUtc(month);
  const inMonth = and(
    eq(attendances.tenantId, tenantId), eq(attendances.status, 'performed'),
    gte(attendances.performedAt, period.start), lt(attendances.performedAt, period.end),
  );
  const touched = union(
    tx.select({ id: followups.id }).from(followups).innerJoin(payments, and(eq(payments.tenantId, followups.tenantId), eq(payments.followupId, followups.id)))
      .where(and(eq(followups.tenantId, tenantId), isNull(payments.deletedAt), gte(payments.receivedAt, period.start), lt(payments.receivedAt, period.end))),
    tx.select({ id: followups.id }).from(followups).innerJoin(attendances, and(eq(attendances.tenantId, followups.tenantId), eq(attendances.followupId, followups.id)))
      .where(inMonth),
  );
  const followupRows = await tx.select({ id: followups.id, offerType: followups.offerType, priceCents: followups.priceCents })
    .from(followups).where(and(eq(followups.tenantId, tenantId), inArray(followups.id, touched)));
  const itemRows = await tx.select({
    id: followupItems.id, followupId: followupItems.followupId, createdAt: followupItems.createdAt, sessionsTotal: followupItems.sessionsTotal,
    priceCents: followupItems.priceCents, comboId: followupItems.comboId, packagePriceCents: followupItems.packagePriceCents,
  }).from(followupItems).where(and(eq(followupItems.tenantId, tenantId), inArray(followupItems.followupId, touched)));
  const paymentRows = await tx.select({ followupId: payments.followupId, receivedAt: payments.receivedAt, amountCents: payments.amountCents })
    .from(payments).where(and(eq(payments.tenantId, tenantId), isNull(payments.deletedAt), inArray(payments.followupId, touched)));
  // Os atendimentos desses acompanhamentos, de qualquer mês, e os do mês sem acompanhamento.
  const sessionRows = await tx.select({
    id: attendances.id, followupId: attendances.followupId, followupItemId: attendances.followupItemId, status: attendances.status,
    performedAt: attendances.performedAt, performedByUserId: attendances.performedByUserId, patientId: attendances.patientId,
    procedureId: attendances.procedureId, procedureName: attendances.procedureName,
  }).from(attendances).where(and(
    eq(attendances.tenantId, tenantId), eq(attendances.status, 'performed'),
    or(inArray(attendances.followupId, touched), and(isNull(attendances.followupId), inMonth)),
  ));

  const items = groupBy<ValuedItem & { followupId: string }, string>(itemRows, (row) => row.followupId);
  const sessions = groupBy<ValuedAttendance & { followupId: string | null }, string | null>(sessionRows, (row) => row.followupId);
  const received = groupBy(paymentRows, (row) => row.followupId);
  const values = new Map<string, number | null>();
  for (const followup of followupRows) {
    for (const [id, cents] of sessionValues(followup, items.get(followup.id) ?? [], sessions.get(followup.id) ?? [])) values.set(id, cents);
  }
  const rates = await tx.select({ userId: professionalCommissions.userId, startsOn: professionalCommissions.startsOn, basisPoints: professionalCommissions.basisPoints })
    .from(professionalCommissions).where(eq(professionalCommissions.tenantId, tenantId));
  const report = commissionReport({
    period, now, rates,
    attendances: sessionRows.map((row) => ({ ...row, valueCents: values.get(row.id) ?? null })),
    followups: followupRows.map((row) => ({ id: row.id, totalDueCents: row.priceCents, payments: received.get(row.id) ?? [] })),
  });
  return { report, attendances: sessionRows };
}

const monthlyReport = (tenantId: string, month: string, now: Date) => getDatabase()
  .transaction((tx) => readCommissionMonth(tx, tenantId, month, now), { isolationLevel: 'repeatable read', accessMode: 'read only' });

const byName = <T extends { name: string; userId: string }>(rows: T[]) =>
  rows.sort((a, b) => a.name.localeCompare(b.name, 'pt-BR') || a.userId.localeCompare(b.userId));

/** Totais do mês por pessoa. */
export async function getCommissionSummary(tenantId: string, monthInput: unknown, now = new Date()) {
  const month = requireMonth(monthInput);
  const { report } = await monthlyReport(tenantId, month, now);
  const names = await memberNames(getDatabase(), [...report.totals, ...report.withoutRate].map((row) => row.userId));
  const named = <T extends { userId: string }>(rows: T[]) => byName(rows.map((row) => ({ ...row, name: names.get(row.userId) ?? '' })));
  return { month, totals: named(report.totals), withoutRate: named(report.withoutRate), withoutProfessional: report.withoutProfessional };
}

async function requireMember(tenantId: string, userId: string) {
  const [member] = await getDatabase().select({ role: userTenantMemberships.role, name: authUsers.name }).from(userTenantMemberships)
    .innerJoin(authUsers, eq(authUsers.id, userTenantMemberships.userId))
    .where(and(eq(userTenantMemberships.tenantId, tenantId), eq(userTenantMemberships.userId, userId)));
  if (!member) throw notFound('Pessoa não encontrada na equipe da clínica.');
  return member;
}

/** Sessões de uma pessoa no mês, linha a linha. */
export async function getCommissionDetail(tenantId: string, userId: string, monthInput: unknown, now = new Date()) {
  const month = requireMonth(monthInput);
  const member = await requireMember(tenantId, userId);
  const { report, attendances: performed } = await monthlyReport(tenantId, month, now);
  const own = report.lines.filter((line) => line.performedByUserId === userId);
  const byId = new Map(performed.map((row) => [row.id, row]));
  const patientIds = [...new Set(own.map((line) => byId.get(line.attendanceId)!.patientId))];
  const patientRows = patientIds.length
    ? await getDatabase().select({ id: patients.id, name: patients.fullName }).from(patients)
      .where(and(eq(patients.tenantId, tenantId), inArray(patients.id, patientIds)))
    : [];
  const patientNames = new Map(patientRows.map((row) => [row.id, row.name]));
  const lines = own.map(({ attendanceId, date, performedAt, valueCents, releasedCents, pendingCents, basisPoints, commissionCents }) => {
    const { patientId, procedureName } = byId.get(attendanceId)!;
    return {
      attendanceId, date, performedAt, patientId, patientName: patientNames.get(patientId) ?? '', procedureName,
      valueCents, releasedCents, pendingCents, basisPoints, commissionCents,
    };
  });
  const sum = (key: 'valueCents' | 'releasedCents' | 'pendingCents' | 'commissionCents') => lines.reduce((total, row) => total + (row[key] ?? 0), 0);
  return {
    month, userId, name: member.name,
    summary: {
      attendances: lines.length,
      withoutValue: lines.filter((row) => row.valueCents === null).length,
      valueCents: sum('valueCents'), releasedCents: sum('releasedCents'), pendingCents: sum('pendingCents'), commissionCents: sum('commissionCents'),
    },
    lines,
  };
}

/** Quem atende (admin e profissional, ativos ou não) e quem já tem percentual, com os percentuais de cada um. */
export async function listCommissionRates(tenantId: string) {
  const db = getDatabase();
  const [members, rates] = await Promise.all([
    db.select({ userId: userTenantMemberships.userId, name: authUsers.name, role: userTenantMemberships.role, active: userTenantMemberships.active })
      .from(userTenantMemberships).innerJoin(authUsers, eq(authUsers.id, userTenantMemberships.userId))
      .where(and(
        eq(userTenantMemberships.tenantId, tenantId),
        or(
          inArray(userTenantMemberships.role, ['admin', 'professional']),
          inArray(userTenantMemberships.userId, db.select({ id: professionalCommissions.userId }).from(professionalCommissions).where(eq(professionalCommissions.tenantId, tenantId))),
        ),
      )),
    db.select().from(professionalCommissions).where(eq(professionalCommissions.tenantId, tenantId)).orderBy(asc(professionalCommissions.startsOn)),
  ]);
  const own = groupBy(rates, (row) => row.userId);
  return byName(members.map((member) => ({
    ...member,
    rates: (own.get(member.userId) ?? []).map(({ startsOn, basisPoints }) => ({ startsOn, basisPoints })),
  })));
}

const rateKey = (tenantId: string, userId: string, startsOn: string) => and(
  eq(professionalCommissions.tenantId, tenantId), eq(professionalCommissions.userId, userId), eq(professionalCommissions.startsOn, startsOn),
);

export async function saveCommissionRate(actor: ClinicSession, userId: string, startsOnInput: string, body: unknown) {
  const startsOn = requireCivilDate(startsOnInput, 'Data de início');
  const basisPoints = (body as Record<string, unknown> | null)?.basisPoints;
  if (typeof basisPoints !== 'number' || !Number.isInteger(basisPoints) || basisPoints < 0 || basisPoints > 10_000) {
    throw invalidInput('O percentual vai de 0 a 10000 pontos-base (100% = 10000).', 'COMMISSION_RATE_INVALID');
  }
  const member = await requireMember(actor.tenantId, userId);
  if (!attends(member.role)) throw invalidInput('Só administrador e profissional recebem percentual de repasse.', 'COMMISSION_ROLE_INVALID');
  await getDatabase().transaction(async (tx) => {
    const [current] = await tx.select({ basisPoints: professionalCommissions.basisPoints }).from(professionalCommissions)
      .where(rateKey(actor.tenantId, userId, startsOn)).for('update');
    if (current?.basisPoints === basisPoints) return;
    await tx.insert(professionalCommissions).values({ tenantId: actor.tenantId, userId, startsOn, basisPoints, createdByUserId: actor.userId })
      .onConflictDoUpdate({
        target: [professionalCommissions.tenantId, professionalCommissions.userId, professionalCommissions.startsOn],
        set: { basisPoints, createdByUserId: actor.userId, createdAt: new Date() },
      });
    await recordClinicAudit(tx, {
      tenantId: actor.tenantId, actorUserId: actor.userId, action: 'finance.commission.set', targetType: 'member', targetId: userId,
      detail: { startsOn, basisPoints, previousBasisPoints: current?.basisPoints ?? null },
    });
  });
  return { userId, startsOn, basisPoints };
}

export async function removeCommissionRate(actor: ClinicSession, userId: string, startsOnInput: string) {
  const startsOn = requireCivilDate(startsOnInput, 'Data de início');
  await getDatabase().transaction(async (tx) => {
    const [removed] = await tx.delete(professionalCommissions).where(rateKey(actor.tenantId, userId, startsOn))
      .returning({ basisPoints: professionalCommissions.basisPoints });
    if (!removed) throw notFound('Percentual de repasse não encontrado.');
    await recordClinicAudit(tx, {
      tenantId: actor.tenantId, actorUserId: actor.userId, action: 'finance.commission.remove', targetType: 'member', targetId: userId,
      detail: { startsOn, basisPoints: removed.basisPoints },
    });
  });
  return { deleted: true as const };
}
