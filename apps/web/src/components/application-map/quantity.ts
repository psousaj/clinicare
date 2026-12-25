import { applicationAmount, canonicalQuantity } from '@clinicare/config/application-map';
import type { ApplicationUnit } from './types';

/**
 * Quantidade digitada, com vírgula ou ponto, no formato gravado, ou `null` se não valer: `0,10` vira `0.1`.
 */
export const normalizeQuantity = (value: string) => canonicalQuantity(value.trim().replace(',', '.'));

/** Por que a quantidade digitada não vale, ou `null`. `1.500` é recusado: podia ser mil e quinhentos ou um e meio. */
export function quantityError(value: string): string | null {
  const text = value.trim();
  if (!text) return 'Informe a quantidade.';
  if (/^0*[1-9]\d*\.\d{3}$/.test(text)) return `Use vírgula para decimais: ${text.replace('.', ',')} ou ${text.replace('.', '')}.`;
  if (/[.,]\d{4,}$/.test(text)) return 'Use até 3 casas decimais.';
  if (/^0+(?:[.,]0*)?$/.test(text)) return 'A quantidade precisa ser maior que zero.';
  return normalizeQuantity(text) ? null : 'Informe um número, como 4 ou 0,5.';
}

export const quantityText = (quantity: string) => quantity.replace('.', ',');

export const unitNames: Record<ApplicationUnit, string> = { U: 'U (unidades)', ml: 'ml', mg: 'mg', ampoule: 'Ampola' };
/** `4 U`, `0,5 ml`, `1 ampola`, `2 ampolas`. */
export const amount = applicationAmount;
