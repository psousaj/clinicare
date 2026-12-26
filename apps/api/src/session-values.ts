// Valor de cada sessão realizada (spec 2.0, bloco E). Cálculo puro: quem chama lê as linhas do banco.

export type ValuedFollowup = { offerType: string; priceCents: number };
export type ValuedItem = { id: string; createdAt: Date; sessionsTotal: number; priceCents: number; comboId?: string | null; packagePriceCents?: number | null };
export type ValuedAttendance = { id: string; followupItemId: string | null; performedAt: Date; status: string };

const compareIds = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Quanto de `totalCents` cabe a cada item, na ordem dada: rateio por preço da sessão × sessões, com os centavos que
 * sobram no último. Se todos os preços forem zero, o peso é o número de sessões. O orçamento mostra a mesma divisão.
 */
export function itemShares(totalCents: number, group: ReadonlyArray<{ priceCents: number; sessionsTotal: number }>): number[] {
  // BigInt: preço × peso passa de 2^53.
  let weights = group.map((item) => BigInt(item.priceCents) * BigInt(item.sessionsTotal));
  if (weights.every((weight) => weight === 0n)) weights = group.map((item) => BigInt(item.sessionsTotal));
  const weightSum = weights.reduce((sum, weight) => sum + weight, 0n);
  let remaining = totalCents;
  return group.map((_, position) => {
    const share = position === group.length - 1 ? remaining : Number((BigInt(totalCents) * weights[position]!) / weightSum);
    remaining -= share;
    return share;
  });
}

/**
 * Valor em centavos de cada atendimento realizado de um acompanhamento. Recebe todos os itens e atendimentos dele:
 * a posição da sessão e o fechamento do pacote dependem do conjunto. Cancelados ficam fora do resultado;
 * `null` é atendimento sem valor (sem acompanhamento ou além das sessões contratadas).
 */
export function sessionValues(followup: ValuedFollowup | null, items: readonly ValuedItem[], attendances: readonly ValuedAttendance[]): Map<string, number | null> {
  const performed = attendances.filter((attendance) => attendance.status === 'performed')
    .sort((a, b) => a.performedAt.getTime() - b.performedAt.getTime() || compareIds(a.id, b.id));
  const values = new Map<string, number | null>(performed.map((attendance) => [attendance.id, null]));
  if (!followup) return values;

  const sessionsOf = new Map<string, ValuedAttendance[]>();
  for (const attendance of performed) {
    if (!attendance.followupItemId) continue;
    const sessions = sessionsOf.get(attendance.followupItemId);
    if (sessions) sessions.push(attendance);
    else sessionsOf.set(attendance.followupItemId, [attendance]);
  }

  // Só as sessões contratadas recebem valor; `centsAt` é o valor da sessão de posição `index` (a partir de 0).
  const assign = (item: ValuedItem, centsAt: (index: number) => number) => {
    (sessionsOf.get(item.id) ?? []).slice(0, item.sessionsTotal).forEach((attendance, index) => values.set(attendance.id, centsAt(index)));
  };

  // Entre os itens, pela divisão de `itemShares`; dentro do item, em partes iguais, com a sobra na última sessão.
  const prorate = (totalCents: number, group: readonly ValuedItem[]) => {
    itemShares(totalCents, group).forEach((share, position) => {
      const item = group[position]!;
      const each = Math.floor(share / item.sessionsTotal);
      assign(item, (index) => (index === item.sessionsTotal - 1 ? share - each * index : each));
    });
  };

  const sorted = [...items].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || compareIds(a.id, b.id));
  if (followup.offerType !== 'event') {
    prorate(followup.priceCents, sorted);
    return values;
  }

  // Evento: avulso pelo preço da sessão; combo pelo preço do pacote, só quando foi feito inteiro.
  const packages = new Map<string, ValuedItem[]>();
  for (const item of sorted) {
    if (!item.comboId) assign(item, () => item.priceCents);
    else packages.set(item.comboId, [...(packages.get(item.comboId) ?? []), item]);
  }
  for (const pack of packages.values()) {
    if (pack.every((item) => (sessionsOf.get(item.id)?.length ?? 0) >= item.sessionsTotal)) prorate(pack[0]!.packagePriceCents ?? 0, pack);
    else for (const item of pack) assign(item, () => 0);
  }
  return values;
}
