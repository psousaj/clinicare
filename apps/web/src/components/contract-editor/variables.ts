// Variáveis que o editor visual insere no DOCX. Espelha `PLACEHOLDERS` e o contexto de cada uma em
// `apps/api/src/contract-materialization.ts`: a API valida o DOCX salvo contra a mesma lista.
export type ContractVariableContext = 'patient' | 'professional' | 'clinic' | 'application' | 'plan';
export type ContextConfiguration = Record<string, { enabled: boolean; required: boolean }>;
export type VariableConfiguration = { contexts: ContextConfiguration; allowed: string[] };

export const CONTRACT_VARIABLES: { key: string; context: ContractVariableContext; label: string }[] = [
  { key: 'patient.name', context: 'patient', label: 'Nome do paciente' },
  { key: 'patient.cpf', context: 'patient', label: 'CPF do paciente' },
  { key: 'patient.birthDate', context: 'patient', label: 'Data de nascimento do paciente' },
  { key: 'professional.name', context: 'professional', label: 'Nome do profissional' },
  { key: 'professional.registration', context: 'professional', label: 'Registro profissional' },
  { key: 'clinic.name', context: 'clinic', label: 'Nome da clínica' },
  { key: 'application.date', context: 'application', label: 'Data de aplicação' },
  { key: 'plan.procedures', context: 'plan', label: 'Procedimentos do plano' },
];

/** Texto inserido no cursor. `plan.procedures` é uma lista: o laço do Docxtemplater marca cada procedimento com ☒. */
export function variableSnippet(key: string): string {
  return key === 'plan.procedures' ? '{#plan.procedures}☒ {.}{/plan.procedures}' : `{${key}}`;
}

/**
 * Permite a variável e habilita seu contexto. Um contexto novo entra como opcional; um contexto já
 * obrigatório continua obrigatório, porque a obrigatoriedade é sempre escolha do usuário.
 */
export function enableVariable(state: VariableConfiguration, key: string): VariableConfiguration {
  const variable = CONTRACT_VARIABLES.find((item) => item.key === key);
  if (!variable) return state;
  const current = state.contexts[variable.context];
  return {
    contexts: { ...state.contexts, [variable.context]: { enabled: true, required: current?.enabled ? current.required : false } },
    allowed: state.allowed.includes(key) ? state.allowed : [...state.allowed, key],
  };
}
