import { describe, expect, it, jest } from 'bun:test';
import { scheduleDocumentCleanup, startDocumentCleanup } from './document-cleanup';

const settle = () => new Promise((resolve) => setImmediate(resolve));

describe('execução periódica da fila de limpeza', () => {
  it('roda pouco depois de subir e de tempos em tempos, sem sobrepor rodadas, até parar', async () => {
    jest.useFakeTimers();
    try {
      let calls = 0;
      let finish = () => {};
      const stop = scheduleDocumentCleanup({ initialDelayMs: 10, intervalMs: 100, run: () => { calls++; return new Promise<void>((resolve) => { finish = resolve; }); } });
      jest.advanceTimersByTime(9);
      expect(calls).toBe(0);
      jest.advanceTimersByTime(1);
      expect(calls).toBe(1);
      // A rodada não terminou: o relógio passa e nada começa por cima.
      jest.advanceTimersByTime(300);
      expect(calls).toBe(1);
      finish();
      await settle();
      jest.advanceTimersByTime(100);
      expect(calls).toBe(2);
      finish();
      await settle();
      stop();
      jest.advanceTimersByTime(1_000);
      expect(calls).toBe(2);
    } finally {
      jest.useRealTimers();
    }
  });

  it('a falha de uma rodada não impede a seguinte', async () => {
    jest.useFakeTimers();
    try {
      let calls = 0;
      const stop = scheduleDocumentCleanup({ initialDelayMs: 10, intervalMs: 100, run: async () => { calls++; throw new Error('banco fora'); } });
      jest.advanceTimersByTime(10);
      await settle();
      jest.advanceTimersByTime(100);
      await settle();
      expect(calls).toBe(2);
      stop();
    } finally {
      jest.useRealTimers();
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
