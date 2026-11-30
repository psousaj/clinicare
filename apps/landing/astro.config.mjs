import { fileURLToPath } from 'node:url';
import { defineConfig } from 'astro/config';
import { loadEnv } from 'vite';

const port = Number(process.env.LANDING_PORT ?? 4321);
const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const env = loadEnv(process.env.NODE_ENV ?? 'production', repoRoot, 'PUBLIC_');

const isProduction = process.env.NODE_ENV === 'production';

export default defineConfig({
  site:
    process.env.PUBLIC_SITE_URL ||
    env.PUBLIC_SITE_URL ||
    (isProduction ? 'https://clinicare.pinheirodev.com.br' : `http://localhost:${port}`),
  server: { port },
  devToolbar: { enabled: false },
  // PUBLIC_* vêm do .env da raiz do monorepo, o mesmo usado pela API e pelo app.
  vite: { envDir: repoRoot },
});
