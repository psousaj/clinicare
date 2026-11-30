import { connectPostgresDatabase, migrateDatabase } from '@clinicare/db';
import { app } from './app';
import { logger } from './logger';
import { resolveApiPort, resolveWebPort } from './runtime-config';
import { createWebApp } from './web-server';

await migrateDatabase();
await connectPostgresDatabase();
const resolvedPort = resolveApiPort(process.env.API_PORT);
// Em produção o front tem porta própria (WEB_PORT), é a única publicada e repassa /api e /public
// para a API interna (API_PORT). Em desenvolvimento quem serve o front é o Vite.
if (process.env.NODE_ENV === 'production') {
  const webPort = resolveWebPort(process.env.WEB_PORT, resolvedPort);
  Bun.serve({
    port: webPort,
    hostname: '0.0.0.0',
    fetch: createWebApp({ apiOrigin: `http://127.0.0.1:${resolvedPort}` }).fetch,
  });
  logger.info('web.server.started', { port: webPort });
}
logger.info('api.server.started', { port: resolvedPort });
// O export default deixa o Bun trocar o handler a cada mudança no `bun --hot`, sem reiniciar o servidor.
export default {
  port: resolvedPort,
  hostname: '0.0.0.0',
  fetch: app.fetch,
};
