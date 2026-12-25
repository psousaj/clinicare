/**
 * Valor digitado em reais como centavos inteiros, ou `null` se não der para entender. Lê os dígitos, sem passar por
 * ponto flutuante: `1.234,56`, `1234,5`, `1234.56` e `R$ 10` valem; `1.234` é mil duzentos e trinta e quatro.
 */
export function parseReais(value: string): number | null {
  const text = value.replace(/^\s*R\$/i, '').replace(/\s/g, '');
  const match = /^(\d{1,3}(?:\.\d{3})+)(?:,(\d{1,2}))?$/.exec(text) ?? /^(\d+)(?:[.,](\d{1,2}))?$/.exec(text);
  if (!match) return null;
  const cents = Number(match[1]!.replaceAll('.', '')) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
  return Number.isSafeInteger(cents) ? cents : null;
}

/** Centavos como texto para um campo de valor: `35000` vira `350,00`. */
export const reaisInput = (cents: number) => `${Math.floor(cents / 100)},${String(cents % 100).padStart(2, '0')}`;
