import { connectPostgresDatabase, migrateDatabase } from '@clinicare/db';
import { app } from './app';
import { startDocumentCleanup } from './document-cleanup';
import { logger } from './logger';
import { startStorageUsage } from './storage-usage';
import { startWhatsappRound } from './whatsapp-round';
import { resolveApiPort, resolveWebPort } from './runtime-config';
import { createWebApp } from './web-server';

await migrateDatabase();
await connectPostgresDatabase();
startDocumentCleanup();
startStorageUsage();
startWhatsappRound();
// Os 10 s padrão do Bun cortam o download em fluxo (exportação do paciente) enquanto um arquivo é lido do storage, e
// no Bun da imagem o cliente recebe a resposta truncada sem erro. Vale para os dois servidores.
const idleTimeout = 120;
const resolvedPort = resolveApiPort(process.env.API_PORT);
// Em produção o front tem porta própria (WEB_PORT), é a única publicada e repassa /api e /public
// para a API interna (API_PORT). Em desenvolvimento quem serve o front é o Vite.
if (process.env.NODE_ENV === 'production') {
  const webPort = resolveWebPort(process.env.WEB_PORT, resolvedPort);
  Bun.serve({
    port: webPort,
    hostname: '0.0.0.0',
    idleTimeout,
    fetch: createWebApp({ apiOrigin: `http://127.0.0.1:${resolvedPort}` }).fetch,
  });
  logger.info('web.server.started', { port: webPort });
}
logger.info('api.server.started', { port: resolvedPort });
// O export default deixa o Bun trocar o handler a cada mudança no `bun --hot`, sem reiniciar o servidor.
export default {
  port: resolvedPort,
  hostname: '0.0.0.0',
  idleTimeout,
  fetch: app.fetch,
};
