# Painel administrativo (ADR 0008/0009) como app próprio no Coolify, ao lado do Clínicare.
# Contexto de build: a RAIZ do repositório (Coolify: base `/`, dockerfile_location `/apps/admin/Dockerfile`).
#   docker build -f apps/admin/Dockerfile -t clinicare-admin .
# O contexto é filtrado por `apps/admin/Dockerfile.dockerignore`, que tem precedência sobre o `.dockerignore`
# da raiz (este exclui o painel da imagem comercial).
#
# Publicação: só em 127.0.0.1:3008 no host (porta do contêiner: 3000); o acesso público é exclusivamente
# pelo Cloudflare Tunnel, com Cloudflare Access exigindo WARP. O painel não é exposto em interface pública.
#
# Variáveis: obrigatórias DATABASE_URL e BETTER_AUTH_SECRET; opcionais ADMIN_TRUSTED_ORIGINS (origem pública
# do painel, ex.: https://clinicare-admin.pinheirodev.com.br, necessária atrás do túnel), ADMIN_COOKIE_SECURE,
# RESEND_API_KEY, EMAIL_FROM, PUBLIC_APP_URL, BETTER_AUTH_URL, BETTER_AUTH_TRUSTED_ORIGINS, LOG_LEVEL.
#
# Contas de administrador da plataforma (dentro do contêiner em execução; a senha é pedida sem eco):
#   docker exec -it <container> manage create --name "Nome" --email a@b.c
#   docker exec -it <container> manage list
#   docker exec -it <container> manage set-password --email a@b.c
#   docker exec -it <container> manage deactivate --email a@b.c
#   docker exec -it <container> manage reactivate --email a@b.c
# A senha nunca é aceita como argumento nem como variável de ambiente.
FROM oven/bun:1.4.5 AS dependencies
WORKDIR /app
COPY package.json bun.lock ./
COPY apps/api/package.json ./apps/api/package.json
COPY apps/web/package.json ./apps/web/package.json
COPY apps/landing/package.json ./apps/landing/package.json
COPY apps/admin/package.json ./apps/admin/package.json
COPY packages/config/package.json ./packages/config/package.json
COPY packages/db/package.json ./packages/db/package.json
RUN bun install --frozen-lockfile

FROM dependencies AS build
COPY . .
WORKDIR /app/apps/admin
ENV NODE_ENV=production
# Servidor único e autossuficiente (server/entry.mjs) + interface (client/); roda o tsc antes.
RUN bun run build:manyforge
# CLI de contas num arquivo único, sem node_modules no runtime.
RUN bun build server/manage.ts --target=bun --outfile /app/manage.mjs

FROM oven/bun:1.4.5-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production PORT=3000 HOST=0.0.0.0
# Usuário sem privilégios, sem shell nem home persistente (rootfs pode ficar somente leitura).
RUN groupadd --system --gid 10001 clinicare \
  && useradd --system --uid 10001 --gid 10001 --no-create-home --shell /usr/sbin/nologin clinicare \
  && printf '#!/bin/sh\nexec bun --no-install /app/manage.mjs "$@"\n' > /usr/local/bin/manage \
  && chmod 755 /usr/local/bin/manage
ENV HOME=/tmp
COPY --from=build --chown=0:0 /app/apps/admin/dist-manyforge/ ./
COPY --from=build --chown=0:0 /app/manage.mjs ./manage.mjs
USER 10001:10001
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=10s --start-period=20s --retries=3 \
  CMD ["bun", "-e", "fetch('http://127.0.0.1:3000/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["bun", "--no-install", "server/entry.mjs"]
