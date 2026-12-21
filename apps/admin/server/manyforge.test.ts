import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createManyforgeFetch, resolveInterfaceDir } from './manyforge-app';
import { runtimeDescriptor } from '../scripts/build-manyforge';

describe('resolveInterfaceDir', () => {
  it('resolves the interface relative to the bundled entry, never the cwd', () => {
    expect(resolveInterfaceDir('/srv/app/server')).toBe('/srv/app/client');
  });
});

describe('manyforge fetch', () => {
  let root: string;
  let dir: string;
  const apiCalls: string[] = [];
  const api = { fetch: (request: Request) => { apiCalls.push(new URL(request.url).pathname); return new Response('api'); } };
  const get = async (pathname: string, method = 'GET') => createManyforgeFetch({ app: api, interfaceDir: dir })(new Request(`http://localhost${pathname}`, { method }));

  beforeAll(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'manyforge-ui-'));
    dir = path.join(root, 'client');
    await mkdir(path.join(dir, 'assets'), { recursive: true });
    await writeFile(path.join(root, 'secret.txt'), 'segredo');
    await writeFile(path.join(dir, 'index.html'), '<html>painel</html>');
    await writeFile(path.join(dir, 'assets/app.js'), 'console.log(1)');
  });
  afterAll(() => rm(root, { recursive: true, force: true }));

  it('answers /healthz with 200 without touching the API, the database or a login', async () => {
    apiCalls.length = 0;
    const response = await get('/healthz');
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect((await get('/healthz', 'HEAD')).status).toBe(200);
    expect((await get('/healthz', 'POST')).status).toBe(405);
    expect(apiCalls).toEqual([]);
  });

  it('serves the interface, an asset, the index for app routes and 404 for a missing file', async () => {
    expect(await (await get('/')).text()).toContain('painel');
    expect(await (await get('/assets/app.js')).text()).toBe('console.log(1)');
    expect(await (await get('/clinicas/123')).text()).toContain('painel');
    expect((await get('/assets/missing.js')).status).toBe(404);
    expect(await (await get('/%2e%2e/secret.txt')).text()).not.toContain('segredo');
    expect((await get('/')).headers.get('x-frame-options')).toBe('DENY');
  });

  it('routes /api/* to the admin app', async () => {
    apiCalls.length = 0;
    expect(await (await get('/api/session')).text()).toBe('api');
    expect(apiCalls).toEqual(['/api/session']);
  });
});

describe('manyforge runtime descriptor', () => {
  it('declares only the keys the platform accepts, within its limits', () => {
    expect(Object.keys(runtimeDescriptor).sort()).toEqual(['entry', 'env', 'health', 'kind', 'memoryMiB', 'port', 'runtime', 'schema']);
    expect(runtimeDescriptor.kind).toBe('elysia');
    expect(runtimeDescriptor.health.path).toBe('/healthz');
    expect(runtimeDescriptor.memoryMiB).toBeGreaterThanOrEqual(96);
    expect(runtimeDescriptor.memoryMiB).toBeLessThanOrEqual(512);
    expect(runtimeDescriptor.env.required).toContain('DATABASE_URL');
    expect(runtimeDescriptor.env.optional).toContain('ADMIN_TRUSTED_ORIGINS');
  });
});
