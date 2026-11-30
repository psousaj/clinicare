import { fileURLToPath } from 'node:url';
import { defineConfig } from 'astro/config';

const port = Number(process.env.LANDING_PORT ?? 4321);

export default defineConfig({
  site: process.env.PUBLIC_SITE_URL || `http://localhost:${port}`,
  server: { port },
  devToolbar: { enabled: false },
  // PUBLIC_* vêm do .env da raiz do monorepo, o mesmo usado pela API e pelo app.
  vite: { envDir: fileURLToPath(new URL('../../', import.meta.url)) },
});
