# 003 — Apresentar os avisos do hero uma única vez

- **Status**: IMPLEMENTED — verified, uncommitted
- **Commit**: `61d95c5`
- **Severity**: LOW
- **Category**: Missed opportunities; purpose & frequency
- **Estimated scope**: 1 arquivo, `apps/landing/src/components/Hero.astro`

## Problem

Em `apps/landing/src/components/Hero.astro:22`, agenda e dois avisos herdam
a mesma animação de entrada do contêiner:

```astro
<div class="preview rise" style="--i:2" aria-hidden="true">
```

Os avisos em `Hero.astro:35` e `Hero.astro:39` começam assim:

```astro
<div class="toast signed">
<div class="toast anamnese">
```

A classe global `.rise`, em `apps/landing/src/styles/global.css:86`,
anima 520ms com atraso baseado em `--i`. No celular, a composição pode estar
fora da primeira viewport e ter terminado sua entrada antes de ser vista.

O propósito é **Explanation**: mostrar agenda seguida de informações de
documentos. A frequência estimada é primeira exposição à composição durante
uma visita, não uma notificação operacional. Não simular eventos reais,
atualização ao vivo ou novas assinaturas.

## Target

- Agenda estática e disponível desde o HTML inicial.
- Os dois avisos entram uma vez por carregamento, quando estiverem visíveis.
- Opacidade somente: 0 → 1 em 200ms, `var(--ease-out)`.
- Se os dois entrarem juntos na viewport, ordem visual: anamnese primeiro,
  contrato depois, com stagger de 60ms. Terminar em até 260ms.
- Se só um estiver visível, animar apenas ele, sem atraso. O outro entra
  posteriormente, quando visível, também sem atraso.
- Movimento reduzido: 100ms, delay de 0ms para ambos, sem posição ou escala.
- Sem JS/IntersectionObserver: todos os avisos imediatamente visíveis.
- Sem loops, replay ao rolar, som, anúncio assistivo ou bloqueio do CTA.

## Repo conventions to follow

- Astro com CSS local e `<script>` leve; nenhuma dependência nova.
- Reutilizar `--ease-out`, valor
  `cubic-bezier(0.23, 1, 0.32, 1)`, em
  `apps/landing/src/styles/global.css:12`.
- Preservar a geometria de `Hero.astro:65–82`: avisos absolutos em telas
  maiores, no fluxo normal em até 479px; não animar propriedades de layout.
- A composição tem `aria-hidden="true"` por ser ilustração. Preservar.
- O worktree já contém copy e correções responsivas não commitadas.

## Steps

1. Remover `rise` e `style="--i:2"` apenas do contêiner `.preview`.
   Não alterar as animações do título, CTA ou nota. O plano 001 altera
   separadamente o subtítulo; preservar essa alteração se já aplicada.
2. Adicionar um hook exclusivo à composição e hooks para os dois avisos.
   Não mudar a ordem DOM ou as posições atuais.
3. Por padrão, `.toast` deve ter `opacity: 1`, sem depender de JS.
   Adicionar regras locais para estados `data-motion-pending`,
   `data-motion-ready` e `data-motion-stagger`:
   - Pending: `opacity: 0`, sem transição.
   - Ready: `opacity: 1; transition: opacity 200ms var(--ease-out)`.
   - Ready com stagger: `transition-delay: 60ms`.
   - Reduced motion: duração de 100ms, delay de 0ms.
   Usar transições, não keyframes. Sem transform, blur ou animação de sombra.
4. No script, usar um único `IntersectionObserver` para os dois avisos,
   com `threshold: 0` e `rootMargin: '0px'`. Requerer `isIntersecting`
   e retângulo de interseção com área positiva.
5. Preparar o observer antes de ocultar qualquer aviso:
   - Avisos que já estiverem visíveis quando o script inicializar permanecem
     visíveis, são marcados concluídos e não devem piscar ou sumir para
     iniciar uma animação. Esse fallback evita flash em scripts tardios.
   - Somente os avisos ainda fora da viewport recebem pending e observação.
   - Falha de preparação deve limpar pending e revelar todos imediatamente.
   - Não exigir JS precoce para esconder conteúdo visível no primeiro paint.
6. Na callback, reunir os avisos elegíveis desse lote, na ordem anamnese →
   contrato. Para dois elegíveis, aplicar stagger só ao contrato; para um,
   sem stagger. Trocar pending por ready e chamar `unobserve` imediatamente.
   Não esperar `transitionend` para marcar concluído. Não reaplicar pending.
7. Tratar mudanças de preferência durante a sessão com media query CSS:
   nada de delays ou movimento herdados quando a redução for ativada.
   Se o documento já estiver `hidden` na inicialização, deixar os avisos
   visíveis e não preparar animação para depois.

## Boundaries

- Não tocar em agenda semanal, FAQ, copy, dados dos pacientes ou links.
- Não refazer o responsivo, mover avisos no DOM ou adicionar carrossel.
- Não instalar bibliotecas, usar timers de encenação nem criar notificações.
- Não adicionar listeners de scroll ou loops requestAnimationFrame.
- O fallback estático em scripts tardios é deliberado: conteúdo legível
  vale mais do que garantir uma animação em todo carregamento.
- Se a estrutura divergir dos trechos acima, parar e relatar antes de adaptar.

## Verification

- **Mechanical**, da raiz:
  - `bun run --cwd apps/landing typecheck`: zero erros.
  - `bun run --cwd apps/landing build`: aprovado.
  - `git diff --check`: sem erros.
- **Browser** com `bun run --cwd apps/landing dev`:
  - Em 320 e 390px, iniciar no topo; avisos abaixo da dobra só entram ao
    ficar visíveis, sem desaparecer depois.
  - Em 1440px, agenda nunca se desloca ou desaparece. Avisos já visíveis
    quando o script iniciar não devem ser ocultados para encenar entrada.
  - Rolar para baixo, para cima e voltar: nenhum replay.
  - Para dois avisos que entrem juntos: 200ms por fade e 60ms de intervalo;
    para entrada separada: delay de 0ms.
  - Redução de movimento: 100ms, sem stagger; mudar a preferência durante
    o fade não pode deixar conteúdo transparente.
  - Sem JS e sem IntersectionObserver: avisos visíveis, layout idêntico.
  - Slow CPU/rede: nenhum flash visível → invisível → visível.
  - Conferir largura da página e clipping em 320, 360, 390, 480, 640, 860,
    960 e 1440px; nenhum overflow novo.
- **Feel check**: painel Animations a 20%, conferir só opacidade, leitura
  da copy sem competição, e nenhuma sensação de evento real sendo disparado.
- **Done when**: condições acima passam; registrar se a sequência ajuda
  a explicação. Se competir com leitura, relatar para revisão, não adicionar
  outros efeitos para tentar compensar.

## Verificação da implementação

- Integrado ao primary, sem commit, sobre HEAD `61d95c58397d9d1e5ecb0f041a1a8763a6764033`.
- Chromium 159.0.8154.6 e Firefox 159.0: fade real, observação única, entrada
  conjunta com 60ms de stagger, entradas separadas sem delay, redução para 100ms
  sem stagger e nenhum replay verificados. Avisos inicialmente visíveis,
  JS/observer ausentes, falha parcial e scripts tardios preservam o fallback estático.
- Standards+motion e Spec CLEAN, reportados pela sessão principal.
- Comando de reprodução e limites da evidência em [README](README.md#verificação-registrada).
  Não representa certificação humana de feel; DONE depende de commit verificado.
