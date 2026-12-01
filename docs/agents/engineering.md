# Engenharia

## Limites do sistema

- A landing Astro é um site estático separado. Seus CTAs apontam para o app via `PUBLIC_APP_URL`, não para rotas clínicas da landing. Para validar mudanças de interação, consulte [o roteiro de movimento](../../plans/README.md).
- O app React usa rotas por arquivo em `apps/web/src/routes/`; versione `apps/web/src/routeTree.gen.ts` quando o plugin TanStack Router o atualizar. O front encaminha `/api` e `/public` para a API.
- A API Hono concentra os fluxos clínicos. O PostgreSQL/Drizzle em `packages/db` guarda o estado relacional e o histórico; o armazenamento S3 compatível guarda binários.

## Descoberta com Graphify

- Em `/graphify`, use primeiro a skill ou instruções instaladas.
- Para perguntas sobre o código, comece com `graphify query "<pergunta>"` se houver `graphify-out/graph.json`. Use `graphify path "<A>" "<B>"` para relações e `graphify explain "<conceito>"` para conceitos. Arquivos do grafo alterados por hooks ou atualizações não são motivo para pular a consulta; pule se a tarefa trata de um grafo desatualizado/incorreto ou se o usuário pedir.
- Para navegação ampla, prefira `graphify-out/wiki/index.md` quando existir. Consulte `graphify-out/GRAPH_REPORT.md` só para revisão arquitetural ampla ou se as consultas não trouxerem contexto suficiente.
- Depois de alterar código, rode `graphify update .` (atualização AST, sem API). O hook do Codex usa o `graphify` do `PATH` quando instalado.

## Alterações no Turborepo

Antes de alterar config ou comandos de Turbo, localize o pacote com `node -p "require.resolve('turbo/package.json')"` na raiz ou no workspace que depende dele. No diretório do pacote, leia primeiro **docs/README.md** e depois apenas as páginas pertinentes da mesma versão; observe avisos de depreciação. `agentGuidance` está desativado para o Turbo não reescrever o mapa do repositório.
