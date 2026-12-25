// Repasse por profissional (spec 2.0, bloco E; ADR 0013): conta só o que o paciente já pagou.
// Cálculo gerencial e puro: não gera pagamento. O "agora" vem de quem chama.
import { civilDateOf } from './civil-date';

/** Percentual de uma pessoa em pontos-base (10000 = 100%), válido a partir de `startsOn` (AAAA-MM-DD). */
export type CommissionRate = { userId: string; startsOn: string; basisPoints: number };
/** `valueCents` é o valor cheio da sessão; null é atendimento sem preço gravado. */
export type CommissionAttendance = { id: string; followupId: string | null; performedByUserId: string | null; performedAt: Date; valueCents: number | null };
/** `totalDueCents` é o preço do acompanhamento, o mesmo do saldo. `payments` são os não excluídos, de qualquer data. */
export type CommissionFollowup = { id: string; totalDueCents: number; payments: ReadonlyArray<{ receivedAt: Date; amountCents: number }> };
/** `start` incluído, `end` excluído. */
export type CommissionPeriod = { start: Date; end: Date };

export type CommissionLine = {
  attendanceId: string; performedByUserId: string | null; date: string; performedAt: Date; valueCents: number | null;
  /** Do valor da sessão, quanto foi liberado pelo recebido no período. */
  releasedCents: number | null;
  /** Do valor da sessão, quanto o paciente ainda não tinha pago no fim do período. */
  pendingCents: number | null;
  basisPoints: number | null; commissionCents: number | null;
};
/** `attendances` conta as sessões listadas; os valores somam só as que têm preço. */
export type CommissionGroup = { attendances: number; withoutValue: number; valueCents: number; releasedCents: number; pendingCents: number };
export type CommissionReport = {
  lines: CommissionLine[];
  totals: Array<CommissionGroup & { userId: string; commissionCents: number }>;
  withoutProfessional: CommissionGroup;
  withoutRate: Array<CommissionGroup & { userId: string }>;
};

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const emptyGroup = (): CommissionGroup => ({ attendances: 0, withoutValue: 0, valueCents: 0, releasedCents: 0, pendingCents: 0 });

function count(group: CommissionGroup, line: CommissionLine) {
  group.attendances += 1;
  if (line.valueCents === null) group.withoutValue += 1;
  group.valueCents += line.valueCents ?? 0;
  group.releasedCents += line.releasedCents ?? 0;
  group.pendingCents += line.pendingCents ?? 0;
}

// Percentuais de cada pessoa, do início mais recente para o mais antigo.
function ratesByUser(rates: readonly CommissionRate[]) {
  const byUser = new Map<string, CommissionRate[]>();
  for (const rate of rates) {
    if (!Number.isInteger(rate.basisPoints) || rate.basisPoints < 0 || rate.basisPoints > 10000) throw new RangeError('Percentual de repasse deve estar entre 0 e 10000 pontos-base.');
    const own = byUser.get(rate.userId) ?? [];
    if (own.some((other) => other.startsOn === rate.startsOn)) throw new RangeError('Há dois percentuais de repasse com a mesma data de início.');
    byUser.set(rate.userId, [...own, rate]);
  }
  for (const own of byUser.values()) own.sort((a, b) => compare(b.startsOn, a.startsOn));
  return byUser;
}

/** Meio centavo para cima, para números não negativos. BigInt: valor × recebido × percentual passa de 2^53. */
const roundHalfUp = (numerator: bigint, denominator: bigint) => Number((2n * numerator + denominator) / (2n * denominator));

/**
 * Acumulado de uma sessão até `cut`: valor × min(recebido até lá, total devido) / total devido, se já tinha sido
 * realizada; senão zero. Cada número é arredondado uma vez sobre o acumulado, então os períodos somam exatamente.
 */
function releasedUntil(attendance: CommissionAttendance & { valueCents: number }, followup: CommissionFollowup | undefined, basisPoints: number, cut: number) {
  const due = followup?.totalDueCents ?? 0;
  if (due <= 0 || attendance.performedAt.getTime() >= cut) return { releasedCents: 0, commissionCents: 0 };
  let received = 0;
  for (const payment of followup!.payments) if (payment.receivedAt.getTime() < cut) received += payment.amountCents;
  const part = BigInt(attendance.valueCents) * BigInt(Math.min(received, due));
  return { releasedCents: roundHalfUp(part, BigInt(due)), commissionCents: roundHalfUp(part * BigInt(basisPoints), BigInt(due) * 10_000n) };
}

/**
 * Linhas do período: sessões que liberaram valor nele (realizadas em qualquer data até então) e sessões realizadas
 * nele, mesmo sem nada liberado. O que é datado depois de `now` ainda não conta.
 */
export function commissionReport(input: {
  period: CommissionPeriod; now: Date;
  attendances: readonly CommissionAttendance[]; followups: readonly CommissionFollowup[]; rates: readonly CommissionRate[];
}): CommissionReport {
  const byUser = ratesByUser(input.rates);
  const followups = new Map(input.followups.map((followup) => [followup.id, followup]));
  const totals = new Map<string, CommissionReport['totals'][number]>();
  const withoutRate = new Map<string, CommissionReport['withoutRate'][number]>();
  const withoutProfessional = emptyGroup();
  const after = input.now.getTime() + 1;
  const start = Math.min(input.period.start.getTime(), after);
  const end = Math.min(input.period.end.getTime(), after);

  const lines = input.attendances.flatMap((attendance): CommissionLine[] => {
    const { id: attendanceId, followupId, performedByUserId: userId, performedAt, valueCents } = attendance;
    const time = performedAt.getTime();
    if (time >= end) return [];
    const performedInPeriod = time >= start;
    // Vale o percentual de início mais recente até o dia do atendimento, e não o do dia do pagamento.
    const date = civilDateOf(performedAt);
    const basisPoints = userId === null ? null : byUser.get(userId)?.find((rate) => rate.startsOn <= date)?.basisPoints ?? null;
    const line = { attendanceId, performedByUserId: userId, date, performedAt, valueCents, basisPoints };
    if (valueCents === null) return performedInPeriod ? [{ ...line, releasedCents: null, pendingCents: null, commissionCents: null }] : [];

    const followup = followupId === null ? undefined : followups.get(followupId);
    const session = { ...attendance, valueCents };
    const before = releasedUntil(session, followup, basisPoints ?? 0, start);
    const until = releasedUntil(session, followup, basisPoints ?? 0, end);
    const releasedCents = until.releasedCents - before.releasedCents;
    const commissionCents = until.commissionCents - before.commissionCents;
    // O centavo do repasse pode virar num período em que o do valor liberado não vira.
    if (!performedInPeriod && releasedCents === 0 && commissionCents === 0) return [];
    const pendingCents = (followup?.totalDueCents ?? 0) > 0 ? valueCents - until.releasedCents : 0;
    return [{ ...line, releasedCents, pendingCents, commissionCents: basisPoints === null ? null : commissionCents }];
  }).sort((a, b) => a.performedAt.getTime() - b.performedAt.getTime() || compare(a.attendanceId, b.attendanceId));

  for (const line of lines) {
    const userId = line.performedByUserId;
    if (userId === null) count(withoutProfessional, line);
    else if (line.basisPoints === null) {
      const group = withoutRate.get(userId) ?? { userId, ...emptyGroup() };
      count(group, line);
      withoutRate.set(userId, group);
    } else {
      const group = totals.get(userId) ?? { userId, ...emptyGroup(), commissionCents: 0 };
      count(group, line);
      group.commissionCents += line.commissionCents ?? 0;
      totals.set(userId, group);
    }
  }

  const byUserId = <T extends { userId: string }>(groups: Map<string, T>) => [...groups.values()].sort((a, b) => compare(a.userId, b.userId));
  return { lines, totals: byUserId(totals), withoutProfessional, withoutRate: byUserId(withoutRate) };
}
