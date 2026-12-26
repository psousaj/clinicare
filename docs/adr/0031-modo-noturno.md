# Modo noturno

- **Status:** Aceito.
- **Data:** 2026-12-26.

## Contexto

As cores do app estavam escritas à mão em centenas de lugares, em CSS e em classes. Um tema escuro por cima disso seria uma segunda cópia de cada cor, que envelheceria sozinha.

## Decisão

**Tokens.** Toda cor da interface vem de `apps/web/src/theme.css`, com um valor claro e um escuro por nome. A lista e o uso de cada nome estão no topo do arquivo. Não usamos a variante `dark:`: se um tom não serve no escuro, muda o token. O teste `theme-guard.test.ts` recusa cor escrita fora dali e mede o contraste do escuro: 4,5:1 em texto, 3:1 em campo, foco e gráfico.

**Preferência.** Sistema (padrão), Claro ou Escuro, em Configurações e no menu do usuário. Fica no aparelho, em `localStorage`, e não na conta: a mesma pessoa pode querer escuro no celular e claro no balcão. Sem escolha, nada é gravado. As páginas do paciente seguem a mesma regra e, na prática, o sistema dele.

**Sem piscar.** Um script curto dentro do `index.html` aplica a classe `dark` antes da primeira pintura. Um teste confere que ele e `lib/theme.ts` chegam ao mesmo resultado. Hoje o HTML do app sai sem CSP. Se ela for criada, libere este script pelo hash SHA-256, sem `unsafe-inline`.

**O que é sempre claro.** Contrato, recibo, relatório, página de PDF, área de assinatura e prévia do site usam a classe `paper`, que devolve os valores claros ao trecho. A tinta da assinatura não muda, porque a imagem vai para o PDF. Os valores escuros só existem em `@media screen`, então a impressão sai clara. E-mails e o site público da clínica não mudam.

## Consequências

- Cor nova exige escolher um token ou criar um par claro e escuro.
- Tons quase iguais do tema claro foram unidos; a diferença não se nota a olho nu, salvo o âmbar dos avisos, um pouco menos saturado.
- No claro, `muted-foreground` (3,3:1 sobre branco) e `subtle` (4,3:1) continuam abaixo de 4,5:1, como antes. Corrigir muda o tema claro e fica para uma decisão própria.
- Os arquivos em `pending`, no teste, ainda têm cor fixa e ficam com trechos ilegíveis no escuro até serem convertidos.
