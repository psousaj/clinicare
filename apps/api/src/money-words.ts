// Valor por extenso, em português do Brasil, para o recibo.

const UNITS = ['', 'um', 'dois', 'três', 'quatro', 'cinco', 'seis', 'sete', 'oito', 'nove', 'dez', 'onze', 'doze', 'treze', 'quatorze', 'quinze', 'dezesseis', 'dezessete', 'dezoito', 'dezenove'];
const TENS = ['', '', 'vinte', 'trinta', 'quarenta', 'cinquenta', 'sessenta', 'setenta', 'oitenta', 'noventa'];
const HUNDREDS = ['', 'cento', 'duzentos', 'trezentos', 'quatrocentos', 'quinhentos', 'seiscentos', 'setecentos', 'oitocentos', 'novecentos'];
const MAX_CENTS = 99_999_999_999;

// De 1 a 999.
function hundredsInWords(value: number): string {
  if (value === 100) return 'cem';
  const rest = value % 100;
  const low = rest < 20 ? [UNITS[rest]] : [TENS[Math.floor(rest / 10)], UNITS[rest % 10]];
  return [HUNDREDS[Math.floor(value / 100)], ...low].filter(Boolean).join(' e ');
}

// De 1 a 999.999.999. O "e" entre os grupos só entra antes do último, se ele for menor que 100 ou centena exata.
function integerInWords(value: number) {
  const millions = Math.floor(value / 1_000_000);
  const thousands = Math.floor(value / 1000) % 1000;
  const units = value % 1000;
  const groups = [
    { value: millions, words: () => `${hundredsInWords(millions)} ${millions === 1 ? 'milhão' : 'milhões'}` },
    { value: thousands, words: () => (thousands === 1 ? 'mil' : `${hundredsInWords(thousands)} mil`) },
    { value: units, words: () => hundredsInWords(units) },
  ].filter((group) => group.value > 0);
  return groups.map((group, index) => {
    if (index === 0) return group.words();
    const joinWithAnd = index === groups.length - 1 && (group.value < 100 || group.value % 100 === 0);
    return `${joinWithAnd ? 'e ' : ''}${group.words()}`;
  }).join(' ');
}

export function centsInWords(cents: number): string {
  if (!Number.isInteger(cents) || cents < 0 || cents > MAX_CENTS) throw new RangeError('Valor por extenso: informe centavos inteiros de 0 a 999.999.999,99.');
  if (cents === 0) return 'zero reais';
  const reais = Math.floor(cents / 100);
  const rest = cents % 100;
  const parts: string[] = [];
  // Milhão exato pede "de": "um milhão de reais".
  if (reais) parts.push(`${integerInWords(reais)} ${reais === 1 ? 'real' : reais % 1_000_000 === 0 ? 'de reais' : 'reais'}`);
  if (rest) parts.push(`${hundredsInWords(rest)} ${rest === 1 ? 'centavo' : 'centavos'}`);
  return parts.join(' e ');
}
