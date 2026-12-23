import type { ApplicationUnit } from './types';

/** Casas inteiras aceitas. Folga de sobra para qualquer unidade e um limite claro para o servidor repetir. */
const INTEGER_DIGITS = 6;

/**
 * Quantidade digitada como decimal com ponto, sem zeros sobrando, ou `null` se não valer: `0,10` vira `0.1`.
 * Trabalha só com texto, sem ponto flutuante.
 */
export function normalizeQuantity(value: string): string | null {
  const match = /^(\d+)(?:[.,](\d{1,3}))?$/.exec(value.trim());
  if (!match) return null;
  const integer = match[1]!.replace(/^0+(?=\d)/, ''), decimals = (match[2] ?? '').replace(/0+$/, '');
  if (integer.length > INTEGER_DIGITS || (integer === '0' && !decimals)) return null;
  return decimals ? `${integer}.${decimals}` : integer;
}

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
export function amount(quantity: string, unit: ApplicationUnit) {
  const name = unit === 'ampoule' ? (/^[01](?:\.|$)/.test(quantity) ? 'ampola' : 'ampolas') : unit;
  return `${quantityText(quantity)} ${name}`;
}
