/**
 * Cache em memória, do menos usado para fora, com teto na soma dos bytes. Só para conteúdo imutável pela chave:
 * nada é invalidado. Pedidos simultâneos da mesma chave dividem uma leitura; falha não fica guardada.
 */
export function createByteCache(maxBytes: number, load: (key: string) => Promise<Uint8Array>) {
  // O `Map` guarda a ordem de inserção: reinserir no acerto deixa o menos usado na frente.
  const entries = new Map<string, Uint8Array>();
  const loading = new Map<string, Promise<Uint8Array>>();
  let total = 0;

  function keep(key: string, bytes: Uint8Array) {
    if (bytes.byteLength > maxBytes) return;
    entries.set(key, bytes);
    total += bytes.byteLength;
    for (const [oldest, value] of entries) {
      if (total <= maxBytes) break;
      entries.delete(oldest);
      total -= value.byteLength;
    }
  }

  return async (key: string): Promise<Uint8Array> => {
    const hit = entries.get(key);
    if (hit) {
      entries.delete(key);
      entries.set(key, hit);
      return hit;
    }
    let pending = loading.get(key);
    if (!pending) {
      pending = load(key).then((bytes) => { keep(key, bytes); return bytes; }).finally(() => loading.delete(key));
      loading.set(key, pending);
    }
    return pending;
  };
}
