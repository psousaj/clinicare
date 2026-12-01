# Verificação

O comando padrão no [mapa](../../AGENTS.md) usa Node e Bun com as dependências já instaladas. Ele para na primeira falha: roda TypeScript sem emitir arquivos para config, DB, API e Web, depois só os testes Bun explicitamente selecionados em [`scripts/check-local.sh`](../../scripts/check-local.sh). As checagens recebem apenas o `PATH` e o Bun roda sem carregar arquivos de ambiente nem auto-instalar pacotes. Inclua novos testes nessa lista somente depois de confirmar que não acessam serviços, não escutam portas e não gravam arquivos.

O comando padrão não substitui a verificação da área alterada. Execute as checagens abaixo quando pertinentes **e** quando houver ambiente e autorização para seus efeitos:

| Área | Comando ou roteiro existente | Pré-requisitos e efeitos |
| --- | --- | --- |
| Web | `bun run test:web` | Vitest/jsdom usa a config Vite que lê arquivos de ambiente; o plugin do router pode regenerar o route tree. |
| Landing | `bun run --cwd apps/landing typecheck`; [roteiro de movimento](../../plans/README.md#reproduzir-o-harness) para UI | Astro lê arquivos de ambiente e sincroniza tipos; o roteiro de browser precisa de Playwright, build e preview local. |
| API completa | `bun run test:api` | Pode carregar arquivos de ambiente e habilitar integrações; inclui fixtures em disco, teste com servidor local e conversão com LibreOffice. A validação de PDF externo usa OpenSSL e fixtures. |
| Workspaces e tipos completos | `bun run test`; `bun run typecheck` | Turbo usa cache e roda as suítes/configurações dos workspaces, incluindo as da Web e a checagem Astro descritas acima. |
| PostgreSQL e smoke | `bun run test:api:integration` (também `bun run test:smoke`); para a suíte ampla da API, `bun run test:api:env` | Exercita fluxos como agenda, pacientes, pagamentos e assinaturas. Use apenas base de teste: as suítes aplicam migrations e escrevem dados com tenants isolados; alguns fluxos também precisam de armazenamento de teste. `test:api:env` lê configuração de teste explícita. |
| DB e migrations | Scripts `test:integration`, `test:membership-integration`, `test:namespace-integration` com `bun run --cwd packages/db`; [roteiro de recuperação](../migrations/saas-inventory-and-recovery.md) | PostgreSQL descartável; o ensaio de namespace e recuperação tem requisitos próprios para separar origem e destino. |
| Armazenamento e e-mail | Scripts `test:ministack`, `test:r2`, `test:email-integration` com `bun run --cwd apps/api` | Leem arquivos de ambiente e usam serviço e configuração de teste. R2 e Resend usam serviços externos; o teste de e-mail envia mensagem real. |
| Artefatos | `bun run build`; `docker compose build app` para imagem de produção | Geram artefatos; build Turbo inclui o arquivo de ambiente da raiz nos inputs, e a imagem pode baixar dependências. |

Não há gate versionado de lint, de importações entre módulos, nem workflow de CI neste checkout. A Web tem testes de componente em jsdom, mas não foi encontrado um gate dedicado de navegação/teclado em navegador real para o app autenticado. A landing tem o roteiro de browser acima, separado do comando padrão.
