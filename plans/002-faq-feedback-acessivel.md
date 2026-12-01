# 002 — Refinar o feedback do FAQ sem atrasar o teclado

- **Status**: IMPLEMENTED — verified, uncommitted
- **Commit**: `61d95c5`
- **Severity**: MEDIUM
- **Category**: Accessibility; interruptibility; missed opportunities
- **Estimated scope**: 1 arquivo, `apps/landing/src/components/Faq.astro`

## Problem

Em `apps/landing/src/components/Faq.astro:10–13`:

```astro
<details>
  <summary>{item.q}<span aria-hidden="true">+</span></summary>
  <p class="muted">{item.a}</p>
</details>
```

Em `apps/landing/src/components/Faq.astro:26–28`:

```css
summary span { color: var(--green); font-size: 1.375rem; line-height: 1; transition: transform 200ms var(--ease-out); }
details[open] summary span { transform: rotate(45deg); }
details p { max-width: 36rem; margin-top: 12px; line-height: 1.6; }
```

A rotação não trata movimento reduzido e ocorre também por teclado.
A resposta surge instantaneamente. O propósito de uma entrada leve é
**State indication**, com frequência ocasional. Não é uma animação de altura:
o espaço ocupado continuará a abrir e fechar imediatamente.

## Target

- Preservar `<details>/<summary>`, comportamento nativo, foco e múltiplas
  perguntas abertas. Não implementar um accordion substituto.
- Clique/toque: resposta entra apenas por `opacity: 0 → 1`, 160ms,
  `var(--ease-out)`, sem atraso. Fechamento imediato.
- Teclado e ativação assistiva sem origem de ponteiro comprovada:
  abertura/fechamento e símbolo imediatos, sem fade nem rotação.
- Movimento reduzido: resposta com fade de 100ms por ponteiro; símbolo muda
  instantaneamente, sem rotação. Teclado continua imediato.
- Sem hover adicional, animação de altura, translate, springs ou keyframes.

## Repo conventions to follow

- Reutilizar `--ease-out: cubic-bezier(0.23, 1, 0.32, 1)` de
  `apps/landing/src/styles/global.css:12`; não criar outro token.
- As transições do símbolo já usam esse token. Torná-las condicionais à
  origem de ponteiro, em vez de mudar o sistema global de movimento.
- Astro suporta `<script>` local com TypeScript. Usar DOM nativo, sem React
  nem biblioteca de componentes.
- O worktree inclui correções de mobile/copy não commitadas; preservá-las.

## Steps

1. Adicionar um hook exclusivo ao FAQ, por exemplo `data-motion-faq` no
   `<section>`. O script deve consultar apenas seus próprios summaries.
2. Em `click`, antes da ação padrão nativa:
   - Se `event.isTrusted && event.detail > 0`, registrar no `<details>`
     `data-motion-input="pointer"`.
   - Caso contrário, remover esse atributo.
   - Não chamar `preventDefault`, não alternar `open` manualmente e não
     implementar handlers que simulem Enter/Space.
   - Em `keydown` no summary, remover o atributo antes da ação nativa.
   - Não inferir ponteiro apenas de `:focus-visible` ou de um clique anterior.
3. Manter a aparência atual do símbolo por padrão, mas com `transition: none`.
   Aplicar `transition: transform 200ms var(--ease-out)` apenas a
   `details[data-motion-input="pointer"] summary span` em
   `prefers-reduced-motion: no-preference`. A rotação aberta continua 45deg.
   Sem JS, a mudança de símbolo deve continuar funcional e imediata.
4. Implementar o fade como melhoria progressiva com o pseudo-elemento
   nativo `::details-content`, protegido por
   `@supports selector(details::details-content)`. Não simular altura:

   ```css
   @supports selector(details::details-content) {
     details::details-content { opacity: 0; transition: none; }
     details[open]::details-content { opacity: 1; }
     details[data-motion-input="pointer"][open]::details-content {
       transition: opacity 160ms var(--ease-out);
     }
     @starting-style {
       details[data-motion-input="pointer"][open]::details-content {
         opacity: 0;
       }
     }
     @media (prefers-reduced-motion: reduce) {
       details[data-motion-input="pointer"][open]::details-content {
         transition-duration: 100ms;
       }
     }
   }
   ```

   Manter o mecanismo nativo de ocultação do conteúdo fechado. Navegadores
   sem suporte ficam com a abertura instantânea; não adicionar polyfill.
   Confirmar em navegador real que a entrada acontece: suporte ao seletor,
   por si só, não prova o fade. Se falhar, relatar a limitação em vez de
   trocar por keyframes ou atrasar o conteúdo.
5. Para o símbolo em movimento reduzido, usar troca estática de `+` para
   `−`: substituir seu texto por conteúdo CSS em `span::before`, mantendo
   `aria-hidden="true"`. Por padrão, `content: '+'`; aberto com movimento
   normal, rotacionar esse `+`; no media query de redução, definir
   `transform: none; transition: none` e `content: '−'` no estado aberto.
   A pergunta deve continuar sendo o nome acessível do controle.

## Boundaries

- Não mudar perguntas, respostas, espaçamento, dimensões ou semântica.
- Não usar timers, animações WAAPI/keyframes reiniciadas a cada toggle,
  `aria-live`, foco programático ou exclusividade de abertura.
- Não ocultar permanentemente respostas se CSS/JS não executar.
- Nenhum bloqueio de interação durante transições.
- Não modificar CSS global nem outras seções.
- Se houver divergência nos trechos ou incompatibilidade que impeça o
  comportamento especificado, parar e relatar; não improvisar outra UX.

## Verification

- **Mechanical**, da raiz:
  - `bun run --cwd apps/landing typecheck`: zero erros.
  - `bun run --cwd apps/landing build`: aprovado.
  - `git diff --check`: sem erros.
- **Browser**: abrir a landing com
  `bun run --cwd apps/landing dev`; verificar em Chromium, Firefox e WebKit
  disponíveis. Registrar versões e fallback, sem alegar motores não testados.
- Clique/toque abre com fade de 160ms e fecha imediatamente. Abertura
  reserva a altura imediatamente; não descrever isso como collapse suave.
- Clicar repetidamente: nenhum texto preso transparente, foco perdido,
  atraso acumulado, reopen pendente ou animação duplicada.
- Alternar clique → teclado → clique, incluindo Enter e Space no summary:
  teclado nunca herda a animação do clique anterior.
- Emular movimento reduzido: símbolo estático `+`/`−`; fade de 100ms apenas
  por ponteiro. Sem JS: semântica e abertura imediata preservadas.
- **Feel check**: desacelerar para 20% no painel Animations; só a opacidade
  da resposta e, no modo normal por ponteiro, a rotação do símbolo mudam.
- Conferir 320, 390 e 1440px e respostas longas; sem clipping ou overflow.
- **Done when**: cenários acima passam, com fallback honesto quando necessário.

## Verificação da implementação

- Integrado ao primary, sem commit, sobre HEAD `61d95c58397d9d1e5ecb0f041a1a8763a6764033`.
- Chromium 159.0.8154.6: interpolação real por clique/toque, teclado imediato,
  alternância de origem, toggles rápidos, redução de movimento e ausência de JS
  verificados. Firefox 159.0 passa com abertura instantânea: reconhece o seletor,
  mas não interpola a opacidade. WebKit indisponível por bibliotecas do host ausentes.
- Standards+motion e Spec CLEAN, reportados pela sessão principal.
- Comando de reprodução e limites da evidência em [README](README.md#verificação-registrada).
  Não representa certificação humana de feel; DONE depende de commit verificado.
