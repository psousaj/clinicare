// Gera o artefato do ManyForge em apps/admin/dist-manyforge/ (sem build no servidor, sem node_modules):
//   server/entry.mjs      servidor empacotado em um único arquivo, com todas as dependências
//   client/               interface compilada (Vite), sem source maps
//   .manyforge/runtime.json
// Uso: bun run build:manyforge
import { existsSync } from 'node:fs';
import { mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

const root = path.resolve(import.meta.dir, '..');
const out = path.join(root, 'dist-manyforge');
const MAX_ARTIFACT_BYTES = 128 * 1024 * 1024;

/** Variáveis lidas pelo painel e pelos módulos de @clinicare/api e @clinicare/db que ele importa. */
export const runtimeDescriptor = {
  schema: 1,
  kind: 'elysia',
  runtime: 'bun-1.4.5',
  entry: 'server/entry.mjs',
  port: 3000,
  health: { path: '/healthz', timeoutSeconds: 30 },
  memoryMiB: 192,
  env: {
    required: ['DATABASE_URL', 'BETTER_AUTH_SECRET'],
    optional: ['ADMIN_TRUSTED_ORIGINS', 'ADMIN_COOKIE_SECURE', 'RESEND_API_KEY', 'EMAIL_FROM', 'PUBLIC_APP_URL', 'BETTER_AUTH_URL', 'BETTER_AUTH_TRUSTED_ORIGINS', 'LOG_LEVEL'],
  },
} as const;

async function filesOf(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const nested = await Promise.all(entries.map((entry) => entry.isDirectory() ? filesOf(path.join(dir, entry.name)) : [path.join(dir, entry.name)]));
  return nested.flat();
}

async function main() {
  await rm(out, { recursive: true, force: true });

  const vite = Bun.spawn(['bunx', 'vite', 'build', '--outDir', path.join(out, 'client'), '--emptyOutDir'], { cwd: root, stdout: 'inherit', stderr: 'inherit' });
  if (await vite.exited !== 0) throw new Error('A compilação da interface falhou.');

  const server = await Bun.build({
    entrypoints: [path.join(root, 'server/manyforge.ts')],
    target: 'bun',
    outdir: path.join(out, 'server'),
    naming: 'entry.mjs',
    sourcemap: 'none',
    minify: false,
  });
  if (!server.success) throw new Error(`O empacotamento do servidor falhou:\n${server.logs.join('\n')}`);

  await mkdir(path.join(out, '.manyforge'), { recursive: true });
  await writeFile(path.join(out, '.manyforge/runtime.json'), `${JSON.stringify(runtimeDescriptor)}\n`);

  const files = await filesOf(out);
  const forbidden = files.filter((file) => /\.map$|(^|\/)node_modules\/|(^|\/)\.env/.test(path.relative(out, file)));
  if (forbidden.length) throw new Error(`O artefato contém arquivos proibidos: ${forbidden.join(', ')}`);
  let total = 0;
  for (const file of files) total += (await stat(file)).size;
  if (total > MAX_ARTIFACT_BYTES) throw new Error(`O artefato excede 128 MiB (${total} bytes).`);
  if (!existsSync(path.join(out, 'client/index.html'))) throw new Error('A interface compilada não tem index.html.');
  for (const file of files) console.log(`${String((await stat(file)).size).padStart(10)}  ${path.relative(out, file)}`);
  console.log(`Artefato em ${out}: ${files.length} arquivos, ${(total / 1024 / 1024).toFixed(2)} MiB.`);
}

if (import.meta.main) await main();
