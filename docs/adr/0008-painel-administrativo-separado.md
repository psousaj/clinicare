# Painel administrativo separado da aplicação comercial

- **Status:** Aceito; implementado em `apps/admin` conforme o ADR 0009.
- **Data:** 2026-11-25.

A gestão administrativa da plataforma será realizada por um painel em outro app, separado de `apps/web`. Seu código, telas e rotas não devem compor o artefato de build da aplicação comercial. Ocultar menus ou rotas no frontend comercial não atende a essa separação.

O painel será acessado por meio de um túnel privado, sem disponibilização pública direta. Sua implementação, funcionalidades, autenticação e infraestrutura serão especificadas em trabalho futuro; este recorte apenas registra sua existência e a separação dos artefatos. O túnel não implica acesso administrativo concedido aos usuários da aplicação comercial.

Emenda (2026-12-21): o painel roda como app próprio no Coolify, publicado só em `127.0.0.1:3008` no host e alcançado por Cloudflare Tunnel com Cloudflare Access/WARP, em vez de túnel privado direto; ver o [ADR 0009](0009-painel-administrativo-contas-e-solicitacoes.md). Continua sem disponibilização pública direta e fora da imagem comercial.
