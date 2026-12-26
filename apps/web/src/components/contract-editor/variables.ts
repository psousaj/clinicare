import { inspectContractTemplate, shownTemplateProblems } from '@clinicare/config/contract-template';

// Variáveis que o contrato pode usar, com os nomes que a tela mostra. A lista de chaves e a conferência do documento vêm de
// `@clinicare/config/contract-template`, que a API também usa.
export type ContractVariableContext = 'patient' | 'professional' | 'clinic' | 'application' | 'plan';
export type ContractVariable = { key: string; context: ContractVariableContext; label: string };

export const CONTRACT_VARIABLES: ContractVariable[] = [
  { key: 'patient.name', context: 'patient', label: 'Nome do paciente' },
  { key: 'patient.cpf', context: 'patient', label: 'CPF do paciente' },
  { key: 'patient.birthDate', context: 'patient', label: 'Data de nascimento do paciente' },
  { key: 'professional.name', context: 'professional', label: 'Nome do profissional' },
  { key: 'professional.registration', context: 'professional', label: 'Registro profissional' },
  { key: 'clinic.name', context: 'clinic', label: 'Nome da clínica' },
  { key: 'application.date', context: 'application', label: 'Data de aplicação' },
  { key: 'plan.procedures', context: 'plan', label: 'Procedimentos do plano' },
];

const CONTEXT_LABELS: Record<ContractVariableContext, string> = { patient: 'Paciente', professional: 'Profissional', clinic: 'Clínica', application: 'Aplicação', plan: 'Plano' };
export const VARIABLE_GROUPS = (Object.keys(CONTEXT_LABELS) as ContractVariableContext[]).map((context) => ({
  context, label: CONTEXT_LABELS[context], variables: CONTRACT_VARIABLES.filter((variable) => variable.context === context),
}));

/** Texto inserido no cursor. `plan.procedures` é uma lista: o laço do Docxtemplater repete cada procedimento, já marcado pela API. */
export function variableSnippet(key: string): string {
  return key === 'plan.procedures' ? '{#plan.procedures}{.} {/plan.procedures}' : `{${key}}`;
}

/** Campos entre chaves que a API recusaria, como escritos, a partir das partes do DOCX; `null` quando está tudo certo. */
export function checkTemplateVariables(parts: readonly string[]): { shown: string[]; hidden: number } | null {
  const { problems } = inspectContractTemplate(parts);
  return problems.length ? shownTemplateProblems(problems) : null;
}
