import { parsePort } from '@clinicare/config';

/**
 * O painel administrativo é privado (ADR 0008): por padrão só escuta em loopback e deve ser
 * alcançado por túnel. Expor em outra interface é uma decisão explícita de quem opera.
 */
export function resolveAdminConfig(env: Record<string, string | undefined> = process.env) {
  const apiPort = parsePort(env.ADMIN_API_PORT, 'ADMIN_API_PORT', 3100);
  const webPort = parsePort(env.ADMIN_WEB_PORT, 'ADMIN_WEB_PORT', 5174);
  if (apiPort === webPort) throw new Error('ADMIN_API_PORT e ADMIN_WEB_PORT devem ser diferentes.');
  for (const [name, value] of [['API_PORT', env.API_PORT], ['WEB_PORT', env.WEB_PORT]] as const) {
    if (value !== undefined && [apiPort, webPort].includes(Number(value))) {
      throw new Error(`As portas do painel administrativo não podem coincidir com ${name}.`);
    }
  }
  const production = env.NODE_ENV === 'production';
  const configuredOrigins = (env.ADMIN_TRUSTED_ORIGINS ?? '').split(',').map((origin) => origin.trim()).filter(Boolean);
  for (const origin of configuredOrigins) {
    let valid = false;
    try { valid = new URL(origin).origin === origin; } catch { /* inválida */ }
    if (!valid) throw new Error(`ADMIN_TRUSTED_ORIGINS contém uma origem inválida: ${origin}`);
  }
  if (env.ADMIN_COOKIE_SECURE !== undefined && !['true', 'false'].includes(env.ADMIN_COOKIE_SECURE)) throw new Error('ADMIN_COOKIE_SECURE deve ser true ou false.');
  return {
    host: env.ADMIN_HOST?.trim() || '127.0.0.1',
    apiPort,
    webPort,
    production,
    // Em dev a interface vem do Vite, outra origem. Em produção só entram as origens declaradas
    // (necessário quando um proxy troca o Host); sem elas vale a mesma origem do pedido.
    trustedOrigins: production ? configuredOrigins : [...configuredOrigins, `http://127.0.0.1:${webPort}`, `http://localhost:${webPort}`],
    // Cookie Secure por padrão em produção; ADMIN_COOKIE_SECURE=false só para túnel HTTP em loopback.
    secureCookie: env.ADMIN_COOKIE_SECURE === undefined ? production : env.ADMIN_COOKIE_SECURE === 'true',
  };
}
