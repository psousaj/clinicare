/**
 * Limite em memória de tentativas de login por conta (e-mail). O painel roda em processo único.
 * A tentativa é contada antes de a senha ser verificada, então pedidos paralelos não furam o limite,
 * e a chave não usa cabeçalhos que o cliente controla (X-Forwarded-For).
 */
export function createLoginThrottle({ maxFailures = 5, windowMs = 15 * 60 * 1000, now = () => Date.now() } = {}) {
  const attempts = new Map<string, { count: number; resetAt: number }>();
  const prune = () => {
    for (const [key, entry] of attempts) if (entry.resetAt <= now()) attempts.delete(key);
  };
  return {
    /** Registra a tentativa e diz se ela pode prosseguir. */
    attempt(key: string) {
      prune();
      const entry = attempts.get(key);
      if (!entry) {
        attempts.set(key, { count: 1, resetAt: now() + windowMs });
        return true;
      }
      if (entry.count >= maxFailures) return false;
      entry.count += 1;
      return true;
    },
    succeed: (key: string) => { attempts.delete(key); },
    size: () => attempts.size,
  };
}
