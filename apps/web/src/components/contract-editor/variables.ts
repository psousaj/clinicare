import { inspectContractTemplate, shownTemplateProblems } from '@clinicare/config/contract-template';
import { CONTRACT_VARIABLE_GROUPS, type ContractVariable, type ContractVariableGroup } from '@clinicare/config/contract-variables';

// A lista de variáveis e a conferência do documento vêm de `@clinicare/config`, que a API também usa.
export { CONTRACT_VARIABLE_GROUPS, type ContractVariable, type ContractVariableGroup };

const plain = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** Grupos só com o que combina com a busca, sem ligar para acentos nem maiúsculas. Cada palavra pode estar no nome, no grupo ou no exemplo. */
export function searchVariables(query: string): ContractVariableGroup[] {
  const words = plain(query).split(/\s+/).filter(Boolean);
  return CONTRACT_VARIABLE_GROUPS.flatMap((group) => {
    const variables = group.variables.filter(({ label, example }) => {
      const text = plain(`${label} ${group.label} ${example}`);
      return words.every((word) => text.includes(word));
    });
    return variables.length ? [{ ...group, variables }] : [];
  });
}

// A chave antiga marca a mesma variável da lista.
const KEY_BY_NAME = new Map(CONTRACT_VARIABLE_GROUPS.flatMap(({ variables }) => variables.flatMap(({ key, legacyKeys = [] }) => [key, ...legacyKeys].map((name) => [name, key] as const))));

/** Chaves da lista que o texto do documento já usa. */
export function usedVariables(text: string): ReadonlySet<string> {
  const used = new Set<string>();
  for (const [, name] of text.matchAll(/\{[#^]?([\w.]+)\}/g)) {
    const key = KEY_BY_NAME.get(name!);
    if (key) used.add(key);
  }
  return used;
}

/** Campos entre chaves que a API recusaria, como escritos, a partir das partes do DOCX; `null` quando está tudo certo. */
export function checkTemplateVariables(parts: readonly string[]): { shown: string[]; hidden: number } | null {
  const { problems } = inspectContractTemplate(parts);
  return problems.length ? shownTemplateProblems(problems) : null;
}
