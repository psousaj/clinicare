import { afterAll, describe, expect, it } from 'bun:test';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { drainRefusedBody } from './request-drain';
import { createWebApp } from './web-server';

const MAX = 2_000_000;
const api = Bun.serve({
  port: 0, hostname: '127.0.0.1',
  fetch: new Hono().use('*', drainRefusedBody)
    .put('/api/arquivo', bodyLimit({ maxSize: MAX, onError: (c) => c.json({ code: 'GRANDE' }, 413) }), async (c) => c.json({ bytes: (await c.req.arrayBuffer()).byteLength })).fetch,
});
const web = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: createWebApp({ apiOrigin: `http://127.0.0.1:${api.port}` }).fetch });
afterAll(() => { web.stop(true); api.stop(true); });

describe('corpo recusado sem ser lido', () => {
  for (const [name, server] of [['direto na API', api], ['pela porta do front', web]] as const) {
    it(`não estraga o pedido seguinte da mesma conexão, ${name}`, async () => {
      const send = async (size: number) => {
        const response = await fetch(`http://127.0.0.1:${server.port}/api/arquivo`, { method: 'PUT', body: new Uint8Array(size) });
        return [response.status, await response.json()];
      };
      for (let round = 0; round < 10; round += 1) {
        expect(await send(MAX + 500_000)).toEqual([413, { code: 'GRANDE' }]);
        expect(await send(100)).toEqual([200, { bytes: 100 }]);
      }
    });
  }
});
