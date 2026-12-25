import { Hono } from 'hono';
import { createSpaFallback, createWebAssetMiddleware } from './static-files';
import { logger } from './logger';

type WebAppOptions = {
  apiOrigin: string;
  assetRoot?: string;
  indexPath?: string;
};

const bodyless = new Set(['GET', 'HEAD']);

export function createWebApp({ apiOrigin, assetRoot = './apps/web/dist', indexPath = './apps/web/dist/index.html' }: WebAppOptions) {
  const proxyToApi = async (request: Request) => {
    const url = new URL(request.url);
    const headers = new Headers(request.headers);
    // Sem compressão no trecho interno: o corpo é repassado exatamente como chegou.
    headers.set('accept-encoding', 'identity');
    headers.delete('host');
    try {
      return await fetch(`${apiOrigin}${url.pathname}${url.search}`, {
        method: request.method,
        headers,
        body: bodyless.has(request.method) ? undefined : request.body,
        redirect: 'manual',
        // @ts-expect-error `duplex` é exigido pelo Bun/undici para corpos em stream.
        duplex: 'half',
      });
    } catch (error) {
      logger.error('web.proxy.api_unavailable', {
        method: request.method,
        // O terceiro segmento das rotas públicas é o token do link.
        path: url.pathname.replace(/^(\/public\/[^/]+\/)[^/]+/, '$1:token'),
        errorName: error instanceof Error ? error.name : 'UnknownError',
      });
      return Response.json({ error: 'API indisponível. Tente novamente em instantes.' }, { status: 502 });
    }
  };

  return new Hono()
    .all('/api/*', (c) => proxyToApi(c.req.raw))
    .all('/public/*', (c) => proxyToApi(c.req.raw))
    // Site público das clínicas (`/c/:slug`): HTML pronto da API.
    .all('/c/*', (c) => proxyToApi(c.req.raw))
    .use('/*', createWebAssetMiddleware(assetRoot))
    .get('*', createSpaFallback(indexPath));
}
