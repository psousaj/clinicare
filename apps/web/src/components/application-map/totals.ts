import { applicationTotals as sharedTotals } from '@clinicare/config/application-map';
import { pointCount } from './points';
import { amount, normalizeQuantity } from './quantity';
import type { ApplicationPoint, ApplicationTotal } from './types';

/** Total por produto e unidade. Aceita também vírgula; quantidade inválida lança `RangeError`, como na regra compartilhada. */
export const applicationTotals = (points: Pick<ApplicationPoint, 'product' | 'quantity' | 'unit'>[]): ApplicationTotal[] =>
  sharedTotals(points.map(({ product, quantity, unit }) => ({ product, unit, quantity: normalizeQuantity(quantity) ?? quantity })));

/** `Toxina 42 U em 14 pontos`, `Toxina 42 U e Ácido 1 ml em 16 pontos`. */
export const totalsSentence = ({ points, totals }: { points: number; totals: ApplicationTotal[] }) =>
  `${new Intl.ListFormat('pt-BR').format(totals.map(({ product, quantity, unit }) => `${product} ${amount(quantity, unit)}`))} em ${pointCount(points)}`;
