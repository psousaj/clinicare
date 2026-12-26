import { describe, expect, it } from 'vitest';
import { CONTRACT_VARIABLE_KEYS, inspectContractTemplate } from '@clinicare/config/contract-template';
import { CONTRACT_TEMPLATE_CASES } from '@clinicare/config/contract-template-cases';
import { readDocxTemplateParts } from './docx-text';
import { testDocx } from './test-docx';
import { checkTemplateVariables, CONTRACT_VARIABLES, VARIABLE_GROUPS, variableSnippet } from './variables';

describe('contract editor variables', () => {
  it('lists the eight API placeholders with Portuguese labels', () => {
    expect(CONTRACT_VARIABLES.map((variable) => variable.key)).toEqual([
      'patient.name', 'patient.cpf', 'patient.birthDate', 'professional.name', 'professional.registration',
      'clinic.name', 'application.date', 'plan.procedures',
    ]);
    expect(CONTRACT_VARIABLES.find((variable) => variable.key === 'patient.name')?.label).toBe('Nome do paciente');
    for (const variable of CONTRACT_VARIABLES) expect(variable.key.startsWith(`${variable.context}.`)).toBe(true);
  });

  it('builds the snippet inserted for each variable', () => {
    expect(Object.fromEntries(CONTRACT_VARIABLES.map((variable) => [variable.key, variableSnippet(variable.key)]))).toEqual({
      'patient.name': '{patient.name}',
      'patient.cpf': '{patient.cpf}',
      'patient.birthDate': '{patient.birthDate}',
      'professional.name': '{professional.name}',
      'professional.registration': '{professional.registration}',
      'clinic.name': '{clinic.name}',
      'application.date': '{application.date}',
      'plan.procedures': '{#plan.procedures}{.} {/plan.procedures}',
    });
  });

  it('groups every variable once, in Portuguese', () => {
    expect(VARIABLE_GROUPS.map(({ label }) => label)).toEqual(['Paciente', 'Profissional', 'Clínica', 'Aplicação', 'Plano']);
    expect(VARIABLE_GROUPS.flatMap(({ variables }) => variables)).toEqual(CONTRACT_VARIABLES);
  });
});

// Mesma tabela que a API testa: o que ela recusa, o editor também bloqueia.
describe('typed template variables', () => {
  it('knows the same variables as the API', () => {
    expect(CONTRACT_VARIABLES.map(({ key }) => key)).toEqual([...CONTRACT_VARIABLE_KEYS]);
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
