import { useQuery } from '@tanstack/react-query';
import { QueryError } from '@/components/QueryState';
import { dateAndTime } from '@/lib/format';
import { anamnesisHistoryQuery } from '@/lib/queries';
import type { Anamnesis } from '@/lib/schemas';
import { changeText, HISTORY_LIMIT } from '@/lib/versions';

/** Quem mudou o formulário, quando e o quê. Só para quem tem `anamnesis.write`. */
export function ChangeHistory({ anamnesis }: { anamnesis: Anamnesis }) {
  const history = useQuery(anamnesisHistoryQuery(anamnesis.id)), entries = history.data?.entries ?? [];
  // Sem a criação na lista, houve mudanças que ninguém anotou.
  const incomplete = entries.length < HISTORY_LIMIT && !entries.some(({ action }) => action === 'created');
  return (
    <div className="grid gap-3">
      <QueryError query={history} />
      {history.isPending && <p role="status" className="m-0 text-sm text-foreground-quiet">Carregando o histórico…</p>}
      {history.isSuccess && entries.length === 0 && (
        <div className="grid gap-1 rounded-lg bg-muted p-4">
          <strong className="text-sm">Nenhuma alteração registrada ainda</strong>
          <p className="m-0 text-sm leading-normal text-foreground-quiet">A partir de agora, cada mudança neste formulário aparece aqui, com quem fez e quando. O que mudou antes desta versão do Clínicare não está na lista.</p>
        </div>
      )}
      {entries.length > 0 && (
        <>
          <ol aria-label="Alterações, da mais recente para a mais antiga" className="m-0 grid list-none p-0">
            {entries.map((entry) => (
              <li key={entry.id} className="grid gap-0.5 border-0 border-t border-solid border-border py-3 first:border-t-0 first:pt-0">
                <span className="text-sm leading-snug [overflow-wrap:anywhere]"><strong className="font-semibold">{entry.actor ?? 'Alguém da equipe'}</strong> {changeText(entry, anamnesis.versions)}</span>
                <time dateTime={entry.at} className="text-xs tabular-nums text-foreground-quiet">{dateAndTime(entry.at)}</time>
              </li>
            ))}
          </ol>
          {entries.length >= HISTORY_LIMIT && <p className="m-0 text-xs leading-normal text-foreground-quiet">Estas são as {HISTORY_LIMIT} alterações mais recentes.</p>}
          {incomplete && <p className="m-0 text-xs leading-normal text-foreground-quiet">O que mudou antes desta versão do Clínicare não está na lista.</p>}
        </>
      )}
    </div>
  );
}
