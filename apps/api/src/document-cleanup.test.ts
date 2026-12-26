import { describe, expect, it } from 'bun:test';
import { scheduleDocumentCleanup, startDocumentCleanup } from './document-cleanup';

const settle = () => new Promise((resolve) => setImmediate(resolve));

describe('execução periódica da fila de limpeza', () => {
  it('roda pouco depois de subir e de tempos em tempos, sem sobrepor rodadas, até parar', async () => {
    const clock = fakeClock();
    try {
      let calls = 0;
      let finish = () => {};
      const stop = scheduleDocumentCleanup({ initialDelayMs: 10, intervalMs: 100, run: () => { calls++; return new Promise<void>((resolve) => { finish = resolve; }); } });
      clock.advance(9);
      expect(calls).toBe(0);
      clock.advance(1);
      expect(calls).toBe(1);
      // A rodada não terminou: o relógio passa e nada começa por cima.
      clock.advance(300);
      expect(calls).toBe(1);
      finish();
      await settle();
      clock.advance(100);
      expect(calls).toBe(2);
      finish();
      await settle();
      stop();
      clock.advance(1_000);
      expect(calls).toBe(2);
    } finally {
      clock.restore();
    }
  });

  it('a falha de uma rodada não impede a seguinte', async () => {
    const clock = fakeClock();
    try {
      let calls = 0;
      const stop = scheduleDocumentCleanup({ initialDelayMs: 10, intervalMs: 100, run: async () => { calls++; throw new Error('banco fora'); } });
      clock.advance(10);
      await settle();
      clock.advance(100);
      await settle();
      expect(calls).toBe(2);
      stop();
    } finally {
      clock.restore();
    }
  });

  it('não roda em testes, e o temporizador não segura o processo', () => {
    expect(startDocumentCleanup({ NODE_ENV: 'test' })).toBeUndefined();
    const timers = [spyTimer('setTimeout'), spyTimer('setInterval')];
    try {
      startDocumentCleanup({ NODE_ENV: 'production' })!();
      for (const timer of timers) expect(timer.unrefs()).toBe(1);
    } finally {
      for (const timer of timers) timer.restore();
    }
  });
});

/** Relógio de mentira só com o que a fila usa: o Bun da imagem de produção não tem `jest.advanceTimersByTime`. */
function fakeClock() {
  const original = { setTimeout: globalThis.setTimeout, setInterval: globalThis.setInterval, clearTimeout: globalThis.clearTimeout, clearInterval: globalThis.clearInterval };
  const timers = new Map<number, { at: number; every: number | null; run: () => void }>();
  let now = 0, last = 0;
  const add = (repeat: boolean) => (run: () => void, ms = 0) => {
    const id = ++last;
    timers.set(id, { at: now + ms, every: repeat ? ms : null, run });
    return { id, unref() { return this; } };
  };
  const clear = (timer?: { id: number }) => { if (timer) timers.delete(timer.id); };
  Object.assign(globalThis, { setTimeout: add(false), setInterval: add(true), clearTimeout: clear, clearInterval: clear });
  return {
    advance(ms: number) {
      const end = now + ms;
      for (;;) {
        const next = [...timers].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!next) break;
        const [id, timer] = next;
        now = timer.at;
        if (timer.every === null) timers.delete(id); else timer.at += timer.every;
        timer.run();
      }
      now = end;
    },
    restore: () => { Object.assign(globalThis, original); },
  };
}

/** Conta quantos temporizadores criados pela função chamaram `unref`. */
function spyTimer(name: 'setTimeout' | 'setInterval') {
  const original = globalThis[name];
  let unrefs = 0;
  globalThis[name] = ((handler: () => void, delay: number) => {
    const timer = original(handler, delay);
    const unref = timer.unref.bind(timer);
    timer.unref = () => { unrefs++; return unref(); };
    return timer;
  }) as never;
  return { unrefs: () => unrefs, restore: () => { globalThis[name] = original as never; } };
}
