// Apresentação do contrato aplicado (telas de assinatura e ficha do paciente): um único documento atual, com o
// estado em linguagem simples, e as revisões preservadas (ADR 0004) recolhidas
// no histórico. Cada assinatura gera uma revisão do mesmo contrato; a tela não
// pode parecer que existem vários PDFs soltos.
import { ChevronDown, Download, History } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { dateTime } from '@/lib/format';
import { cn } from '@/lib/utils';

type Participant = { id: string; role?: string; roleLabel: string; status: string; statusLabel: string; signedAt?: string | null };
type Revision = {
  id: string; version: number; originLabel: string; createdAt: string;
  downloadUrl?: string | null; promotedBy?: { methodLabel: string } | null;
};
export type DocumentHistory = {
  participants: Participant[];
  document?: { currentRevisionId?: string | null; revisions: Revision[] } | null;
  externalAttempts?: Array<{ id: string; lifecycleLabel: string; validationLabel?: string | null }>;
  events: Array<{ id: string; label: string; occurredAt: string; method?: string | null; revision?: string | null; actor: { role?: string; name: string } }>;
  notice?: string;
};

/** A revisão que vale hoje; as outras são histórico. */
export const currentRevisionOf = (history?: DocumentHistory) => {
  const revisions = history?.document?.revisions ?? [];
  return revisions.find((revision) => revision.id === history?.document?.currentRevisionId) ?? revisions.at(-1);
};

const list = new Intl.ListFormat('pt-BR', { type: 'conjunction' });

const namesBy = (participants: Participant[], status: string, selfId?: string) => participants
  .filter((participant) => participant.status === status)
  .map((participant) => (participant.id === selfId ? 'você' : participant.roleLabel));
const missingText = (pending: string[]) => `${pending.length > 1 ? 'Faltam' : 'Falta'} assinar: ${list.format(pending)}`;

/** Estado em uma frase curta, para uma linha de lista; nulo quando não há assinatura a contar. */
export function shortSigningState(participants: Participant[]) {
  const pending = namesBy(participants, 'pending');
  if (pending.length > 0) return { done: false, text: missingText(pending) };
  return participants.length > 0 && participants.every((participant) => participant.status === 'signed') ? { done: true, text: 'Assinado por todos' } : null;
}

function signingState(participants: Participant[], selfId?: string) {
  const signed = namesBy(participants, 'signed', selfId);
  const pending = namesBy(participants, 'pending', selfId);
  if (signed.length === 0 && pending.length === 0) return null;
  if (pending.length === 0) return 'Todos já assinaram.';
  const missing = `${missingText(pending)}.`;
  return signed.length === 0
    ? `Ninguém assinou ainda. ${missing}`
    : `${signed.length > 1 ? 'Já assinaram' : 'Já assinou'}: ${list.format(signed)}. ${missing}`;
}

/** `selfId`: participante que está lendo a tela, tratado por "você". */
export function CurrentDocument({ history, loading, downloadUrl, selfId, className }: {
  history?: DocumentHistory;
  loading: boolean;
  downloadUrl?: string | null;
  selfId?: string;
  className?: string;
}) {
  const state = history
    ? signingState(history.participants, selfId)
    : loading ? 'Verificando quem já assinou…' : 'Não foi possível verificar quem já assinou.';
  return (
    <section
      className={cn('flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3', className)}
      aria-label="Documento atual"
    >
      <div className="min-w-40 flex-1">
        <p className="m-0 text-sm font-bold text-foreground">Documento atual</p>
        {state && <p className="m-0 mt-0.5 text-sm leading-snug text-foreground-soft">{state}</p>}
        {!downloadUrl && !loading && <p className="m-0 mt-0.5 text-sm leading-snug text-foreground-soft">O PDF ainda não está disponível.</p>}
      </div>
      {downloadUrl && (
        <Button variant="outline" className="min-h-11 text-foreground" asChild>
          <a href={downloadUrl} download><Download aria-hidden="true" /> Baixar PDF</a>
        </Button>
      )}
    </section>
  );
}

const sectionTitle = 'm-0 mb-1.5 text-sm font-bold text-foreground';
const plainList = 'm-0 grid list-none gap-1.5 p-0';

type HistoryProps = { history?: DocumentHistory; loading: boolean; onRetry?: () => void };

/** Revisões, participantes, tentativas e eventos, sem moldura: quem usa decide onde e como abre. */
export function RevisionHistoryContent({ history, loading, onRetry }: HistoryProps) {
  const revisions = history?.document?.revisions ?? [];
  const currentId = currentRevisionOf(history)?.id;
  // Papel de quem agiu, quando o nome sozinho não diz (ex.: "Marina Alves (Paciente)").
  const roleOf = (actor: { role?: string; name: string }) => {
    const label = history?.participants.find((participant) => participant.role && participant.role === actor.role)?.roleLabel;
    return label && label !== actor.name ? ` (${label})` : '';
  };
  return (
    <div className="grid gap-4 text-sm text-foreground-soft">
      {!history && (loading
        ? <p className="m-0" role="status">Carregando o histórico…</p>
        : (
          <div className="flex flex-wrap items-center gap-3">
            <p className="m-0 text-destructive" role="alert">Não foi possível carregar o histórico.</p>
            {onRetry && <Button type="button" variant="outline" size="sm" onClick={onRetry}>Tentar de novo</Button>}
          </div>
        ))}
      {history && (
        <>
          {revisions.length > 0 && (
            <div>
              <h3 className={sectionTitle}>Revisões</h3>
              <p className="m-0 mb-2">Cada assinatura gera uma nova revisão do mesmo contrato. As anteriores ficam guardadas aqui.</p>
              <ul className="m-0 grid list-none p-0" aria-label="Revisões preservadas">
                {revisions.map((revision) => (
                  <li key={revision.id} className="flex min-h-11 flex-wrap items-center justify-between gap-x-4 border-0 border-b border-solid border-border py-1 last:border-b-0">
                    <span>
                      <strong className="text-foreground">Revisão {revision.version}</strong> · {revision.originLabel}
                      {revision.promotedBy && revision.promotedBy.methodLabel !== revision.originLabel && ` · ${revision.promotedBy.methodLabel}`} · {dateTime(revision.createdAt)}
                    </span>
                    {revision.id === currentId
                      ? <span className="font-semibold text-accent-foreground">Documento atual</span>
                      : revision.downloadUrl && (
                        <a className="inline-flex min-h-11 items-center font-semibold text-primary underline underline-offset-4 md:min-h-9" href={revision.downloadUrl} download>
                          Baixar PDF da revisão {revision.version}
                        </a>
                      )}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {history.participants.length > 0 && (
            <div>
              <h3 className={sectionTitle}>Participantes</h3>
              <ul className={plainList} aria-label="Participantes">
                {history.participants.map((participant) => (
                  <li key={participant.id}>{participant.roleLabel} · {participant.statusLabel}{participant.signedAt ? ` · ${dateTime(participant.signedAt)}` : ''}</li>
                ))}
              </ul>
            </div>
          )}
          {!!history.externalAttempts?.length && (
            <div>
              <h3 className={sectionTitle}>Tentativas pelo GOV.BR</h3>
              <ul className={plainList} aria-label="Tentativas pelo GOV.BR">
                {history.externalAttempts.map((attempt) => (
                  <li key={attempt.id}>{attempt.lifecycleLabel}{attempt.validationLabel ? ` · ${attempt.validationLabel}` : ''}</li>
                ))}
              </ul>
            </div>
          )}
          {history.events.length > 0 && (
            <div>
              <h3 className={sectionTitle}>Eventos</h3>
              <ol className={plainList} aria-label="Linha do tempo">
                {history.events.map((event) => (
                  <li key={event.id}>
                    {dateTime(event.occurredAt)} — <strong>{event.actor.name}</strong>{roleOf(event.actor)} · {event.label}
                    {event.method ? ` · ${event.method}` : ''}{event.revision ? ` · ${event.revision}` : ''}
                  </li>
                ))}
              </ol>
            </div>
          )}
          {history.notice && <p className="m-0 text-xs text-muted-foreground">{history.notice}</p>}
        </>
      )}
    </div>
  );
}

/** Recolhido por padrão. `onOpen` serve para buscar dados novos ao abrir. */
export function RevisionHistory({ onOpen, ...content }: HistoryProps & { onOpen?: () => void }) {
  return (
    <details className="group min-w-0" onToggle={(event) => { if (event.currentTarget.open) onOpen?.(); }}>
      <summary className="inline-flex min-h-11 w-fit cursor-pointer list-none items-center gap-1.5 rounded-md text-sm font-semibold text-foreground-quiet outline-none transition-colors hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 md:min-h-9 [&::-webkit-details-marker]:hidden">
        <History className="size-4" aria-hidden="true" />
        Ver histórico de revisões
        <ChevronDown className="size-4 transition-transform duration-150 group-open:rotate-180 motion-reduce:transition-none" aria-hidden="true" />
      </summary>
      <div className="mt-2 rounded-2xl border border-border bg-card p-4 sm:p-5">
        <RevisionHistoryContent {...content} />
      </div>
    </details>
  );
}
