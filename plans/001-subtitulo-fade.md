# 001 — Simplificar a entrada do subtítulo

- **Status**: IMPLEMENTED — verified, uncommitted
- **Commit**: `61d95c5`
- **Severity**: LOW
- **Category**: Easing & duration; purpose & frequency
- **Estimated scope**: 1 arquivo, `apps/landing/src/components/Hero.astro`

## Problem

Em `apps/landing/src/components/Hero.astro:14`, o subtítulo explicativo
herda uma entrada de 520ms, deslocamento de 10px e atraso de 70ms:

```astro
<p class="lead rise" style="--i:1">Menos tempo organizando, mais tempo cuidando. Reúna agenda, pacientes e documentos em um só lugar.</p>
```

As regras herdadas estão em `apps/landing/src/styles/global.css:84–86`:

```css
@keyframes rise { from { opacity: 0; transform: translateY(10px); } to { opacity: 1; transform: none; } }
.rise { animation: rise 520ms var(--ease-out) both; animation-delay: calc(var(--i, 0) * 70ms); }
```

É uma superfície de aquisição, de exposição ocasional ou primeira visita.
O propósito é **Preventing a jarring change**, não decorar nem atrasar a
mensagem. O texto completo deve existir desde o HTML inicial.

## Target

Trocar apenas o movimento do subtítulo por uma entrada única de opacidade,
sem atraso, sem mudança de posição e sem cursor/typewriter:

```astro
<p class="lead subtitle">Menos tempo organizando, mais tempo cuidando. Reúna agenda, pacientes e documentos em um só lugar.</p>
```

Adicionar ao `<style>` local de `Hero.astro`:

```css
@keyframes subtitle-fade {
  from { opacity: 0; }
  to { opacity: 1; }
}
.subtitle { animation: subtitle-fade 200ms var(--ease-out) both; }
@media (prefers-reduced-motion: reduce) {
  .subtitle { animation-duration: 100ms; }
}
```

## Repo conventions to follow

- Astro estático, CSS local aos componentes, sem dependência de animação.
- Reutilizar `--ease-out`, definido em `apps/landing/src/styles/global.css:12`
  como `cubic-bezier(0.23, 1, 0.32, 1)`.
- A entrada única no carregamento é predeterminada; CSS keyframes é adequado
  aqui, mas não deve ser copiado para o FAQ interativo.
- O worktree já contém correções responsivas e copy não commitadas. Os
  trechos deste plano descrevem esse worktree, não somente o commit-base.

## Steps

1. Conferir o trecho atual do subtítulo; preservar a copy integral.
2. Remover `rise` e `style="--i:1"` somente desse parágrafo; adicionar `subtitle`.
3. Adicionar as regras locais acima. Não alterar `.rise` global.
4. Confirmar que nenhum script divide, substitui ou anuncia caracteres.

## Boundaries

- Não modificar título, CTA, nota de preço, links ou layout.
- Não instalar bibliotecas, adicionar observers ou alterar outros componentes.
- Não reverter as mudanças responsivas/copy já presentes.
- Se os trechos não corresponderem ao código atual, parar e relatar a
  divergência antes de adaptar o plano.

## Verification

- **Mechanical**, da raiz:
  - `bun run --cwd apps/landing typecheck`: zero erros.
  - `bun run --cwd apps/landing build`: build estático aprovado.
  - `git diff --check`: sem erros.
- **Feel check**: iniciar `bun run --cwd apps/landing dev`, recarregar em
  320, 390 e 1440px. O subtítulo deve ficar completo e imóvel, com fade de
  200ms e delay de 0ms. CTA e links devem permanecer utilizáveis.
- No painel Animations, usar velocidade de 20% e confirmar que só a
  opacidade desse parágrafo muda.
- Emular `prefers-reduced-motion: reduce`: fade de 100ms, sem deslocamento.
- Desabilitar CSS: texto completo continua disponível.
- **Done when**: leitura sem digitação, sem deslocamento e sem regressão
  responsiva; verificações aprovadas. A qualidade do fade exige inspeção visual.

## Verificação da implementação

- Integrado ao primary, sem commit, sobre HEAD `61d95c58397d9d1e5ecb0f041a1a8763a6764033`.
- Fade de 200ms/100ms, delay zero, texto integral e ausência de transform
  verificados no build em Chromium 159.0.8154.6 e Firefox 159.0.
- Standards+motion e Spec CLEAN, reportados pela sessão principal.
- Comando de reprodução e limites da evidência em [README](README.md#verificação-registrada).
  Não representa certificação humana de feel; DONE depende de commit verificado.
