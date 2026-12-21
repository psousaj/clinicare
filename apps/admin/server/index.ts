import path from 'node:path';
import { createAdminApp } from './app';
import { resolveAdminConfig } from './config';
import { createInterfaceServer } from './interface';

const config = resolveAdminConfig();
const app = createAdminApp({ secureCookie: config.secureCookie, trustedOrigins: config.trustedOrigins });
// Em produção este mesmo processo entrega a interface compilada; em dev ela vem do Vite (ADMIN_WEB_PORT).
const serveInterface = createInterfaceServer(path.resolve(import.meta.dir, '../dist'));

const server = Bun.serve({
  hostname: config.host,
  port: config.apiPort,
  fetch: (request) => new URL(request.url).pathname.startsWith('/api/') ? app.fetch(request) : serveInterface(new URL(request.url).pathname),
});
console.log(`[clinicare-admin] painel administrativo em http://${server.hostname}:${server.port}`);
