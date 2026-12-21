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

export type TemplateVariableCheck = {
  /** Variáveis conhecidas que o documento usa e ainda não estão permitidas. */
  toEnable: string[];
  /** Tags que não são variáveis do sistema: a API recusa o DOCX com elas. */
  unknown: string[];
};

export function checkTemplateVariables(keys: string[], allowed: string[]): TemplateVariableCheck {
  const known = new Set(CONTRACT_VARIABLES.map((variable) => variable.key));
  return {
    toEnable: keys.filter((key) => known.has(key) && !allowed.includes(key)),
    unknown: keys.filter((key) => !known.has(key)),
  };
}
