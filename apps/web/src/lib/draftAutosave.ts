import { ApiError } from './api';

/** Pausa na digitação antes de salvar. */
export const IDLE_MS = 4_000;
/** Entre dois envios. São no máximo 3 por minuto por paciente: a API aceita 60 por IP, e a clínica inteira divide o mesmo Wi-Fi. */
export const INTERVAL_MS = 20_000;
/** A janela do limite por IP da API. */
const RATE_WINDOW_MS = 60_000, RETRY_MAX_MS = 300_000, TIMEOUT_MS = 30_000;
/** O navegador recusa `keepalive` acima de 64 KiB somados; a folga é do consentimento, que vai junto. */
const KEEPALIVE_BYTES = 60 * 1024;

type Draft = Record<string, unknown>;
export type DraftStatus =
  | { kind: 'idle' }
  | { kind: 'saving' }
  | { kind: 'saved'; at: Date }
  | { kind: 'retrying'; reason: 'offline' | 'busy' }
  /** A API recusou de um jeito que repetir não resolve: link que não vale mais, texto desconhecido, plano. */
  | { kind: 'stopped'; error: ApiError };
type Options = {
  initial: Draft;
  send: (draft: Draft, options: { keepalive: boolean; signal: AbortSignal }) => Promise<unknown>;
  onStatus: (status: DraftStatus) => void;
};
type Attempt = { json: string; abort: AbortController; done: Promise<void> };

const isFinal = (error: unknown): error is ApiError => error instanceof ApiError && error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429;

/**
 * Salva o rascunho sozinho: um envio por vez, sempre com o conteúdo mais recente, e nada quando nada mudou. Começa
 * desligado. O conteúdo vive só na memória da página.
 */
export function createDraftAutosave({ initial, send, onStatus }: Options) {
  let draft = initial, json = JSON.stringify(initial), saved = json;
  let enabled = false, paused = false, stopped = false, failures = 0;
  let idleAt = 0, intervalAt = 0, retryAt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined, active: Attempt | null = null;
  let status: DraftStatus = { kind: 'idle' }, settled: DraftStatus = status;

  const report = (next: DraftStatus) => { status = next; onStatus(next); };

  function schedule() {
    clearTimeout(timer);
    if (!enabled || paused || stopped || active || json === saved) return;
    timer = setTimeout(() => { start().catch(() => undefined); }, Math.max(0, Math.max(idleAt, intervalAt, retryAt) - Date.now()));
  }

  function abandon() {
    const attempt = active;
    active = null;
    attempt?.abort.abort();
  }

  function start(): Promise<void> {
    clearTimeout(timer);
    const abort = new AbortController(), sending = json;
    const timeout = setTimeout(() => abort.abort(), TIMEOUT_MS);
    intervalAt = Date.now() + INTERVAL_MS;
    report({ kind: 'saving' });
    const attempt: Attempt = { json: sending, abort, done: Promise.resolve() };
    active = attempt;
    attempt.done = send(draft, { keepalive: new TextEncoder().encode(sending).length <= KEEPALIVE_BYTES, signal: abort.signal }).then(() => {
      // Abandonado: outro mais novo tomou o lugar, e só o resultado dele conta.
      if (active !== attempt) return;
      active = null;
      saved = sending;
      failures = retryAt = 0;
      stopped = false;
      report(settled = { kind: 'saved', at: new Date() });
    }, (error: unknown) => {
      // Trocado: vale o resultado de quem o substituiu.
      if (active !== attempt) { if (active) return active.done; throw error; }
      active = null;
      if (paused) {
        // A anamnese está sendo enviada: a recusa pode ser só porque ela já entrou.
        report(settled);
      } else if (isFinal(error)) {
        stopped = true;
        report({ kind: 'stopped', error });
      } else {
        const refused = error instanceof ApiError, first = refused && error.status === 429 ? RATE_WINDOW_MS : INTERVAL_MS;
        // O sorteio separa os aparelhos que dividem o mesmo IP.
        retryAt = Date.now() + Math.min(RETRY_MAX_MS, first * 2 ** failures++) * (1 + Math.random() / 4);
        report({ kind: 'retrying', reason: refused ? 'busy' : 'offline' });
      }
      throw error;
    }).finally(() => {
      clearTimeout(timeout);
      schedule();
    });
    return attempt.done;
  }

  return {
    update(next: Draft) {
      draft = next;
      json = JSON.stringify(next);
      idleAt = Date.now() + IDLE_MS;
      if (json === saved && status.kind === 'retrying') report(settled);
      schedule();
    },
    /** Ligado só com o consentimento marcado. Desligar interrompe o que estiver a caminho. */
    setEnabled(next: boolean) {
      enabled = next;
      if (!next && active) {
        abandon();
        report(settled);
      }
      schedule();
    },
    /** Enquanto a anamnese é enviada. Se ela não for, `resume` devolve o rascunho à fila. */
    pause() { paused = true; clearTimeout(timer); },
    resume() { paused = false; idleAt = Date.now() + IDLE_MS; schedule(); },
    /** O botão: não espera a pausa nem o intervalo, só o envio em curso. */
    async saveNow() {
      while (active) await active.done.catch(() => undefined);
      await start();
    },
    /** A página está saindo de cena: a última chance. O envio antigo não pode esperar a vez, então é trocado. */
    flush() {
      if (!enabled || stopped || json === saved || active?.json === json) return;
      abandon();
      start().catch(() => undefined);
    },
    online() {
      if (status.kind !== 'retrying' || status.reason !== 'offline') return;
      retryAt = 0;
      schedule();
    },
  };
}
