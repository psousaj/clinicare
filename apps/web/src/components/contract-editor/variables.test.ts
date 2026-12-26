import { describe, expect, it } from 'vitest';
import { CONTRACT_VARIABLES, extractTemplateVariables, templateXmlText, unknownVariables, VARIABLE_GROUPS, variableSnippet } from './variables';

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

  it('groups every variable once, in Portuguese', () => {
    expect(VARIABLE_GROUPS.map(({ label }) => label)).toEqual(['Paciente', 'Profissional', 'Clínica', 'Aplicação', 'Plano']);
    expect(VARIABLE_GROUPS.flatMap(({ variables }) => variables)).toEqual(CONTRACT_VARIABLES);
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

  it('finds the variables that do not exist', () => {
    expect(unknownVariables(['patient.name', 'paciente.nome', 'plan.procedures', 'clinica'])).toEqual(['paciente.nome', 'clinica']);
    expect(unknownVariables(['patient.name'])).toEqual([]);
  });
});
