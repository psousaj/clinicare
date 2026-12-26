import { describe, expect, it } from 'bun:test';
import { inspectContractTemplate, shownTemplateProblems, templateProblemMessage } from './contract-template';
import { CONTRACT_TEMPLATE_CASES } from './contract-template-cases';

describe('campos do contrato', () => {
  for (const { name, xml, variables, invalid } of CONTRACT_TEMPLATE_CASES) {
    it(name, () => {
      const result = inspectContractTemplate([xml]);
      expect(result.problems.map(({ text }) => text)).toEqual(invalid);
      // Com problema o documento é recusado; as variáveis só importam no documento válido.
      if (!invalid.length) expect(result.variables).toEqual(variables);
    });
  }

  it('cada parte abre e fecha as suas chaves e blocos', () => {
    const part = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
    expect(inspectContractTemplate([part('{#plan.procedures}'), part('{/plan.procedures}')]).problems.map(({ text }) => text)).toEqual(['{#plan.procedures}', '{/plan.procedures}']);
    expect(inspectContractTemplate([part('{'), part('}')]).problems.map(({ text }) => text)).toEqual(['{', '}']);
  });

  it('limita o tamanho e a quantidade mostrados', () => {
    const { problems } = inspectContractTemplate([`<w:t>{${'x'.repeat(100)}}{a}{b}{c}{d}{e}{f}</w:t>`]);
    const { shown, hidden } = shownTemplateProblems(problems);
    expect(shown).toHaveLength(5);
    expect(shown[0]).toBe(`{${'x'.repeat(38)}…`);
    expect(hidden).toBe(2);
    expect(templateProblemMessage(problems)).toContain('{d} e mais 2. Apague');
  });
});
