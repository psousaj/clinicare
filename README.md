# Clínicare

Protótipo de gestão para clínicas pequenas de estética. **Use somente dados fictícios:** o sistema ainda é um MVP, embora o acesso administrativo seja autenticado. A persistência é PostgreSQL; a base pode ser recriada por migrations e seed idempotentes, sem migração dos registros prototípicos antigos.

## Stack

- React + TypeScript + Vite
- TanStack Router (rotas por arquivo em `apps/web/src/routes`) + TanStack Query (dados) + Zod (validação de respostas da API e formulários)
- Tailwind CSS v4 + shadcn/ui (`apps/web/src/components/ui`); o `styles.css` legado convive com o Tailwind (sem preflight)
- Bun
- Hono API (serve UI e API no mesmo container)
- PostgreSQL + Drizzle + JSONB
- Cloudflare R2 para binários de fotos/documentos (opcional)

## Rodar localmente via Docker (caminho recomendado)

Requer Docker Desktop com Compose.

```bash
# preencha DATABASE_URL, DATA_ENCRYPTION_KEY, SEARCH_HMAC_KEY e UPLOAD_SIGNING_KEY em .env;
# configure CLOUDFLARE_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY e R2_BUCKET
cp .env.example .env
# gere as três chaves locais antes de subir (openssl rand -base64 32)
docker compose up --build
```

No PowerShell, use `Copy-Item .env.example .env`. App: http://localhost:3000. Healthcheck: http://localhost:3000/api/health. PostgreSQL local é persistido no volume `clinicare-postgres`.

Para apagar completamente a base fictícia e reconstruir:

```bash
docker compose down -v
docker compose up --build
```

Novas clínicas são cadastradas por uma pessoa com e-mail confirmado no onboarding. Para provisionamento operacional extraordinário, use os comandos administrativos locais; nenhum tenant ou conta é criado ou renomeado automaticamente no startup. Seeds fictícios são restritos a desenvolvimento/testes:

```bash
docker compose exec app manage tenant create --name "Minha Clínica"
# anote o id impresso e crie o admin (use -it para o prompt oculto de senha):
docker compose exec -it app manage admin create --tenant-id <id> --name "Responsável" --email admin@clinica.com
docker compose exec app manage tenant list
docker compose exec app manage admin list
docker compose exec app manage storage list                  # o que há no bucket, de que tipo e de quem
docker compose exec app manage storage list --tenant <id>    # só de uma clínica
docker compose exec app manage storage orphans               # arquivos que nada cita
```

O `manage` está no PATH da imagem (wrapper em `/usr/local/bin/manage` → `dist/manage.js`); dentro do container é só `manage ...`, como `cd`/`pwd`.

Para gerar os segredos próprios do app no formato esperado, rode `bun run secrets:generate` e copie as linhas para `.env`. O comando imprime valores novos sem alterar arquivos; não regenere chaves de uma instalação existente, pois elas são necessárias para ler dados protegidos. Credenciais do PostgreSQL e do Cloudflare R2 devem vir desses serviços, não deste gerador.

`bun run db:reset` executa os mesmos comandos no ambiente com Bun instalado.

## Atualizar uma instalação da 1.x para a 2.0

1. **Pare a 1.x.** A 2.0 aplica as migrations ao subir, e elas criam índices e alteram tabelas em uso. Não suba a 2.0 com a 1.x atendendo.
2. **Faça o backup** com o sistema já parado e confira que o arquivo abre: `pg_dump --format=custom --file=clinicare-1x.dump "$DATABASE_URL"` e `pg_restore --list clinicare-1x.dump`. Guarde junto as chaves do `.env` (sem elas os dados protegidos não abrem). O [runbook de recuperação](docs/migrations/saas-inventory-and-recovery.md) descreve o ensaio de restauração.
3. **Confira os dados que a 2.0 lê de outro jeito**, com as duas consultas abaixo (só leitura). O esperado é **zero linhas** nas duas.

   ```bash
   psql "$DATABASE_URL" <<'SQL'
   BEGIN TRANSACTION READ ONLY;
   -- Acompanhamentos de procedimento anteriores à 2.0: ela os trataria como cobrança de atendimento avulso.
   SELECT tenant_id, id, patient_id, status, price_cents, created_at FROM clinicare.followups WHERE offer_type = 'procedure';
   -- Estornos gravados como relação entre pagamentos: o financeiro da 2.0 os ignora e conta o pagamento como recebido.
   SELECT tenant_id, payment_id, related_payment_id, created_at FROM clinicare.payment_relations WHERE relation_type = 'refund';
   ROLLBACK;
   SQL
   ```

   Nenhuma versão da API em PostgreSQL criou `followups` com `offer_type = 'procedure'`, e o banco começou vazio ([ADR 0003](docs/adr/0003-persistencia-postgresql-drizzle-jsonb.md)). Se vier alguma linha em qualquer das consultas, **pare e avalie antes de subir a 2.0**.
4. **Suba a 2.0** e acompanhe o log. Todas as migrations pendentes rodam numa única transação: ou entram todas, ou o banco fica como estava.

Se outra conexão segurar uma tabela, a migration espera no máximo 3 s por trava e tenta até cinco vezes, com intervalos de 1, 2, 4 e 8 s, registrando `Migration attempt N of 5`. Esgotadas as tentativas (cerca de 30 s), aparece `Migration failed` e a API não sobe. Encontre quem está usando o banco, pare e suba de novo. Outros erros de migration falham na primeira vez.

## Atualizar da 2.0 para a 2.1

1. **Pare a 2.0 e faça o backup**, como nos passos 1 e 2 acima. Quem vem da 1.x pode subir direto a 2.1, seguindo todos os passos acima.
2. **Troque os dados provisórios da empresa** em `packages/config/src/legal.ts` (razão social, CNPJ, contato de privacidade, foro, hospedagem e prazo de eliminação das cópias de segurança) e passe os textos por revisão jurídica. `bun run --cwd packages/config legal:check` falha enquanto algo estiver pendente.
3. **Suba a imagem da 2.1**, que leva API e web juntos: os formulários públicos passam a exigir o consentimento que só as telas novas enviam. Uma aba aberta com a versão antiga precisa ser recarregada.
4. **Confira o envio de um anexo** na ficha de um paciente de teste. O navegador envia direto ao storage, então o bucket precisa aceitar `PUT` da origem do app (CORS).

O que muda nos números: pacientes que já estavam desativados saem do “a receber”. O que foi recebido e o repasse não mudam.

## Desenvolvimento sem Docker

Requer Bun 1.2+, Node 22.12+/24 (o `mise.toml` fixa o Node 24; rode `mise install`) e Docker. Suba a infra de dev (`dev-compose.yml`):

```bash
bun run infra:up      # infra:down para parar, infra:reset para apagar volumes
cp .env.example .env
bun install
bun run dev
```

No `.env` local, `MINISTACK_ENDPOINT` seleciona o emulador e usa as credenciais `MINISTACK_*`; sem essa variável, a API usa a configuração `R2_*` do Cloudflare. O Compose de produção não recebe variáveis `MINISTACK_*`.

| Serviço | URL | Uso |
| --- | --- | --- |
| PostgreSQL | `postgresql://clinicare:clinicare@localhost:5432/clinicare` | banco (`DATABASE_URL`) |
| ministack | http://localhost:4566 | emulador AWS/S3 local (buckets `clinicare-dev` e `clinicare-test`, credenciais locais `test`/`test`) |

O `dev-compose.yml` cria os dois buckets isolados. Para validar upload/download, URLs pré-assinadas e hash pelo cliente S3 usando o bucket de teste, rode `bun run --cwd apps/api test:ministack`. Esse teste exercita o MiniStack local e não declara validação contra uma conta Cloudflare.

Portas do host configuráveis com `POSTGRES_PORT` e `MINISTACK_PORT`. O `docker-compose.yml` (produção) também usa a 5432; não suba os dois ao mesmo tempo.

Web (Vite): http://localhost:5173 (configurado por `WEB_PORT`; o `routeTree.gen.ts` é gerado pelo plugin do router e deve ser versionado; novos componentes shadcn: `bunx shadcn@latest add <nome>` em `apps/web`); API: http://localhost:3000/api/health (configurada por `API_PORT`). No Compose de produção o contêiner tem duas portas internas: `WEB_PORT` (front, padrão `5173`) e `API_PORT` (API, padrão `3000`, não publicada). O front repassa `/api` e `/public` para a API, e `APP_PORT` (padrão `5173`) é a porta externa, publicada no host, que bate na `WEB_PORT`.

## Limpeza de arquivos no storage

O que sobra no storage (envio de anexo abandonado, cópia de PDF sem documento, exclusão que o storage recusou) fica na tabela `document_cleanup_jobs`. A própria API processa a fila, sem cron: a primeira rodada 30 s depois de subir e as seguintes a cada 15 minutos, sem sobrepor rodadas. Várias instâncias podem rodar juntas, porque cada trabalho é reservado por um só `update`. A falha numa clínica não para as outras, e o log `document_cleanup.round_failed` traz só as contagens; a mensagem de cada falha fica em `last_error`, na própria linha, que é tentada de novo.

Na primeira subida com esta rotina, a fila acumulada é processada de uma vez, dez objetos por vez.

## Estrutura do monorepo

Monorepo com [Bun workspaces](https://bun.sh/docs/install/workspaces) + [Turborepo](https://turbo.build) (`turbo.json`):

- `apps/web` – `@clinicare/web` (React + Vite + TanStack Router/Query): o app, com login, cadastro e painel
- `apps/landing` – `@clinicare/landing` (Astro, site estático): landing pública em domínio próprio. Dev: `bun run dev:landing` (http://localhost:4321, `LANDING_PORT`). Os botões apontam para o app via `PUBLIC_APP_URL` e o canonical usa `PUBLIC_SITE_URL`, ambos lidos em build. Deploy: `bun run build:landing` gera HTML estático em `apps/landing/dist` (diretório de publicação no Coolify/Cloudflare Pages, sem Docker); o app roda em outro subdomínio
- `apps/api` – `@clinicare/api` (Hono), depende de `@clinicare/db`
- `apps/admin` – `@clinicare/admin` (Hono + React/Vite): painel administrativo da plataforma, privado e separado do app comercial (ADR 0008 e 0009). Veja "Painel administrativo" abaixo
- `packages/db` – `@clinicare/db` (schema relacional Drizzle e migrations PostgreSQL)

Os scripts da raiz (`dev`, `build`, `typecheck`, `test`) rodam via `turbo run`, com cache e ordem por dependência. Para um único pacote: `bunx turbo run build --filter=@clinicare/api`.

## Painel administrativo

App à parte para a operação da plataforma: lista as clínicas, aplica, pausa e cancela planos, decide as solicitações de plano feitas pelas clínicas, mostra quantos arquivos e quanto espaço cada uma usa no storage, define preço e disponibilidade do catálogo, bloqueia ou desbloqueia clínicas, cria clínicas com o primeiro administrador e redefine a senha de administradores de clínica (senha provisória mostrada uma única vez). Quando um plano pago passa a valer, a clínica é avisada por e-mail. Não mostra dados de pacientes (do storage, só os totais, medidos pela API a cada 6 horas; o painel não recebe credencial dele) e não faz parte da imagem Docker comercial.

```bash
# crie sua conta (a senha é pedida no terminal, mínimo de 12 caracteres)
bun run platform-admin create --name "Seu Nome" --email voce@exemplo.com
bun run dev:admin     # ou `bun run dev`, que sobe tudo
```

Em desenvolvimento a interface fica em http://127.0.0.1:5174 (`ADMIN_WEB_PORT`) e o servidor em http://127.0.0.1:3100 (`ADMIN_API_PORT`). Outros comandos: `platform-admin list`, `set-password --email`, `deactivate --email` e `reactivate --email`. A senha nunca vai na linha de comando: é digitada no terminal ou lida da entrada padrão.

Em produção, `bun run build:admin` gera `apps/admin/dist` (interface) e `apps/admin/dist-server` (servidor); rode `NODE_ENV=production bun apps/admin/dist-server/index.js` com `DATABASE_URL` definido. O mesmo processo entrega a interface e a API em `ADMIN_API_PORT`, escutando só em `127.0.0.1` (`ADMIN_HOST`): acesse por túnel privado (SSH, Tailscale, Cloudflare Access) e não publique essa porta. Se o túnel entregar o painel em outro endereço, informe-o em `ADMIN_TRUSTED_ORIGINS`; o cookie de sessão exige HTTPS em produção, salvo `ADMIN_COOKIE_SECURE=false`. As migrations continuam sendo aplicadas pela API comercial: ao atualizar, suba a API antes do painel. Para o aviso de plano ativo, o servidor do painel usa `RESEND_API_KEY`, `EMAIL_FROM` e `PUBLIC_APP_URL` (link do botão); sem eles o plano é aplicado do mesmo jeito e o painel informa que o e-mail não saiu.

## Verificações

```bash
bun run typecheck
bun run test:api
bun run test:web
bun run build
```

Os testes unitários são locais, mas os da API precisam do LibreOffice (`libreoffice-writer`) para converter DOCX em PDF. A suíte de integração da API usa PostgreSQL real com `DATABASE_URL` (as migrations são aplicadas pelos próprios testes) e tenants isolados, além do storage quando `MINISTACK_*` estiver definido. `bun run test:api:integration` roda todos os arquivos `*.integration.test.ts`; para alguns deles, passe `TEST_FILES="src/quotes.integration.test.ts src/crm.integration.test.ts"`. Use um banco só para testes. `bun run test:smoke` é um atalho para a mesma suíte. `bun run build` gera artefatos; `docker compose build app` valida a imagem multi-stage de produção.

### O que roda onde

O CI (`.github/workflows/ci.yml`) roda em pull requests, em cada push para `main` e à mão (aba Actions, “Run workflow”). Ele não usa segredos, não faz deploy e não toca em produção. Usa o Bun do campo `packageManager`, o mesmo da imagem de produção (`Dockerfile`), o Node do `mise.toml`, o relógio em UTC e nenhum `.env`.

| Job | O que roda | Serviços |
| --- | --- | --- |
| Tipos, textos legais, unitários e builds | `typecheck`, `legal:check`, testes unitários dos apps e pacotes (menos a web) e `build` | LibreOffice |
| Testes da web | `bun run --cwd apps/web test` (os testes simulam o navegador em `America/Fortaleza`) | nenhum |
| Integração da API, em 3 partes | todos os `apps/api/src/*.integration.test.ts`, divididos entre as partes | PostgreSQL 18, MiniStack 1.5.0 e LibreOffice |
| Integração do banco, do painel e do storage | `test:integration` e `test:namespace-integration` de `packages/db`, `test:integration` do painel e `test:ministack` | PostgreSQL 18 e MiniStack 1.5.0 |

Ficam fora do CI, por exigirem contas reais: `test:r2` (Cloudflare R2) e `test:email-integration` (Resend). A imagem de produção também não é construída no CI.
