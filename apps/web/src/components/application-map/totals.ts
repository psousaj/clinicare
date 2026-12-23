import { normalizeQuantity } from './quantity';
import type { ApplicationPoint, ApplicationTotal } from './types';

/** Mesmo produto apesar de maiúsculas, acentos e espaços. */
export const productKey = (name: string) => name.normalize('NFD').replace(/\p{M}/gu, '').replace(/\s+/g, '').toLowerCase();

function thousandths(quantity: string) {
  const canonical = normalizeQuantity(quantity);
  // Somar menos do que foi aplicado sem avisar seria pior do que falhar.
  if (!canonical) throw new RangeError('Quantidade fora do formato: decimal com até 3 casas, maior que zero.');
  const [integer, decimals = ''] = canonical.split('.');
  return BigInt(integer! + decimals.padEnd(3, '0'));
}

function fromThousandths(value: bigint) {
  const digits = value.toString().padStart(4, '0');
  const decimals = digits.slice(-3).replace(/0+$/, '');
  return digits.slice(0, -3) + (decimals && `.${decimals}`);
}

/** Total por produto e unidade, na ordem em que aparecem e com o nome do primeiro ponto. Unidades diferentes nunca se somam. */
export function applicationTotals(points: Pick<ApplicationPoint, 'product' | 'quantity' | 'unit'>[]): ApplicationTotal[] {
  const groups = new Map<string, { product: string; unit: ApplicationPoint['unit']; sum: bigint; points: number }>();
  for (const { product, quantity, unit } of points) {
    const key = `${unit}|${productKey(product)}`;
    const group = groups.get(key) ?? { product: product.trim(), unit, sum: 0n, points: 0 };
    group.sum += thousandths(quantity);
    group.points += 1;
    groups.set(key, group);
  }
  return [...groups.values()].map(({ product, unit, sum, points: count }) => ({ product, unit, quantity: fromThousandths(sum), points: count }));
}
