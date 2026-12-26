import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, NO_CONNECTION } from './api';
import { createDraftAutosave, IDLE_MS, INTERVAL_MS, type DraftStatus } from './draftAutosave';

type Sent = { draft: unknown; keepalive: boolean; signal: AbortSignal; ok: () => Promise<void>; fail: (error: Error) => Promise<void> };
const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const limited = () => new ApiError('Muitas tentativas.', 429, 'RATE_LIMITED');

function setup(initial: Record<string, unknown> = {}) {
  const sent: Sent[] = [], statuses: DraftStatus[] = [];
  const saver = createDraftAutosave({
    initial,
    send: (draft, { keepalive, signal }) => new Promise<void>((resolve, reject) => {
      sent.push({ draft, keepalive, signal, ok: async () => { resolve(); await tick(0); }, fail: async (error) => { reject(error); await tick(0); } });
      signal.addEventListener('abort', () => reject(new Error(NO_CONNECTION)));
    }),
    onStatus: (status) => statuses.push(status),
  });
  saver.setEnabled(true);
  return { saver, sent, last: () => statuses.at(-1), kinds: () => statuses.map(({ kind }) => kind) };
}

beforeEach(() => { vi.useFakeTimers({ now: new Date(2026, 11, 25, 14, 32) }); vi.spyOn(Math, 'random').mockReturnValue(0); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('rascunho que se salva sozinho', () => {
  it('espera a pausa na digitação e manda só o conteúdo final', async () => {
    const { saver, sent, last } = setup();
    for (const text of ['P', 'Pó', 'Pólen']) { saver.update({ a: text }); await tick(IDLE_MS - 1); }
    expect(sent).toHaveLength(0);
    await tick(1);
    expect(sent.map(({ draft }) => draft)).toEqual([{ a: 'Pólen' }]);
    expect(last()).toEqual({ kind: 'saving' });
    await sent[0]!.ok();
    expect(last()).toEqual({ kind: 'saved', at: new Date(Date.now()) });
  });

  it('não envia nada sem mudança, nem quando a pessoa desfaz o que digitou', async () => {
    const { saver, sent } = setup({ a: 'Látex' });
    saver.update({ a: 'Látex' });
    await tick(600_000);
    saver.update({ a: 'Látex!' });
    saver.update({ a: 'Látex' });
    saver.flush();
    await tick(600_000);
    expect(sent).toHaveLength(0);
  });

  it('respeita o intervalo mínimo: digitando sem parar, no máximo três envios por minuto', async () => {
    const { saver, sent } = setup();
    for (let index = 0; index < 60; index++) {
      saver.update({ a: index });
      await tick(IDLE_MS);
      await sent.at(-1)?.ok();
      await tick(1_000);
    }
    expect(INTERVAL_MS).toBeGreaterThanOrEqual(20_000);
    expect(sent.length).toBeLessThanOrEqual(3 * 5 + 1);
    expect(sent.length).toBeGreaterThan(10);
  });

  it('um envio por vez; o que mudou no meio vai no seguinte, na versão mais nova', async () => {
    const { saver, sent } = setup();
    saver.update({ a: 1 });
    await tick(IDLE_MS);
    saver.update({ a: 2 });
    saver.update({ a: 3 });
    await tick(INTERVAL_MS);
    expect(sent).toHaveLength(1);
    await sent[0]!.ok();
    await tick(0);
    expect(sent.map(({ draft }) => draft)).toEqual([{ a: 1 }, { a: 3 }]);
  });

  it('sem consentimento não agenda nem descarrega, e desmarcar interrompe o que estava a caminho', async () => {
    const { saver, sent } = setup();
    saver.update({ a: 1 });
    await tick(IDLE_MS);
    saver.setEnabled(false);
    expect(sent[0]!.signal.aborted).toBe(true);
    saver.update({ a: 2 });
    saver.flush();
    await tick(600_000);
    expect(sent).toHaveLength(1);
    saver.setEnabled(true);
    await tick(INTERVAL_MS);
    expect(sent.at(-1)!.draft).toEqual({ a: 2 });
  });
});

describe('ao sair da página', () => {
  it('descarrega na hora com keepalive, uma vez só mesmo com os dois eventos', async () => {
    const { saver, sent } = setup();
    saver.update({ a: 1 });
    saver.flush();
    saver.flush();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ draft: { a: 1 }, keepalive: true });
  });

  it('troca o envio antigo a caminho pelo conteúdo mais recente', async () => {
    const { saver, sent, last } = setup();
    saver.update({ a: 1 });
    await tick(IDLE_MS);
    saver.update({ a: 2 });
    saver.flush();
    expect(sent[0]!.signal.aborted).toBe(true);
    await tick(0);
    expect(last()).toEqual({ kind: 'saving' });
    await sent[1]!.ok();
    expect(sent[1]!.draft).toEqual({ a: 2 });
    expect(last()?.kind).toBe('saved');
  });

  it('acima do limite do navegador, contado em bytes, vai sem keepalive', () => {
    const { saver, sent } = setup();
    // 35 mil caracteres, 70 mil bytes.
    saver.update({ a: 'ã'.repeat(35_000) });
    saver.flush();
    expect(sent[0]!.keepalive).toBe(false);
  });
});

describe('falhas', () => {
  it('sem rede: avisa, tenta de novo com espera crescente e manda o mais recente', async () => {
    const { saver, sent, last } = setup();
    saver.update({ a: 1 });
    await tick(IDLE_MS);
    await sent[0]!.fail(new Error(NO_CONNECTION));
    expect(last()).toEqual({ kind: 'retrying', reason: 'offline' });
    saver.update({ a: 2 });
    await tick(INTERVAL_MS - 1);
    expect(sent).toHaveLength(1);
    await tick(1);
    expect(sent[1]!.draft).toEqual({ a: 2 });
    await sent[1]!.fail(new Error(NO_CONNECTION));
    await tick(INTERVAL_MS * 2 - 1);
    expect(sent).toHaveLength(2);
    await tick(1);
    await sent[2]!.ok();
    expect(last()?.kind).toBe('saved');
  });

  it('a rede voltou: não espera o resto', async () => {
    const { saver, sent } = setup();
    saver.update({ a: 1 });
    await tick(IDLE_MS);
    await sent[0]!.fail(new Error(NO_CONNECTION));
    await tick(INTERVAL_MS);
    await sent[1]!.fail(new Error(NO_CONNECTION));
    await tick(INTERVAL_MS);
    saver.online();
    await tick(0);
    expect(sent).toHaveLength(3);
  });

  it('429 espera a janela de um minuto da API, e depois o dobro', async () => {
    const { saver, sent, last } = setup();
    saver.update({ a: 1 });
    await tick(IDLE_MS);
    await sent[0]!.fail(limited());
    expect(last()).toEqual({ kind: 'retrying', reason: 'busy' });
    await tick(59_999);
    expect(sent).toHaveLength(1);
    await tick(1);
    await sent[1]!.fail(limited());
    await tick(119_999);
    expect(sent).toHaveLength(2);
    await tick(1);
    expect(sent).toHaveLength(3);
  });

  it('envio que não responde é abandonado e tentado de novo', async () => {
    const { saver, sent, last } = setup();
    saver.update({ a: 1 });
    await tick(IDLE_MS + 30_000);
    expect(sent[0]!.signal.aborted).toBe(true);
    expect(last()).toEqual({ kind: 'retrying', reason: 'offline' });
  });

  it.each([[404, undefined], [400, 'CONSENT_VERSION_UNKNOWN'], [403, 'SAAS_CAPABILITY_REQUIRED']])('%s %s para de vez, inclusive ao sair', async (status, code) => {
    const { saver, sent, last } = setup();
    const refusal = new ApiError('Não.', status, code);
    saver.update({ a: 1 });
    await tick(IDLE_MS);
    await sent[0]!.fail(refusal);
    expect(last()).toEqual({ kind: 'stopped', error: refusal });
    saver.update({ a: 2 });
    saver.online();
    saver.flush();
    await tick(600_000);
    expect(sent).toHaveLength(1);
  });
});

describe('com o botão e com o envio da anamnese', () => {
  it('salvar pelo botão ignora a espera, mas aguarda o envio em curso', async () => {
    const { saver, sent } = setup();
    saver.update({ a: 1 });
    await tick(IDLE_MS);
    saver.update({ a: 2 });
    const saved = saver.saveNow();
    await tick(0);
    expect(sent).toHaveLength(1);
    await sent[0]!.ok();
    expect(sent).toHaveLength(2);
    await sent[1]!.ok();
    await saved;
    await tick(600_000);
    expect(sent).toHaveLength(2);
  });

  it('durante o envio da anamnese nada sai, e a resposta atrasada de um rascunho não vira aviso', async () => {
    const { saver, sent, kinds } = setup();
    saver.update({ a: 1 });
    await tick(IDLE_MS);
    saver.pause();
    await sent[0]!.fail(new ApiError('Link inválido ou expirado.', 404));
    saver.update({ a: 2 });
    await tick(600_000);
    expect(sent).toHaveLength(1);
    expect(kinds()).not.toContain('stopped');
    // A anamnese não foi: o rascunho volta a valer.
    saver.resume();
    await tick(IDLE_MS);
    expect(sent[1]!.draft).toEqual({ a: 2 });
  });
});
