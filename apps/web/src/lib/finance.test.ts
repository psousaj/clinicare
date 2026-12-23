import { describe, expect, it } from 'vitest';
import { clinicProfileErrors, formatCnpj, isValidCnpj, missingClinicData } from './clinicProfile';
import { clinicToday, comparisonBasis, formatPercent, parsePercent, rateOn, shiftMonth, variationText } from './finance';

const plain = (text: string) => text.replaceAll('\u00a0', ' ');
const closed = { month: '2026-01', periods: { inProgress: false, current: { from: '2026-01-01', to: '2026-01-31' }, previous: { from: '2025-12-01', to: '2025-12-31' } } };
const running = { month: '2026-12', periods: { inProgress: true, current: { from: '2026-12-01', to: '2026-12-23' }, previous: { from: '2026-11-01', to: '2026-11-23' } } };
const variation = (currentCents: number, previousCents: number, percent: number | null) => ({ currentCents, previousCents, changeCents: currentCents - previousCents, percent });

describe('comparação com o mês anterior', () => {
  it('diz com o quê compara: o mesmo trecho no mês em andamento, o mês inteiro nos demais', () => {
    expect(comparisonBasis(running)).toBe('Dezembro ainda não terminou: a comparação é de 1 a 23 de dezembro com 1 a 23 de novembro.');
    expect(comparisonBasis(closed)).toBe('Comparação com dezembro de 2025, mês inteiro.');
    expect(comparisonBasis({ month: '2026-12', periods: { ...running.periods, current: { from: '2026-12-01', to: '2026-12-01' }, previous: { from: '2026-11-01', to: '2026-11-01' } } }))
      .toContain('é de 1º de dezembro com 1º de novembro');
  });

  it('sem base não há percentual: nem 0%, nem infinito', () => {
    const text = plain(variationText('received', variation(50000, 0, null), running));
    expect(text).toBe('R$ 500,00 a mais: não houve recebimento no mesmo trecho de novembro.');
    expect(text).not.toMatch(/%|∞|Infinity/);
    expect(variationText('expenses', variation(0, 0, null), closed)).toBe('Também não houve despesa paga em dezembro de 2025.');
  });

  it('fala a diferença, e o percentual só quando ele diz algo', () => {
    expect(plain(variationText('received', variation(112500, 100000, 12.5), running))).toBe('R$ 125,00 a mais que no mesmo trecho de novembro (12,5%).');
    expect(plain(variationText('expenses', variation(80000, 100000, -20), closed))).toBe('R$ 200,00 a menos que em dezembro de 2025 (20%).');
    expect(variationText('received', variation(100, 100, 0), closed)).toBe('O mesmo que em dezembro de 2025.');
    expect(plain(variationText('received', variation(1000100, 100, 1000000), closed))).toBe('R$ 10.000,00 a mais que em dezembro de 2025.');
    expect(plain(variationText('balance', variation(30000, -10000, 400), closed))).toBe('R$ 400,00 a mais que em dezembro de 2025, quando o saldo foi -R$ 100,00.');
  });
});

describe('percentual em pontos-base', () => {
  it.each([['40', 4000], ['37,5', 3750], ['37.55', 3755], ['0,07', 7], ['1,10', 110], ['8,2 %', 820], ['0', 0], ['100', 10000], ['100,00', 10000]])('%s vira %i', (text, basisPoints) => {
    expect(parsePercent(text)).toBe(basisPoints);
  });
  it.each(['', '100,01', '101', '37,555', '-5', 'abc', '1e2', ',5'])('recusa "%s"', (text) => expect(parsePercent(text)).toBeNull());
  it('volta ao texto sem perder casas', () => {
    expect([4000, 3750, 7, 110, 0, 10000].map(formatPercent)).toEqual(['40%', '37,5%', '0,07%', '1,1%', '0%', '100%']);
  });
  it('vale o de início mais recente até o dia', () => {
    const rates = [{ startsOn: '2026-12-01', basisPoints: 4000 }, { startsOn: '2026-06-01', basisPoints: 3000 }];
    expect(rateOn(rates, '2026-11-30')?.basisPoints).toBe(3000);
    expect(rateOn(rates, '2026-12-01')?.basisPoints).toBe(4000);
    expect(rateOn(rates, '2026-05-31')).toBeUndefined();
  });
});

it('mês e dia seguem o calendário e o fuso da clínica', () => {
  expect(shiftMonth('2026-01', -1)).toBe('2025-12');
  expect(shiftMonth('2026-12', 1)).toBe('2027-01');
  expect(clinicToday(new Date('2027-01-01T02:30:00Z'))).toBe('2026-12-31');
});

describe('dados da clínica', () => {
  it('formata o CNPJ enquanto se digita e confere os dígitos', () => {
    expect(['1', '112', '112223', '112223330', '1122233300018', '11222333000181'].map(formatCnpj)).toEqual(['1', '11.2', '11.222.3', '11.222.333/0', '11.222.333/0001-8', '11.222.333/0001-81']);
    expect(isValidCnpj('11.222.333/0001-81')).toBe(true);
    expect(['11222333000182', '11111111111111', '112223330001'].some(isValidCnpj)).toBe(false);
  });
  it('aponta todos os campos com problema de uma vez', () => {
    expect(Object.keys(clinicProfileErrors({ name: ' ', cnpj: '123', address: '', phone: '(85) 9' }))).toEqual(['name', 'cnpj', 'address', 'phone']);
    expect(clinicProfileErrors({ name: 'Essenza', cnpj: '11222333000181', address: 'Rua A, 1', phone: '(85) 3232-1010' })).toEqual({});
    expect(missingClinicData({ cnpj: null, address: 'Rua A', phone: ' ' })).toEqual(['CNPJ', 'telefone']);
  });
});
