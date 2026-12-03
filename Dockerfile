FROM oven/bun:1.2 AS dependencies
WORKDIR /app
COPY package.json bun.lock ./
COPY apps/api/package.json ./apps/api/package.json
COPY apps/web/package.json ./apps/web/package.json
COPY apps/landing/package.json ./apps/landing/package.json
# Só o manifesto, para o lockfile fechar: o painel administrativo não entra nesta imagem (ADR 0008).
COPY apps/admin/package.json ./apps/admin/package.json
COPY packages/config/package.json ./packages/config/package.json
COPY packages/db/package.json ./packages/db/package.json
RUN bun install --frozen-lockfile

FROM dependencies AS build
COPY . .
RUN bun run build:web
# O bundler embute `process.env.NODE_ENV` em tempo de build: sem isso o binário de produção
# sai com cookies seguros desligados e sem o servidor do front.
RUN NODE_ENV=production bun run build:api
RUN bun build apps/api/dist/index.js --compile --minify --outfile /app/clinicare-api
RUN bun build apps/api/dist/manage.js --compile --minify --outfile /app/clinicare-manage

FROM debian:bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production API_PORT=3000 WEB_PORT=5173 MIGRATIONS_FOLDER=/app/apps/api/drizzle
# Conversão DOCX->PDF sob demanda via LibreOffice headless + fontes
# metricamente compatíveis com o Word (Calibri/Cambria não andam no layout).
RUN apt-get update && apt-get install -y --no-install-recommends libreoffice-writer curl fonts-crosextra-carlito fonts-crosextra-caladea fonts-liberation && rm -rf /var/lib/apt/lists/*
# Usuário sem privilégios, sem shell nem home persistente; HOME aponta para /tmp
# (o LibreOffice grava ali seus caches, então o rootfs pode ficar somente leitura).
RUN useradd --system --uid 10001 --user-group --no-create-home --shell /usr/sbin/nologin clinicare
ENV HOME=/tmp
COPY --from=build /app/apps/web/dist ./apps/web/dist
COPY --from=build /app/packages/db/drizzle ./apps/api/drizzle
COPY --from=build /app/clinicare-api /usr/local/bin/clinicare-api
COPY --from=build /app/clinicare-manage /usr/local/bin/clinicare-manage
# CLI administrativo direto no PATH: `manage tenant list` dentro do container.
COPY --from=build /app/docker/manage /usr/local/bin/manage
RUN chmod +x /usr/local/bin/clinicare-api /usr/local/bin/clinicare-manage /usr/local/bin/manage
USER 10001:10001
# Só o front (WEB_PORT) é exposto; a API (API_PORT) fica interna ao contêiner.
EXPOSE ${WEB_PORT}
HEALTHCHECK --interval=30s --timeout=10s --start-period=120s --retries=3 \
  CMD curl -fsS "http://127.0.0.1:${WEB_PORT}/api/health" >/dev/null || exit 1
CMD ["/usr/local/bin/clinicare-api"]
