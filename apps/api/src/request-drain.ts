import type { MiddlewareHandler } from 'hono';

/** Até aqui o resto do envio recusado é lido; acima disso, a conexão é encerrada. */
export const REFUSED_BODY_LIMIT = 16 * 1024 * 1024;

/**
 * Lê até o fim o corpo que a rota recusou sem ler (arquivo grande demais, sem permissão). O Bun da imagem de produção
 * (1.2) responde e deixa o resto do corpo na conexão, onde ele estraga o pedido seguinte: 400 sem motivo, ou 502 no front.
 */
export const drainRefusedBody: MiddlewareHandler = async (c, next) => {
  await next();
  const { body, bodyUsed } = c.req.raw;
  // Quem passou do limite de pedidos não ganha leitura de graça.
  if (!body || bodyUsed || body.locked || c.res.status === 429) return;
  let bytes = 0;
  // Quem envia pode desistir no meio: não há mais nada a ler.
  try {
    for await (const chunk of body) {
      bytes += chunk.byteLength;
      if (bytes > REFUSED_BODY_LIMIT) {
        c.res.headers.set('connection', 'close');
        break;
      }
    }
  } catch { /* conexão encerrada */ }
};
