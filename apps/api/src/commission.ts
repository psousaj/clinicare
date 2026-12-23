// Repasse por profissional (spec 2.0, bloco E). Cálculo gerencial e puro: não gera pagamento.

/** Percentual de uma pessoa em pontos-base (10000 = 100%), válido a partir de `startsOn` (AAAA-MM-DD). */
export type CommissionRate = { userId: string; startsOn: string; basisPoints: number };
/** `date` é o dia civil do atendimento; `valueCents` null é atendimento sem preço gravado. */
export type CommissionAttendance = { id: string; performedByUserId: string | null; date: string; valueCents: number | null };

export type CommissionLine = {
  attendanceId: string; performedByUserId: string | null; date: string;
  valueCents: number | null; basisPoints: number | null; commissionCents: number | null;
};
/** `attendances` conta todos; `valueCents` soma só os que têm valor. */
export type CommissionGroup = { attendances: number; withoutValue: number; valueCents: number };
export type CommissionReport = {
  lines: CommissionLine[];
  totals: Array<CommissionGroup & { userId: string; commissionCents: number }>;
  withoutProfessional: CommissionGroup;
  withoutRate: Array<CommissionGroup & { userId: string }>;
};

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const emptyGroup = (): CommissionGroup => ({ attendances: 0, withoutValue: 0, valueCents: 0 });

function count(group: CommissionGroup, valueCents: number | null) {
  group.attendances += 1;
  if (valueCents === null) group.withoutValue += 1;
  else group.valueCents += valueCents;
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

export function commissionReport(attendances: readonly CommissionAttendance[], rates: readonly CommissionRate[]): CommissionReport {
  const byUser = ratesByUser(rates);
  const totals = new Map<string, CommissionReport['totals'][number]>();
  const withoutRate = new Map<string, CommissionReport['withoutRate'][number]>();
  const withoutProfessional = emptyGroup();

  const lines = [...attendances].sort((a, b) => compare(a.date, b.date) || compare(a.id, b.id)).map((attendance): CommissionLine => {
    const { id: attendanceId, performedByUserId: userId, date, valueCents } = attendance;
    // Vale o percentual de início mais recente até o dia do atendimento.
    const basisPoints = userId === null ? null : byUser.get(userId)?.find((rate) => rate.startsOn <= date)?.basisPoints ?? null;
    // Arredonda por sessão, meio centavo para cima, para a soma das linhas bater com o total.
    const commissionCents = valueCents === null || basisPoints === null ? null : Math.floor((valueCents * basisPoints + 5000) / 10000);

    if (userId === null) count(withoutProfessional, valueCents);
    else if (basisPoints === null) {
      const group = withoutRate.get(userId) ?? { userId, ...emptyGroup() };
      count(group, valueCents);
      withoutRate.set(userId, group);
    } else {
      const group = totals.get(userId) ?? { userId, ...emptyGroup(), commissionCents: 0 };
      count(group, valueCents);
      group.commissionCents += commissionCents ?? 0;
      totals.set(userId, group);
    }
    return { attendanceId, performedByUserId: userId, date, valueCents, basisPoints, commissionCents };
  });

  const byUserId = <T extends { userId: string }>(groups: Map<string, T>) => [...groups.values()].sort((a, b) => compare(a.userId, b.userId));
  return { lines, totals: byUserId(totals), withoutProfessional, withoutRate: byUserId(withoutRate) };
}
