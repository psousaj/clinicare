import path from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';
import { resolveAdminConfig } from './server/config';

export default defineConfig(({ mode }) => {
  // Só as portas do painel são lidas do .env da raiz; nenhum segredo entra no bundle.
  const rootEnv = loadEnv(mode, path.resolve(import.meta.dirname, '../..'), ['ADMIN_', 'API_PORT', 'WEB_PORT']);
  const config = resolveAdminConfig({ ...rootEnv, ...process.env });
  return {
    plugins: [react()],
    envPrefix: 'ADMIN_PUBLIC_',
    server: { port: config.webPort, strictPort: true, proxy: { '/api': `http://127.0.0.1:${config.apiPort}` } },
  };
});
