import { describe, expect, it } from 'bun:test';
import { createByteCache } from './byte-cache';

/** Cada chave tem o tamanho dito pelo sufixo (`a:40`), e `reads` anota o que foi à origem. */
function cache(maxBytes: number) {
  const reads: string[] = [];
  const read = createByteCache(maxBytes, async (key) => {
    reads.push(key);
    return new Uint8Array(Number(key.split(':')[1]));
  });
  return { read, reads };
}

describe('cache de bytes', () => {
  it('guarda até o teto e descarta o menos usado', async () => {
    const { read, reads } = cache(100);
    for (const key of ['a:40', 'b:40', 'a:40']) await read(key);
    expect(reads).toEqual(['a:40', 'b:40']);
    await read('c:40'); // Não cabe os três: sai `b`, usado há mais tempo que `a`.
    await read('a:40');
    await read('c:40');
    expect(reads).toEqual(['a:40', 'b:40', 'c:40']);
    await read('b:40');
    expect(reads).toEqual(['a:40', 'b:40', 'c:40', 'b:40']);
  });

  it('não guarda o que passa do teto nem perde o resto por causa dele', async () => {
    const { read, reads } = cache(100);
    for (const key of ['a:60', 'grande:101', 'grande:101', 'a:60']) await read(key);
    expect(reads).toEqual(['a:60', 'grande:101', 'grande:101']);
  });

  it('pedidos simultâneos dividem a leitura e a falha não fica guardada', async () => {
    let reads = 0;
    let fail = true;
    const read = createByteCache(100, async () => {
      reads += 1;
      if (fail) throw new Error('fora do ar');
      return new Uint8Array(1);
    });
    const failed = await Promise.allSettled([read('a'), read('a')]);
    expect([failed.map((result) => result.status), reads]).toEqual([['rejected', 'rejected'], 1]);
    fail = false;
    expect((await read('a')).byteLength).toBe(1);
    await read('a');
    expect(reads).toBe(2);
  });
});
