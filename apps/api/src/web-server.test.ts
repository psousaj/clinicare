import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createWebApp } from './web-server';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

async function createAssets() {
  const root = await mkdtemp('/tmp/clinicare-web-');
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'assets'));
  await writeFile(join(root, 'index.html'), '<!doctype html><html>spa-shell</html>');
  await writeFile(join(root, 'assets', 'app.js'), 'window.app = true;');
  return root;
}

describe('web server in front of the internal API', () => {
  it('serves the built frontend and falls back to the SPA shell', async () => {
    const root = await createAssets();
    const web = createWebApp({ apiOrigin: 'http://127.0.0.1:9', assetRoot: root, indexPath: join(root, 'index.html') });

    const page = await web.request('/pacientes/demo');
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('spa-shell');
    const asset = await web.request('/assets/app.js');
    expect(await asset.text()).toContain('window.app');
  });

  it('proxies /api and /public to the API port, keeping method, body, headers and cookies', async () => {
    const root = await createAssets();
    const seen: Array<{ method: string; path: string; body: string; clientIp: string | null; cookie: string | null }> = [];
    const api = Bun.serve({
      port: 0,
      fetch: async (request) => {
        const url = new URL(request.url);
        seen.push({ method: request.method, path: `${url.pathname}${url.search}`, body: await request.text(), clientIp: request.headers.get('cf-connecting-ip'), cookie: request.headers.get('cookie') });
        return new Response(JSON.stringify({ ok: true }), { status: 201, headers: { 'content-type': 'application/json', 'set-cookie': 'session=abc; Path=/; HttpOnly' } });
      },
    });
    cleanups.push(() => api.stop(true));
    const web = createWebApp({ apiOrigin: `http://127.0.0.1:${api.port}`, assetRoot: root, indexPath: join(root, 'index.html') });

    const response = await web.request('/api/auth/sign-in/email?x=1', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.9', cookie: 'a=b' },
      body: JSON.stringify({ email: 'a@b.test' }),
    });
    expect(response.status).toBe(201);
    expect(response.headers.get('set-cookie')).toContain('session=abc');
    expect(await response.json()).toEqual({ ok: true });
    await web.request('/public/signatures/token-123');

    expect(seen[0]).toEqual({ method: 'POST', path: '/api/auth/sign-in/email?x=1', body: '{"email":"a@b.test"}', clientIp: '203.0.113.9', cookie: 'a=b' });
    expect(seen[1]!.path).toBe('/public/signatures/token-123');
  });

  it('does not serve the SPA for unknown API paths and reports an unavailable API in Portuguese', async () => {
    const root = await createAssets();
    const web = createWebApp({ apiOrigin: 'http://127.0.0.1:9', assetRoot: root, indexPath: join(root, 'index.html') });

    const response = await web.request('/api/health');
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: 'API indisponível. Tente novamente em instantes.' });
  });
});
