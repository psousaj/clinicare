import { describe, expect, it } from 'vitest';
import { parseReais, reaisInput } from './money';

describe('valor em reais', () => {
  it.each([
    ['350,00', 35000], ['350', 35000], ['350,5', 35050], ['1.234,56', 123456], ['1.234', 123400], ['1234.56', 123456], ['R$ 10', 1000], [' 0,01 ', 1], ['1.234.567,89', 123456789],
    // Valores que `Number(x) * 100` erraria: 1.15 * 100 = 114.99999999999999.
    ['1,15', 115], ['8,20', 820], ['4,35', 435], ['1005,01', 100501],
  ])('%s vira %i centavos', (text, cents) => expect(parseReais(text)).toBe(cents));

  it.each(['', 'abc', '-5', '1,234', '1.23,4', '10,', '1e3', '99999999999999999'])('recusa %s', (text) => expect(parseReais(text)).toBeNull());

  it('vai e volta sem perder centavos', () => {
    for (const cents of [1, 99, 100, 101, 35000, 123456, 999999999]) expect(parseReais(reaisInput(cents))).toBe(cents);
  });
});
