# Planos de animação da landing

Animações implementadas, verificadas e integradas ao primary, **ainda sem commit**.
Base de referência: `61d95c5` mais as mudanças de copy e responsividade já
presentes no worktree, preservadas na integração. DONE depende de commit verificado.

| Ordem | Plano | Severidade | Status | Dependências |
|---|---|---|---|---|
| 1 | [002 — Feedback acessível do FAQ](002-faq-feedback-acessivel.md) | MEDIUM | IMPLEMENTED — verified, uncommitted | Nenhuma |
| 2 | [001 — Fade do subtítulo](001-subtitulo-fade.md) | LOW | IMPLEMENTED — verified, uncommitted | Nenhuma |
| 3 | [003 — Sequência dos avisos do hero](003-avisos-hero-sequencia.md) | LOW | IMPLEMENTED — verified, uncommitted | Depois de 001: mesmo arquivo |

## Execução

Executados em worktree isolado na ordem FAQ → subtítulo → avisos. Após
revisões Standards+motion e Spec CLEAN na sessão principal, somente os deltas
de `Faq.astro`, `Hero.astro` e `tests/motion.mjs` foram integrados ao primary.

## Verificação conjunta

- Preservar copy, links e os gráficos responsivos existentes.
- Testar ponteiro, teclado, movimento reduzido, JS desabilitado e toggles
  rápidos do FAQ, conforme cada plano.
- Confirmar suporte e fallback do `::details-content` em navegadores reais.
- Checar 320–1440px e observer sem flash ou replay dos avisos.
- Somente opacidade nas novas entradas; rotação existente do FAQ condicionada
  a ponteiro e ausência de redução de movimento.
- Rodar typecheck, build e diff check descritos nos planos durante a execução,
  não durante a etapa de planejamento.
- Antes de concluir implementação, cumprir as revisões Standards e Spec
  do repositório sobre o diff completo, incluindo os arquivos não rastreados.
- Atualizar os status apenas depois da implementação e verificação efetivas.

## Verificação registrada

Referência: HEAD `61d95c58397d9d1e5ecb0f041a1a8763a6764033` mais o diff
não commitado. A sessão principal reportou Standards+motion e Spec CLEAN,
reexecução independente e inspeção de capturas/geometria em velocidade de 20%.
Evidência de testes e revisão por agentes, sem certificação humana de feel.

No primary, `typecheck` passou com zero erros, warnings ou hints; `build` e
`git diff --check` passaram. O harness `apps/landing/tests/motion.mjs` passou
contra o build servido em `http://localhost:4325`, sem overflow/clipping nas
larguras 320/360/390/480/640/860/960/1440, preservando os hrefs dos CTAs.

- Chromium **159.0.8154.6**: fade real do FAQ, clique/toque, Enter/Space imediatos,
  alternância ponteiro/teclado, toggles rápidos e símbolo reduzido estático.
- Firefox **159.0**: mesmos testes com fallback instantâneo do FAQ; aceitar
  `::details-content` não produziu interpolação. Não foi adicionado polyfill.
- Ambos: subtítulo 200/100ms sem transform/delay; avisos one-shot, stagger
  60ms apenas em lote conjunto, redução 100ms sem stagger, sem replay;
  fallbacks sem JS/observer, documento hidden, falha parcial e scripts tardios.
- WebKit: não testado; o processo não inicia por bibliotecas do host ausentes
  (incluindo GTK4, Graphene, GStreamer, libavif16 e outras listadas pelo Playwright).
- O dev server isolado apresentou overflow de header em 320px já existente
  no snapshot anterior (334px); não ocorre no build de produção verificado.

### Reproduzir o harness

Da raiz do repositório, preparar Playwright fora do repo se necessário:

```sh
npm --prefix /tmp/opencode/landing-motion-tools install --no-audit --no-fund --save-dev playwright
node /tmp/opencode/landing-motion-tools/node_modules/playwright/cli.js install chromium firefox webkit
```

Gerar o build e iniciar um preview dedicado:

```sh
bun run --cwd apps/landing typecheck
bun run --cwd apps/landing build
bun run --cwd apps/landing preview --port 4325
```

Em outro terminal na raiz, comando usado na verificação do primary:

```sh
BASE_URL=http://localhost:4325 \
APP_URL=https://clinicareapp.pinheirodev.com.br \
PLAYWRIGHT_MODULE=/tmp/opencode/landing-motion-tools/node_modules/playwright/index.mjs \
MOTION_RESULTS=/tmp/opencode/landing-motion-primary-results.json \
node apps/landing/tests/motion.mjs
```

`BASE_URL` é o preview local; `APP_URL` é o destino dos CTAs, não o preview.
O valor acima corresponde ao `PUBLIC_APP_URL` efetivamente compilado no primary
(Vite lê o `.env` da raiz). Em outro ambiente, alinhar `APP_URL` ao build, sem
barra final; `src/config.ts` usa `http://localhost:5173` quando não configurado.
O harness tenta os três motores, registra indisponíveis e exige Chromium.
Nenhuma dependência de produção foi adicionada.

## Fora de escopo

Typewriter, cursor piscando, agenda flutuante, pulsação de sessões, hover
de cards não interativos, novas dependências e alterações de cadastro/login.
