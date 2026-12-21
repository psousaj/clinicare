// Entrada do painel como app dinâmico do ManyForge: `bun --no-install server/entry.mjs`.
// A plataforma define PORT e HOST; o acesso ao painel é protegido por Cloudflare Access/WARP (ADR 0009).
import { parsePort } from '@clinicare/config';
import { createAdminApp } from './app';
import { resolveAdminConfig } from './config';
import { createManyforgeFetch, resolveInterfaceDir } from './manyforge-app';

const config = resolveAdminConfig();
const app = createAdminApp({ secureCookie: config.secureCookie, trustedOrigins: config.trustedOrigins });
const server = Bun.serve({
  hostname: process.env.HOST?.trim() || '0.0.0.0',
  port: parsePort(process.env.PORT, 'PORT', 3000),
  fetch: createManyforgeFetch({ app, interfaceDir: resolveInterfaceDir(import.meta.dir) }),
});
console.log(`[clinicare-admin] painel administrativo em http://${server.hostname}:${server.port}`);
