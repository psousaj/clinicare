import path from 'node:path';
import { createInterfaceServer, securityHeaders } from './interface';

type Fetcher = { fetch: (request: Request) => Response | Promise<Response> };

/** No artefato, `server/entry.mjs` fica ao lado de `client/`; o caminho é sempre relativo ao arquivo empacotado. */
export function resolveInterfaceDir(entryDir: string) {
  return path.resolve(entryDir, '../client');
}

/**
 * Roteia o processo do ManyForge: /healthz sem banco nem login, /api/* para a API do painel
 * e o resto para a interface compilada.
 */
export function createManyforgeFetch({ app, interfaceDir }: { app: Fetcher; interfaceDir: string }) {
  const serveInterface = createInterfaceServer(interfaceDir);
  return (request: Request) => {
    const { pathname } = new URL(request.url);
    if (pathname === '/healthz') {
      return request.method === 'GET' || request.method === 'HEAD'
        ? new Response(request.method === 'HEAD' ? null : 'ok', { status: 200, headers: { ...securityHeaders, 'Cache-Control': 'no-store', 'Content-Type': 'text/plain; charset=utf-8' } })
        : new Response('Método não permitido.', { status: 405, headers: { ...securityHeaders, Allow: 'GET, HEAD' } });
    }
    return pathname.startsWith('/api/') ? app.fetch(request) : serveInterface(pathname);
  };
}
