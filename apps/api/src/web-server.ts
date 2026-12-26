import { Hono } from 'hono';
import { createSpaFallback, createWebAssetMiddleware } from './static-files';
import { logger } from './logger';
import { REFUSED_BODY_LIMIT } from './request-drain';

type WebAppOptions = {
  apiOrigin: string;
  assetRoot?: string;
  indexPath?: string;
};

const bodyless = new Set(['GET', 'HEAD']);

/**
 * O corpo é recebido inteiro antes de ir para a API. Repassado aos pedaços, o Bun da imagem de produção (1.2) deixa o
 * resto na conexão quando a API recusa no meio, e o pedido seguinte falha. Arquivos grandes vão direto para o storage;
 * o que passa de `REFUSED_BODY_LIMIT`, ou não diz o tamanho, continua aos pedaços.
 */
const requestBody = (request: Request) => Number(request.headers.get('content-length') ?? NaN) <= REFUSED_BODY_LIMIT ? request.arrayBuffer() : request.body;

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
        body: bodyless.has(request.method) ? undefined : await requestBody(request),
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
