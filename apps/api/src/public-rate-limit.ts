import type { MiddlewareHandler } from 'hono';
import { observedClientIp } from './request-ip';

const MAX_TRACKED = 10_000;

/**
 * Janela fixa por chave, na memória do processo. Devolve `null` enquanto a chave está dentro do limite; acima dele,
 * os segundos até a janela acabar.
 */
export function createRateLimiter({ limit, windowMs }: { limit: number; windowMs: number }) {
  const windows = new Map<string, { count: number; resetsAt: number }>();
  return (key: string): number | null => {
    const now = Date.now();
    let window = windows.get(key);
    if (!window || window.resetsAt <= now) {
      if (windows.size >= MAX_TRACKED) {
        for (const [tracked, value] of windows) if (value.resetsAt <= now) windows.delete(tracked);
        // Cheio de janelas vigentes: descarta a mais antiga.
        if (windows.size >= MAX_TRACKED) windows.delete(windows.keys().next().value!);
      }
      window = { count: 0, resetsAt: now + windowMs };
      windows.set(key, window);
    }
    return ++window.count > limit ? Math.ceil((window.resetsAt - now) / 1000) : null;
  };
}

/**
 * Limite por IP. Serve a rotas públicas por token: o token tem 256 bits, então o limite só contém abuso. Sem IP
 * identificável, as requisições dividem um único contador.
 */
export function ipRateLimit(options: { limit: number; windowMs: number }): MiddlewareHandler {
  const hit = createRateLimiter(options);
  return async (c, next) => {
    const retryAfter = hit(observedClientIp(c.req.raw) ?? 'unknown');
    if (retryAfter !== null) {
      c.header('retry-after', String(retryAfter));
      c.header('cache-control', 'no-store');
      return c.json({ error: 'Muitas tentativas. Aguarde um momento e tente novamente.', code: 'RATE_LIMITED' }, 429);
    }
    await next();
  };
}
