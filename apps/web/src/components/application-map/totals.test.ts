import { describe, expect, it } from 'vitest';
import { amount, normalizeQuantity, quantityError } from './quantity';
import { applicationTotals } from './totals';
import type { ApplicationUnit } from './types';

const point = (product: string, quantity: string, unit: ApplicationUnit = 'ml') => ({ product, quantity, unit });

describe('normalizeQuantity', () => {
  it.each([['4', '4'], ['0,5', '0.5'], ['0.125', '0.125'], [' 2,50 ', '2.5'], ['007', '7'], ['1,000', '1'], ['999999,999', '999999.999']])('%s vira %s', (typed, canonical) => {
    expect(normalizeQuantity(typed)).toBe(canonical);
  });
  it.each(['', '0', '0,000', '-1', '+1', '1e3', '1,2345', '1.234,5', ',5', '5,', '4 U', '1000000', 'NaN'])('recusa %s', (typed) => {
    expect(normalizeQuantity(typed)).toBeNull();
  });
  it('explica a recusa e não adivinha se o ponto é de milhar', () => {
    expect(quantityError('1.500')).toBe('Use vírgula para decimais: 1,500 ou 1500.');
    expect(quantityError('0.125')).toBeNull();
    expect(quantityError('1,2345')).toBe('Use até 3 casas decimais.');
    expect(quantityError('0,0')).toBe('A quantidade precisa ser maior que zero.');
  });
  it('escreve a unidade no singular e no plural', () => {
    expect([amount('1', 'ampoule'), amount('1.5', 'ampoule'), amount('2', 'ampoule'), amount('10', 'ampoule'), amount('0.5', 'ml')]).toEqual(['1 ampola', '1,5 ampola', '2 ampolas', '10 ampolas', '0,5 ml']);
  });
});

describe('applicationTotals', () => {
  it('soma decimais sem erro de ponto flutuante', () => {
    expect(applicationTotals([point('Ácido', '0.1'), point('Ácido', '0.2')])).toEqual([{ product: 'Ácido', unit: 'ml', quantity: '0.3', points: 2 }]);
    expect(applicationTotals(Array.from({ length: 1000 }, () => point('Ácido', '0.001')))[0]).toMatchObject({ quantity: '1', points: 1000 });
    expect(applicationTotals([point('Ácido', '999999.999'), point('Ácido', '0.001')])[0]!.quantity).toBe('1000000');
  });
  it('aceita vírgula', () => {
    expect(applicationTotals([point('Ácido', '0,55'), point('Ácido', '1.4')])[0]!.quantity).toBe('1.95');
  });
  it('nunca soma unidades diferentes', () => {
    expect(applicationTotals([point('Toxina', '4', 'U'), point('Toxina', '1', 'ampoule'), point('Toxina', '2', 'U'), point('Toxina', '1', 'mg')])).toEqual([
      { product: 'Toxina', unit: 'U', quantity: '6', points: 2 }, { product: 'Toxina', unit: 'ampoule', quantity: '1', points: 1 }, { product: 'Toxina', unit: 'mg', quantity: '1', points: 1 },
    ]);
  });
  it('agrupa sem diferenciar maiúsculas, acentos e espaços, com o primeiro nome', () => {
    expect(applicationTotals([point(' Ácido Hialurônico', '1'), point('acido  hialuronico', '1'), point('ÁCIDOHIALURÔNICO ', '1'), point('Ácido polilático', '1')])).toEqual([
      { product: 'Ácido Hialurônico', unit: 'ml', quantity: '3', points: 3 }, { product: 'Ácido polilático', unit: 'ml', quantity: '1', points: 1 },
    ]);
  });
  it('falha em vez de somar a menos', () => {
    expect(() => applicationTotals([point('Ácido', '1'), point('Ácido', 'x')])).toThrow(RangeError);
  });
  it('sem pontos, sem totais', () => expect(applicationTotals([])).toEqual([]));
});
