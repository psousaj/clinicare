import { applicationProductKey as productKey } from '@clinicare/config/application-map';
import { randomUuid } from '@/lib/idempotency';
import type { ApplicationPoint } from './types';
import { SCALE, views } from './views';

/** Sempre UUID, que é o que a API aceita, inclusive fora de HTTPS. */
export const newPointId = () => randomUuid();
export const pointCount = (count: number) => `${count} ${count === 1 ? 'ponto' : 'pontos'}`;
export const toScale = (fraction: number) => Math.min(SCALE, Math.max(0, Math.round(fraction * SCALE)));

/** Um passo de seta. O vertical compensa a altura da caixa, para os dois andarem a mesma distância na tela. */
export function nudge(point: ApplicationPoint, key: string, large: boolean): ApplicationPoint | null {
  const { width, height } = views[point.view].box;
  const stepX = large ? 250 : 25, stepY = Math.round((stepX * width) / height);
  const [dx, dy] = { ArrowLeft: [-stepX, 0], ArrowRight: [stepX, 0], ArrowUp: [0, -stepY], ArrowDown: [0, stepY] }[key] ?? [];
  if (dx === undefined || dy === undefined) return null;
  return { ...point, x: toScale((point.x + dx) / SCALE), y: toScale((point.y + dy) / SCALE) };
}

/** Pontos da vista a até `radius` pixels do toque, do mais perto para o mais longe. */
export function pointsNear(points: ApplicationPoint[], view: ApplicationPoint['view'], at: { x: number; y: number }, size: { width: number; height: number }, radius: number) {
  return points
    .filter((point) => point.view === view)
    .map((point) => ({ point, distance: Math.hypot((point.x / SCALE) * size.width - at.x, (point.y / SCALE) * size.height - at.y) }))
    .filter(({ distance }) => distance <= radius)
    .sort((a, b) => a.distance - b.distance)
    .map(({ point }) => point);
}

/** Pontos de outra sessão como novos. Lote e observação ficam de fora: valem só para o frasco e o dia em que foram anotados. */
export const copyPoints = (points: ApplicationPoint[]): ApplicationPoint[] => points.map(({ view, x, y, product, quantity, unit }) => ({ id: newPointId(), view, x, y, product, quantity, unit }));

/** Uma cor por produto, na ordem em que aparecem. É apoio: número e nome sempre acompanham. */
export function productTones(points: Pick<ApplicationPoint, 'product'>[]) {
  const keys = [...new Set(points.map(({ product }) => productKey(product)))];
  return (product: string) => keys.indexOf(productKey(product)) % 5;
}

type Place = { x: number; y: number };
/**
 * Onde escrever cada número num desenho parado, em que não há zoom. Ponto isolado leva o número em cima; os que se
 * sobreporiam vão para fora do grupo e deixam à vista o lugar exato, que o desenho liga por um traço.
 */
export function spreadLabels(anchors: Place[], radius: number, box: { width: number; height: number }): Place[] {
  const apart = radius * 2 + 4, clear = radius + 7;
  const near = anchors.map((anchor) => anchors.filter((other) => Math.hypot(other.x - anchor.x, other.y - anchor.y) < apart));
  const crowded = near.map((group) => group.length > 1);
  // Sem sorteio, nem quando dois pontos coincidem: o mesmo mapa sai sempre igual.
  const away = (from: Place, to: Place, index: number) => {
    const gap = Math.hypot(to.x - from.x, to.y - from.y);
    return gap < 0.01 ? { x: Math.cos(index * 2.4), y: Math.sin(index * 2.4), gap: 0 } : { x: (to.x - from.x) / gap, y: (to.y - from.y) / gap, gap };
  };
  const labels = anchors.map((anchor, index) => {
    if (!crowded[index]) return { ...anchor };
    const group = near[index]!;
    const middle = { x: group.reduce((sum, { x }) => sum + x, 0) / group.length, y: group.reduce((sum, { y }) => sum + y, 0) / group.length };
    const { x, y } = away(middle, anchor, index);
    return { x: anchor.x + x * clear, y: anchor.y + y * clear };
  });
  for (let round = 0; round < 150; round++) labels.forEach((label, index) => {
    if (!crowded[index]) return;
    const push = (from: Place, distance: number, share: number) => {
      const { x, y, gap } = away(from, label, index);
      if (gap >= distance) return;
      label.x += x * (distance - gap) * share;
      label.y += y * (distance - gap) * share;
    };
    labels.forEach((other, position) => { if (position !== index) push(other, apart, crowded[position] ? 0.5 : 1); });
    anchors.forEach((anchor, position) => { if (crowded[position]) push(anchor, clear, 1); });
    label.x = Math.min(box.width - radius, Math.max(radius, label.x));
    label.y = Math.min(box.height - radius, Math.max(radius, label.y));
  });
  return labels;
}

/** Data civil ou instante, no formato do dia. Data civil não passa pelo fuso do aparelho. */
export const sessionDate = (value: string) => (/^\d{4}-\d{2}-\d{2}$/.test(value) ? value.split('-').reverse().join('/') : new Date(value).toLocaleDateString('pt-BR'));
