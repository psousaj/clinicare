import { describe, expect, it } from 'vitest';
import { CONTRACT_VARIABLE_KEYS, inspectContractTemplate } from '@clinicare/config/contract-template';
import { CONTRACT_TEMPLATE_CASES } from '@clinicare/config/contract-template-cases';
import { readDocxTemplateParts } from './docx-text';
import { paragraph, testDocx } from './test-docx';
import { checkTemplateVariables, CONTRACT_VARIABLE_GROUPS, searchVariables, usedVariables } from './variables';

const all = CONTRACT_VARIABLE_GROUPS.flatMap(({ variables }) => variables);
const keys = (query: string) => searchVariables(query).flatMap(({ variables }) => variables.map(({ key }) => key));

describe('busca de variáveis', () => {
  it('não liga para acentos, maiúsculas nem espaços sobrando', () => {
    expect(keys('  ENDERECO ')).toEqual(['paciente.endereco', 'clinica.endereco']);
    expect(keys('endereço')).toEqual(keys('ENDERECO'));
  });

  it('procura no nome, no grupo e no exemplo, com cada palavra em qualquer um deles', () => {
    expect(keys('rejuvenescer')).toEqual(['contratacao.nome']);
    expect(keys('profissional')).toEqual(expect.arrayContaining(['profissional.conselho', 'profissional.uf']));
    expect(keys('hoje extenso')).toEqual(['datas.hoje_por_extenso']);
  });

  it('deixa de fora os grupos sem resultado e devolve tudo sem busca', () => {
    expect(searchVariables('cnpj').map(({ id }) => id)).toEqual(['clinica']);
    expect(searchVariables('xyz')).toEqual([]);
    expect(searchVariables(' ')).toEqual(CONTRACT_VARIABLE_GROUPS);
  });
});

describe('variáveis já usadas', () => {
  it('reconhece chaves novas, antigas e blocos', () => {
    expect([...usedVariables('{patient.name}, {clinica.cnpj} e {#contratacao.procedimentos}{.} {/contratacao.procedimentos}')]).toEqual(['paciente.nome', 'clinica.cnpj', 'contratacao.procedimentos']);
  });

  it('não marca texto solto nem campo que não existe', () => {
    expect([...usedVariables('paciente.nome { paciente.cpf } {paciente.outro}')]).toEqual([]);
  });

  it.each(all)('o texto inserido por $key é aceito e marca a própria variável', async ({ key, snippet }) => {
    expect([...usedVariables(snippet)]).toEqual([key]);
    expect(checkTemplateVariables((await readDocxTemplateParts(await testDocx({ 'word/document.xml': paragraph(snippet) })))!)).toBeNull();
  });
});

// Mesma tabela que a API testa: o que ela recusa, o editor também bloqueia.
describe('typed template variables', () => {
  it('knows the same variables as the API', () => {
    expect(all.flatMap(({ key, legacyKeys = [] }) => [key, ...legacyKeys]).sort()).toEqual([...CONTRACT_VARIABLE_KEYS].sort());
  });

  it.each(CONTRACT_TEMPLATE_CASES)('$name', async ({ xml, variables, invalid }) => {
    const parts = (await readDocxTemplateParts(await testDocx({ 'word/document.xml': xml }, { deflate: true })))!;
    const result = checkTemplateVariables(parts);
    if (invalid.length) {
      expect(result?.shown).toEqual(invalid.slice(0, 5));
      expect(result?.hidden).toBe(Math.max(0, invalid.length - 5));
    } else {
      expect(result).toBeNull();
      expect(inspectContractTemplate(parts).variables).toEqual(variables);
    }
  });
});
