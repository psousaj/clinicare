import { describe, expect, it } from 'vitest';
import { isExclusiveOption, toggleOption } from './exclusiveOptions';

describe('isExclusiveOption', () => {
  it.each(['Nenhum destes', 'Nenhuma', 'NENHUMA DAS ANTERIORES', 'nenhum', '  Nenhum destes', 'Nenhum(a)', 'Nênhum destes', 'Nenhum, que eu saiba'])('“%s” nega as outras', (option) => {
    expect(isExclusiveOption(option)).toBe(true);
  });
  it.each(['Nenhumas', 'Nenhures', 'Nenhumão', 'Quase nenhum', 'Diabetes, nenhum remédio', 'Não tenho', 'Outro', ''])('“%s” não', (option) => {
    expect(isExclusiveOption(option)).toBe(false);
  });
});

describe('toggleOption', () => {
  const options = ['Diabetes', 'Asma', 'Nenhum destes'];
  it.each([
    ['marcar a exclusiva tira as outras', ['Asma', 'Diabetes'], 'Nenhum destes', true, ['Nenhum destes'], ['Diabetes', 'Asma']],
    ['marcar outra tira a exclusiva', ['Nenhum destes'], 'Asma', true, ['Asma'], ['Nenhum destes']],
    ['entre as comuns, soma na ordem das opções', ['Asma'], 'Diabetes', true, ['Diabetes', 'Asma'], []],
    ['desmarcar a exclusiva não marca nada', ['Nenhum destes'], 'Nenhum destes', false, [], []],
    ['resposta antiga com as duas: desmarcar a exclusiva deixa as outras', ['Diabetes', 'Asma', 'Nenhum destes'], 'Nenhum destes', false, ['Diabetes', 'Asma'], []],
    ['resposta antiga com as duas: mexer em outra fica com o que foi declarado', ['Diabetes', 'Asma', 'Nenhum destes'], 'Diabetes', false, ['Asma'], ['Nenhum destes']],
    ['resposta antiga com as duas: tirar a última comum deixa a exclusiva', ['Diabetes', 'Nenhum destes'], 'Diabetes', false, ['Nenhum destes'], []],
  ])('%s', (_, selected, option, checked, expected, cleared) => {
    expect(toggleOption(options, selected, option, checked)).toEqual({ selected: expected, cleared });
  });
  it('duas opções exclusivas também não ficam juntas', () => {
    expect(toggleOption(['Nenhuma', 'Nenhum destes'], ['Nenhuma'], 'Nenhum destes', true)).toEqual({ selected: ['Nenhum destes'], cleared: ['Nenhuma'] });
  });
});
