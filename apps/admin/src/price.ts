/**
 * Converte o preço digitado em centavos. Aceita vírgula ou ponto como separador decimal
 * ("149,90", "149.90") e ponto de milhar só junto com vírgula ("1.499,90").
 * Devolve null para vazio e undefined para valor inválido.
 */
export function parsePriceToCents(input: string): number | null | undefined {
  const text = input.trim();
  if (!text) return null;
  // Com vírgula, o ponto só vale como separador de milhar bem formado ("1.499,90", nunca "1.4.9,90").
  if (text.includes(',') && !/^(\d{1,3}(\.\d{3})+|\d+),\d{1,2}$/.test(text)) return undefined;
  const normalized = text.includes(',') ? text.replace(/\./g, '').replace(',', '.') : text;
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(normalized)) return undefined;
  return Math.round(Number(normalized) * 100);
}
