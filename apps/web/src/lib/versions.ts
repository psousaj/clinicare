import type { AnamnesisHistoryEntry, AnamnesisVersion } from '@/lib/schemas';

export type VersionOrigin = { origin?: 'created' | 'edited' | 'restored' | null; restoredFromVersion?: number | null };

export function originLabel(version: VersionOrigin) {
  if (version.origin === 'restored') return `Rollback da v${version.restoredFromVersion}`;
  return version.origin === 'edited' ? 'Editada' : 'Criada';
}

/** Quantas alterações a API devolve, no máximo. */
export const HISTORY_LIMIT = 100;
const changed = { title: 'o nome', description: 'a descrição', validity: 'a validade', questions: 'as perguntas' } as const;
const changeOrder = ['title', 'description', 'validity', 'questions'] as const;
const together = new Intl.ListFormat('pt-BR', { type: 'conjunction' });

/** O que a pessoa fez, para ler depois do nome dela: "mudou as perguntas (versão 3)". */
export function changeText({ action, changes, version }: Pick<AnamnesisHistoryEntry, 'action' | 'changes' | 'version'>, versions: readonly (VersionOrigin & { version: number })[] = []): string {
  if (action === 'created') return 'criou o formulário';
  if (action === 'deactivated') return 'excluiu o formulário';
  if (action === 'reactivated') return 'reativou o formulário';
  if (action === 'restored') {
    const source = versions.find((candidate) => candidate.version === version)?.restoredFromVersion;
    return `${source ? `voltou para a versão ${source}` : 'voltou para uma versão anterior'}${version ? `, copiada como versão ${version}` : ''}`;
  }
  const parts = changeOrder.filter((change) => changes.includes(change) || (action === 'version' && change === 'questions')).map((change) => changed[change]);
  return `mudou ${parts.length ? together.format(parts) : 'o formulário'}${version && action === 'version' ? ` (versão ${version})` : ''}`;
}

export const fieldCount = (version: AnamnesisVersion) => Object.keys((version.schema as { properties?: object }).properties ?? {}).length;

// Ignora `required: []`, que o editor acrescenta ao mexer em campos, e a
// ordem das chaves de `properties` (o `jsonb` reordena ao persistir; a ordem
// visual vive em `x-propertyOrder` e continua sendo comparada).
export function sameSchema(a: Record<string, unknown>, b: Record<string, unknown>) {
  const normalize = (schema: Record<string, unknown>) => {
    const properties = schema.properties as Record<string, unknown> | undefined;
    const sorted = properties ? Object.fromEntries(Object.keys(properties).sort().map((key) => [key, properties[key]])) : undefined;
    return JSON.stringify({ ...schema, properties: sorted, required: (schema.required as string[] | undefined)?.length ? schema.required : undefined });
  };
  return normalize(a) === normalize(b);
}
