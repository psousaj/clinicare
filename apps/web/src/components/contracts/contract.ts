import { useQuery } from '@tanstack/react-query';
import { readDocxTemplateXml } from '@/components/contract-editor/docx-text';
import { CONTRACT_VARIABLES, extractTemplateVariables, unknownVariables } from '@/components/contract-editor/variables';
import type { Tone } from '@/lib/format';
import { combosQuery, DOCX_TYPE, proceduresQuery } from '@/lib/queries';
import type { Contract } from '@/lib/schemas';

export const DOCX_ACCEPT = `.docx,${DOCX_TYPE}`;

/** Onde o contrato é usado, em poucas palavras: `Padrão`, `Procedimento: Peeling`, `Combo: Verão`. */
export function useContractScope() {
  const procedures = useQuery(proceduresQuery).data, combos = useQuery(combosQuery).data;
  return ({ kind, procedureId, comboId }: Contract) => {
    if (kind === 'standard') return 'Padrão';
    const name = kind === 'procedure' ? procedures?.find(({ id }) => id === procedureId)?.name : combos?.find(({ id }) => id === comboId)?.name;
    return `${kind === 'procedure' ? 'Procedimento' : 'Combo'}${name ? `: ${name}` : ''}`;
  };
}

/** Situação do contrato para quem usa. `pending`: o que está salvo é diferente do que está publicado. */
export function publication(contract: Contract): { label: string; pending: boolean; tone: Tone } {
  const current = contract.versions.at(-1);
  if (!current) return { label: 'Nunca publicado', pending: false, tone: 'neutral' };
  const pending = !!contract.draftDocxHash && contract.draftDocxHash !== current.sourceDocxHash;
  return { label: `Publicado v${current.version}`, pending, tone: pending ? 'warning' : 'success' };
}

/**
 * Por que o arquivo escolhido não serve, ou `null`. Com `checkVariables`, aponta já na escolha as variáveis que a API recusaria.
 * Um arquivo que o navegador não consegue ler segue adiante: a API decide.
 */
export async function docxProblem(file: File, checkVariables: boolean): Promise<string | null> {
  if (!/\.docx$/i.test(file.name)) return 'Este arquivo não serve. Escolha um arquivo do Word no formato .docx.';
  if (file.size === 0) return 'Este arquivo está vazio. Escolha outro.';
  if (!checkVariables) return null;
  const xml = await readDocxTemplateXml(await file.arrayBuffer());
  const unknown = xml === null ? [] : unknownVariables(extractTemplateVariables(xml));
  if (!unknown.length) return null;
  const codes = (keys: string[]) => keys.map((key) => `{${key}}`).join(', ');
  return `Este arquivo usa ${unknown.length === 1 ? 'uma variável que não existe' : 'variáveis que não existem'}: ${codes(unknown)}. Corrija no Word e escolha de novo. As variáveis aceitas são ${codes(CONTRACT_VARIABLES.map(({ key }) => key))}.`;
}
