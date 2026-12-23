/**
 * Repasse por profissional (ADR 0013): cálculo gerencial, refeito a cada leitura a partir das sessões realizadas
 * e do preço fechado do acompanhamento. Nada é gravado além dos percentuais.
 */
import { and, asc, eq, gte, inArray, isNotNull, lt, or } from 'drizzle-orm';
import {
  attendances, authUsers, followupItems, followups, getDatabase, patients, professionalCommissions, userTenantMemberships,
} from '@clinicare/db';
import type { ClinicSession } from './auth-routes';
import { civilDateOf } from './civil-date';
import { recordClinicAudit } from './clinic-audit';
import { commissionReport, type CommissionLine } from './commission';
import { invalidInput, requireCivilDate, requireMonth } from './finance-input';
import { monthBoundsUtc } from './finance-report';
import { isClinicRole, roleAllows } from './permissions';
import { memberNames } from './professionals';
import { sessionValues, type ValuedAttendance, type ValuedItem } from './session-values';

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
 * Sessões realizadas no mês, com o valor de cada uma. O valor depende de todos os itens e atendimentos do
 * acompanhamento, inclusive os de outros meses, lidos em lote por uma subconsulta. Uma única fotografia do banco.
 */
async function valuedMonth(tenantId: string, month: string) {
  const { start, end } = monthBoundsUtc(month);
  return getDatabase().transaction(async (tx) => {
    const inMonth = and(
      eq(attendances.tenantId, tenantId), eq(attendances.status, 'performed'),
      gte(attendances.performedAt, start), lt(attendances.performedAt, end),
    );
    const performed = await tx.select({
      id: attendances.id, followupId: attendances.followupId, performedAt: attendances.performedAt,
      performedByUserId: attendances.performedByUserId, patientId: attendances.patientId, procedureName: attendances.procedureName,
    }).from(attendances).where(inMonth);
    const followupIds = tx.select({ id: attendances.followupId }).from(attendances).where(and(inMonth, isNotNull(attendances.followupId)));
    const followupRows = await tx.select({ id: followups.id, offerType: followups.offerType, priceCents: followups.priceCents })
      .from(followups).where(and(eq(followups.tenantId, tenantId), inArray(followups.id, followupIds)));
    const itemRows = await tx.select({
      id: followupItems.id, followupId: followupItems.followupId, createdAt: followupItems.createdAt, sessionsTotal: followupItems.sessionsTotal,
      priceCents: followupItems.priceCents, comboId: followupItems.comboId, packagePriceCents: followupItems.packagePriceCents,
    }).from(followupItems).where(and(eq(followupItems.tenantId, tenantId), inArray(followupItems.followupId, followupIds)));
    const sessionRows = await tx.select({
      id: attendances.id, followupId: attendances.followupId, followupItemId: attendances.followupItemId,
      performedAt: attendances.performedAt, status: attendances.status,
    }).from(attendances).where(and(eq(attendances.tenantId, tenantId), eq(attendances.status, 'performed'), inArray(attendances.followupId, followupIds)));

    const items = groupBy<ValuedItem & { followupId: string }, string>(itemRows, (row) => row.followupId);
    const sessions = groupBy<ValuedAttendance & { followupId: string | null }, string | null>(sessionRows, (row) => row.followupId);
    const values = new Map<string, number | null>();
    for (const followup of followupRows) {
      for (const [id, cents] of sessionValues(followup, items.get(followup.id) ?? [], sessions.get(followup.id) ?? [])) values.set(id, cents);
    }
    const rates = await tx.select({ userId: professionalCommissions.userId, startsOn: professionalCommissions.startsOn, basisPoints: professionalCommissions.basisPoints })
      .from(professionalCommissions).where(eq(professionalCommissions.tenantId, tenantId));
    const report = commissionReport(performed.map((row) => ({
      id: row.id, performedByUserId: row.performedByUserId, date: civilDateOf(row.performedAt), valueCents: values.get(row.id) ?? null,
    })), rates);
    return { report, attendances: performed };
  }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
}

const byName = <T extends { name: string; userId: string }>(rows: T[]) =>
  rows.sort((a, b) => a.name.localeCompare(b.name, 'pt-BR') || a.userId.localeCompare(b.userId));

/** Totais do mês por pessoa. */
export async function getCommissionSummary(tenantId: string, monthInput: unknown) {
  const month = requireMonth(monthInput);
  const { report } = await valuedMonth(tenantId, month);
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
export async function getCommissionDetail(tenantId: string, userId: string, monthInput: unknown) {
  const month = requireMonth(monthInput);
  const member = await requireMember(tenantId, userId);
  const { report, attendances: performed } = await valuedMonth(tenantId, month);
  const own = report.lines.filter((line) => line.performedByUserId === userId);
  const byId = new Map(performed.map((row) => [row.id, row]));
  const patientIds = [...new Set(own.map((line) => byId.get(line.attendanceId)!.patientId))];
  const patientRows = patientIds.length
    ? await getDatabase().select({ id: patients.id, name: patients.fullName }).from(patients)
      .where(and(eq(patients.tenantId, tenantId), inArray(patients.id, patientIds)))
    : [];
  const patientNames = new Map(patientRows.map((row) => [row.id, row.name]));
  const line = ({ attendanceId, date, valueCents, basisPoints, commissionCents }: CommissionLine) => {
    const attendance = byId.get(attendanceId)!;
    return {
      attendanceId, date, performedAt: attendance.performedAt, patientId: attendance.patientId,
      patientName: patientNames.get(attendance.patientId) ?? '', procedureName: attendance.procedureName,
      valueCents, basisPoints, commissionCents,
    };
  };
  const lines = own.map(line).sort((a, b) => a.performedAt.getTime() - b.performedAt.getTime() || a.attendanceId.localeCompare(b.attendanceId));
  return {
    month, userId, name: member.name,
    summary: {
      attendances: lines.length,
      withoutValue: lines.filter((row) => row.valueCents === null).length,
      valueCents: lines.reduce((total, row) => total + (row.valueCents ?? 0), 0),
      commissionCents: lines.reduce((total, row) => total + (row.commissionCents ?? 0), 0),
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
