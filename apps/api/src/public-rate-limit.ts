import type { MiddlewareHandler } from 'hono';
import { observedClientIp } from './request-ip';

const MAX_TRACKED = 10_000;

/**
 * Limite por IP em janela fixa, na memória do processo. Serve a rotas públicas por token: o token tem 256 bits,
 * então o limite só contém abuso. Sem IP identificável, as requisições dividem um único contador.
 */
export function ipRateLimit({ limit, windowMs }: { limit: number; windowMs: number }): MiddlewareHandler {
  const windows = new Map<string, { count: number; resetsAt: number }>();
  return async (c, next) => {
    const now = Date.now();
    const ip = observedClientIp(c.req.raw) ?? 'unknown';
    let window = windows.get(ip);
    if (!window || window.resetsAt <= now) {
      if (windows.size >= MAX_TRACKED) {
        for (const [key, value] of windows) if (value.resetsAt <= now) windows.delete(key);
        // Cheio de janelas vigentes: descarta a mais antiga.
        if (windows.size >= MAX_TRACKED) windows.delete(windows.keys().next().value!);
      }
      window = { count: 0, resetsAt: now + windowMs };
      windows.set(ip, window);
    }
    if (++window.count > limit) {
      c.header('retry-after', String(Math.ceil((window.resetsAt - now) / 1000)));
      c.header('cache-control', 'no-store');
      return c.json({ error: 'Muitas tentativas. Aguarde um momento e tente novamente.', code: 'RATE_LIMITED' }, 429);
    }
    await next();
  };
}
