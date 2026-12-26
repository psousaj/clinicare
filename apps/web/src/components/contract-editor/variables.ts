// Variáveis que o contrato pode usar. Espelha `PLACEHOLDERS` de `apps/api/src/contract-materialization.ts`: a API confere o
// DOCX salvo contra a mesma lista e descobre sozinha quais ele usa.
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

/** Texto inserido no cursor. `plan.procedures` é uma lista: o laço do Docxtemplater marca cada procedimento com ☒. */
export function variableSnippet(key: string): string {
  return key === 'plan.procedures' ? '{#plan.procedures}☒ {.}{/plan.procedures}' : `{${key}}`;
}

/** Texto visível de um XML do DOCX, como `xmlText` da API: sem as tags (une o placeholder partido em vários runs). */
export function templateXmlText(xml: string): string {
  return xml.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/\s+/g, ' ');
}

/**
 * Variáveis entre chaves do documento, normalizadas e sem repetição, na ordem em que aparecem. Espelha
 * `extractTags` e a normalização de `validateDocxPlaceholders` da API: `{#plan.procedures}`, `{^…}` e
 * `{/plan.procedures}` viram `plan.procedures`, e `{.}` (item do laço) não é variável.
 */
export function extractTemplateVariables(xml: string): string[] {
  const keys = new Set<string>();
  for (const match of templateXmlText(xml).matchAll(/{\s*([#^/]?)\s*([a-zA-Z][a-zA-Z0-9_.]*)\s*}/g)) keys.add(match[2]!);
  return [...keys];
}

/** Entre as variáveis do documento, as que não existem no sistema: a API recusa o DOCX com elas. */
export const unknownVariables = (keys: string[]) => keys.filter((key) => !CONTRACT_VARIABLES.some((variable) => variable.key === key));
