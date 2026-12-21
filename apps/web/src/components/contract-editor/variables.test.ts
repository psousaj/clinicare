import { describe, expect, it } from 'vitest';
import { CONTRACT_VARIABLES, enableVariable, variableSnippet, type ContextConfiguration } from './variables';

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
