import { describe, expect, it } from 'bun:test';
import { centsInWords } from './money-words';

describe('valor por extenso', () => {
  it.each([
    [100, 'um real'],
    [201, 'dois reais e um centavo'],
    [10000, 'cem reais'],
    [10100, 'cento e um reais'],
    [100000, 'mil reais'],
    [120000, 'mil e duzentos reais'],
    [123000, 'mil duzentos e trinta reais'],
    [100000000, 'um milhão de reais'],
    [250000000, 'dois milhões e quinhentos mil reais'],
    [50, 'cinquenta centavos'],
  ])('%i centavos: %s', (cents, words) => {
    expect(centsInWords(cents)).toBe(words);
  });

  it.each([
    [0, 'zero reais'],
    [1, 'um centavo'],
    [1400, 'quatorze reais'],
    [2100, 'vinte e um reais'],
    [99999, 'novecentos e noventa e nove reais e noventa e nove centavos'],
    [100100, 'mil e um reais'],
    [110000, 'mil e cem reais'],
    [110100, 'mil cento e um reais'],
    [200000, 'dois mil reais'],
    [10000000, 'cem mil reais'],
    [100000100, 'um milhão e um reais'],
    [100100000, 'um milhão e mil reais'],
    [100020000, 'um milhão e duzentos reais'],
    [120000000, 'um milhão e duzentos mil reais'],
    [250003000, 'dois milhões quinhentos mil e trinta reais'],
    [123456789, 'um milhão duzentos e trinta e quatro mil quinhentos e sessenta e sete reais e oitenta e nove centavos'],
    [200000000, 'dois milhões de reais'],
    [100000050, 'um milhão de reais e cinquenta centavos'],
    [99999999999, 'novecentos e noventa e nove milhões novecentos e noventa e nove mil novecentos e noventa e nove reais e noventa e nove centavos'],
  ])('%i centavos: %s', (cents, words) => {
    expect(centsInWords(cents)).toBe(words);
  });

  it('recusa negativo, fração de centavo e valor acima do limite', () => {
    for (const cents of [-1, 1.5, 100_000_000_000, Number.NaN, Number.POSITIVE_INFINITY]) expect(() => centsInWords(cents)).toThrow(RangeError);
  });
});
