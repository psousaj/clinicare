import path from 'node:path';
import { createAdminApp } from './app';
import { resolveAdminConfig } from './config';

const config = resolveAdminConfig();
const app = createAdminApp({ secureCookie: config.secureCookie, trustedOrigins: config.trustedOrigins });
const distDir = path.resolve(import.meta.dir, '../dist');
const securityHeaders = {
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Robots-Tag': 'noindex, nofollow',
  'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data:; frame-ancestors 'none'",
};

// Em produção este mesmo processo entrega a interface compilada; em dev ela vem do Vite (ADMIN_WEB_PORT).
async function serveInterface(pathname: string) {
  const requested = path.resolve(distDir, `.${pathname}`);
  const inside = requested === distDir || requested.startsWith(`${distDir}${path.sep}`);
  const file = inside && pathname !== '/' ? Bun.file(requested) : null;
  if (file && await file.exists()) return new Response(file, { headers: securityHeaders });
  // Arquivo pedido que não existe é 404; só rotas da interface caem no index.
  if (path.extname(pathname)) return new Response('Não encontrado.', { status: 404, headers: securityHeaders });
  const index = Bun.file(path.join(distDir, 'index.html'));
  if (await index.exists()) return new Response(index, { headers: { ...securityHeaders, 'Cache-Control': 'no-store' } });
  return new Response('Interface do painel não compilada. Em desenvolvimento, use a porta do Vite (ADMIN_WEB_PORT).', { status: 404, headers: securityHeaders });
}

const server = Bun.serve({
  hostname: config.host,
  port: config.apiPort,
  fetch: (request) => new URL(request.url).pathname.startsWith('/api/') ? app.fetch(request) : serveInterface(new URL(request.url).pathname),
});
console.log(`[clinicare-admin] painel administrativo em http://${server.hostname}:${server.port}`);
