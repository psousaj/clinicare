import { describe, expect, it } from 'bun:test';
import { applicationAmount, applicationSide, applicationTotals, canonicalQuantity, type ApplicationUnit } from './application-map';

const point = (product: string, quantity: string, unit: ApplicationUnit = 'ml') => ({ product, quantity, unit });

describe('canonicalQuantity', () => {
  it.each([['4', '4'], ['0.5', '0.5'], ['0.125', '0.125'], ['2.50', '2.5'], ['007', '7'], ['1.000', '1'], ['999999.999', '999999.999']])('%s vira %s', (typed, canonical) => {
    expect(canonicalQuantity(typed)).toBe(canonical);
  });
  // No servidor só vale o ponto, sem espaços: a vírgula é do teclado, e o editor já a troca.
  it.each(['', '0', '0.000', '-1', '+1', '1e3', '1.2345', '1,5', '1.234,5', '.5', '5.', ' 1', '4 U', '1000000', '0000001.5x', 'NaN'])('recusa %p', (typed) => {
    expect(canonicalQuantity(typed)).toBeNull();
  });
  it('recusa número, que já passou por ponto flutuante', () => {
    expect([canonicalQuantity(4), canonicalQuantity(null), canonicalQuantity(undefined)]).toEqual([null, null, null]);
  });
});

// Os mesmos casos de `apps/web/src/components/application-map/totals.test.ts`.
describe('applicationTotals', () => {
  it('soma decimais sem erro de ponto flutuante', () => {
    expect(applicationTotals([point('Ácido', '0.1'), point('Ácido', '0.2')])).toEqual([{ product: 'Ácido', unit: 'ml', quantity: '0.3', points: 2 }]);
    expect(applicationTotals(Array.from({ length: 1000 }, () => point('Ácido', '0.001')))[0]).toMatchObject({ quantity: '1', points: 1000 });
    expect(applicationTotals([point('Ácido', '999999.999'), point('Ácido', '0.001')])[0]!.quantity).toBe('1000000');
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

describe('texto do ponto', () => {
  it('escreve a unidade no singular e no plural', () => {
    expect([applicationAmount('1', 'ampoule'), applicationAmount('1.5', 'ampoule'), applicationAmount('2', 'ampoule'), applicationAmount('10', 'ampoule'), applicationAmount('0.5', 'ml')])
      .toEqual(['1 ampola', '1,5 ampola', '2 ampolas', '10 ampolas', '0,5 ml']);
  });
  it('diz o lado do paciente, que de frente é o contrário do lado da imagem', () => {
    expect([applicationSide('face_front', 2000), applicationSide('face_front', 8000), applicationSide('face_front', 5100)]).toEqual(['lado direito do paciente', 'lado esquerdo do paciente', 'centro']);
    expect([applicationSide('body_front', 2000), applicationSide('body_back', 2000), applicationSide('body_back', 8000)]).toEqual(['lado direito do paciente', 'lado esquerdo do paciente', 'lado direito do paciente']);
    expect([applicationSide('face_right', 9000), applicationSide('face_left', 1000)]).toEqual(['lado direito do paciente', 'lado esquerdo do paciente']);
  });
});
