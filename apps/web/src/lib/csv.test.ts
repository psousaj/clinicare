import { describe, expect, it } from 'vitest';
import { toCsv } from './csv';

describe('toCsv', () => {
  it('começa com BOM, separa por ponto e vírgula e termina cada linha com CRLF', () => {
    expect(toCsv([['Serviço', 'Valor'], ['Peeling', { cents: 123456 }]])).toBe('\uFEFFServiço;Valor\r\nPeeling;1234,56\r\n');
  });

  it('dinheiro sai exato, com vírgula e sem milhar; negativo continua número; vazio é vazio', () => {
    expect(toCsv([[{ cents: 5 }, { cents: 0 }, { cents: -1050 }, 3, null]])).toBe('\uFEFF0,05;0,00;-10,50;3;\r\n');
  });

  it.each(['=1+1', '+55 88', '-Peeling', '@soma', '\tcmd', ' =1+1'])('%j vira texto, não fórmula', (text) => {
    expect(toCsv([[text]])).toBe(`\uFEFF'${text}\r\n`);
  });

  it('texto com separador, aspas ou quebra de linha vai entre aspas, também quando protegido', () => {
    expect(toCsv([['Limpeza; "profunda"', 'a\nb', '=A1;B1', 'Peeling 10%-20%']])).toBe('\uFEFF"Limpeza; ""profunda""";"a\nb";"\'=A1;B1";Peeling 10%-20%\r\n');
  });
});
