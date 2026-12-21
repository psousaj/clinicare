import { describe, expect, it } from 'vitest';
import { CONTRACT_VARIABLES, checkTemplateVariables, enableVariable, extractTemplateVariables, templateXmlText, variableSnippet, type ContextConfiguration } from './variables';

const off = { enabled: false, required: false };
const contexts = (overrides: ContextConfiguration = {}): ContextConfiguration => ({
  patient: off, professional: off, clinic: off, application: off, plan: off, ...overrides,
});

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
      'plan.procedures': '{#plan.procedures}☒ {.}{/plan.procedures}',
    });
  });

  it('enables the variable context as optional and allows the variable', () => {
    expect(enableVariable({ contexts: contexts(), allowed: [] }, 'clinic.name')).toEqual({
      contexts: contexts({ clinic: { enabled: true, required: false } }),
      allowed: ['clinic.name'],
    });
  });

  it('does not duplicate an allowed variable', () => {
    const state = { contexts: contexts({ patient: { enabled: true, required: false } }), allowed: ['patient.name'] };
    expect(enableVariable(state, 'patient.name').allowed).toEqual(['patient.name']);
    expect(enableVariable(enableVariable(state, 'patient.cpf'), 'patient.cpf').allowed).toEqual(['patient.name', 'patient.cpf']);
  });

  it('keeps a required context required', () => {
    const state = { contexts: contexts({ plan: { enabled: true, required: true } }), allowed: [] };
    expect(enableVariable(state, 'plan.procedures').contexts.plan).toEqual({ enabled: true, required: true });
  });

  it('ignores unknown keys', () => {
    const state = { contexts: contexts(), allowed: [] };
    expect(enableVariable(state, 'patient.address')).toBe(state);
  });
});

describe('typed template variables', () => {
  it('normalizes tags like the API: loop markers, inner spaces, split runs and duplicates', () => {
    const xml = [
      '<w:p><w:r><w:t>Paciente: {patient.name}, CPF { patient.cpf }</w:t></w:r></w:p>',
      '<w:p><w:r><w:t>{#plan.procedures}☒ {.}{/plan.procedures}</w:t></w:r><w:r><w:t>{^plan.procedures}nenhum{/plan.procedures}</w:t></w:r></w:p>',
      '<w:p><w:r><w:t>{clinic.</w:t></w:r><w:r><w:t>name} e {patient.name}</w:t></w:r></w:p>',
    ].join('');
    expect(extractTemplateVariables(xml)).toEqual(['patient.name', 'patient.cpf', 'plan.procedures', 'clinic.name']);
  });

  it('decodes XML entities and ignores what the API does not read as a tag', () => {
    expect(extractTemplateVariables('<w:t>R$ {valor} &amp; {paciente.nome}</w:t><w:t>{ } {1abc} {com espaço} {.}</w:t>')).toEqual(['valor', 'paciente.nome']);
    expect(templateXmlText('<w:t>a &lt;b&gt; &quot;c&quot; &#x27;d&#x27;</w:t>\n<w:t>  e</w:t>')).toBe('a <b> "c" \'d\' e');
    expect(extractTemplateVariables('<w:t>Sem variáveis.</w:t>')).toEqual([]);
  });

  it('separates known variables still to enable from unknown tags', () => {
    expect(checkTemplateVariables(['patient.name', 'patient.cpf', 'paciente.nome', 'plan.procedures'], ['patient.name'])).toEqual({
      toEnable: ['patient.cpf', 'plan.procedures'],
      unknown: ['paciente.nome'],
    });
    expect(checkTemplateVariables(['patient.name'], ['patient.name'])).toEqual({ toEnable: [], unknown: [] });
  });
});
