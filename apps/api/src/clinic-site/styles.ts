/**
 * CSS do site da clínica. A CSP libera exatamente este texto por hash e proíbe `style=""`, então o que depende dos
 * dados (tamanho do nome, encaixe das fotos) é calculado aqui e entra só como número.
 */
import { SITE_ERROR_COLOR, SITE_THEMES, type SiteTheme, type SiteThemeId } from './themes';

type Size = { width: number; height: number };

// --- Nome do tamanho da parede ----------------------------------------------------------------------------------

/** Largura das letras da Ysabeau Office em peso 700, em milésimos do corpo. O que não está aqui conta como largo. */
const ADVANCES: Record<string, number> = {
  A: 676, B: 593, C: 652, D: 734, E: 579, F: 540, G: 722, H: 764, I: 331, J: 319, K: 647, L: 553, M: 920, N: 774, O: 787, P: 600, Q: 787, R: 680, S: 529, T: 617, U: 733, V: 674, W: 968, X: 639, Y: 637, Z: 613,
  a: 462, b: 549, c: 447, d: 537, e: 463, f: 358, g: 496, h: 545, i: 274, j: 274, k: 492, l: 263, m: 780, n: 535, o: 534, p: 537, q: 538, r: 383, s: 392, t: 384, u: 531, v: 451, w: 730, x: 461, y: 474, z: 424, '&': 697, '-': 381, '.': 250, ',': 250, "'": 250, '’': 250,
};
const SPACE = 0.246;
const wordWidth = (word: string) => [...word.normalize('NFD').replace(/\p{M}/gu, '')]
  .reduce((total, letter) => total + (ADVANCES[letter] ?? (/\d/.test(letter) ? 517 : 1000)) / 1000, 0);

/**
 * Maior corpo, em % da largura da coluna, com que o nome cabe em `maxLines` linhas sem partir palavra. É o que faz
 * "Lumi" e "Instituto de Estética Avançada Vale do Cariri" ocuparem a parede inteira.
 */
export function fitName(name: string, { maxLines, max, min }: { maxLines: number; max: number; min: number }) {
  const words = name.split(/\s+|(?<=-)/).filter(Boolean).map(wordWidth);
  for (let size = max; size > min; size -= 0.5) {
    const column = 96 / size; // folga para a fonte reserva, um pouco mais larga
    let lines = 1;
    let used = 0;
    for (const width of words) {
      if (used && used + SPACE + width > column) { lines += 1; used = width; } else used += (used && SPACE) + width;
    }
    if (lines <= maxLines && Math.max(...words) <= column) return size;
  }
  return min;
}

// --- Fotos encaixadas sem corte ---------------------------------------------------------------------------------

const ratio = ({ width, height }: Size) => Math.min(2.4, Math.max(0.56, width / height));

/**
 * Divide as fotos em linhas de mesma altura, como numa folha de contato: cada uma mantém a proporção e a linha fecha
 * na largura. `target` é a soma de proporções desejada por linha; abaixo de `min` a linha não se estica.
 */
export function photoWidths(photos: Size[], { target, min }: { target: number; min: number }): Array<{ share: number; gaps: number }> {
  const ratios = photos.map(ratio);
  type Plan = { cost: number; rows: number[][] };
  const best: Plan[] = [{ cost: 0, rows: [] }];
  for (let end = 1; end <= ratios.length; end += 1) {
    for (let start = 0; start < end; start += 1) {
      const row = ratios.slice(start, end);
      const cost = best[start]!.cost + Math.log(row.reduce((a, b) => a + b, 0) / target) ** 2;
      if (!best[end] || cost < best[end]!.cost) best[end] = { cost, rows: [...best[start]!.rows, row] };
    }
  }
  return best[ratios.length]!.rows.flatMap((row) => {
    const total = Math.max(min, row.reduce((a, b) => a + b, 0));
    // Para baixo: a soma nunca passa da linha e a última foto não cai para a de baixo.
    return row.map((value) => ({ share: Math.floor(value / total * 99_990) / 1000, gaps: row.length - 1 }));
  });
}

const galleryRules = (photos: Size[], prefix: string, options: { target: number; min: number }) => photoWidths(photos, options)
  .map(({ share, gaps }, index) => `${prefix}.f${index}{width:calc((100% - ${gaps}*var(--vao))*${(share / 100).toFixed(5)})}`).join('');

// --- Folha ------------------------------------------------------------------------------------------------------

export function siteCss({ theme: id, name, cover, gallery, fontUrl }: { theme: SiteThemeId; name: string; cover: Size | null; gallery: Size[]; fontUrl: string }) {
  const theme: SiteTheme = SITE_THEMES[id];
  const narrow = fitName(name, { maxLines: 4, max: 34, min: 8 });
  const wide = fitName(name, { maxLines: 2, max: 20, min: 4.5 });
  const coverRatio = cover ? ratio(cover) : 1;
  // Foto deitada pede mais largura; em pé, menos, para não passar da altura da tela.
  const coverColumn = coverRatio > 1.15 ? 54 : coverRatio > 0.9 ? 44 : 38;

  const css = `
@font-face{font-family:Ysabeau;src:url(${fontUrl}) format("woff2");font-weight:400 700;font-display:swap}
@font-face{font-family:Reserva;src:local("Arial"),local("Roboto"),local("Liberation Sans");font-weight:400;size-adjust:93%;ascent-override:113%;descent-override:31%;line-gap-override:0%}
@font-face{font-family:Reserva;src:local("Arial Bold"),local("Arial-BoldMT"),local("Roboto Bold"),local("Liberation Sans Bold");font-weight:600 700;size-adjust:86%;ascent-override:122%;descent-override:34%;line-gap-override:0%}
:root{color-scheme:light;--parede:${theme.wall};--na-parede:${theme.onWall};--papel:${theme.paper};--fundo:${theme.tint};--tinta:${theme.ink};--suave:${theme.muted};--cor:${theme.accent};--na-cor:${theme.onAccent};--campo:${theme.field};--linha:${theme.line};--erro:${SITE_ERROR_COLOR};--margem:max(20px,env(safe-area-inset-left));--barra:calc(76px + env(safe-area-inset-bottom))}
*,::before,::after{box-sizing:border-box}
html{-webkit-text-size-adjust:100%;text-size-adjust:100%;scroll-padding:24px 0 calc(var(--barra) + 16px)}
body{margin:0;background:var(--papel);color:var(--tinta);font:400 1.1875rem/1.5 Ysabeau,Reserva,sans-serif;overflow-wrap:anywhere;-webkit-font-smoothing:antialiased}
h1,h2,h3,p,ul,dl,dd{margin:0;padding:0}
ul{list-style:none}
img{display:block;max-width:100%}
a{color:var(--cor);text-underline-offset:.2em;text-decoration-thickness:1px}
:focus-visible{outline:3px solid var(--cor);outline-offset:3px}
[tabindex="-1"]:focus{outline:0}
h2{font-size:2.125rem;line-height:1.1;font-weight:600;letter-spacing:-.015em;text-wrap:balance}
.so-leitor{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}

.fachada{display:grid;grid-template-columns:minmax(0,1fr);padding:0 var(--margem)}
.fachada::before{content:"";grid-area:1/1/4/2;margin:0 calc(var(--margem)*-1);background:var(--parede);z-index:-1}
.marca{grid-area:1/1;padding-top:24px;color:var(--na-parede)}
.nome{grid-area:2/1;padding-top:40px;container-type:inline-size;color:var(--na-parede)}
.titulo{grid-area:3/1;padding-top:18px;max-width:34rem;color:var(--na-parede);font-size:1.4375rem;line-height:1.3;text-wrap:pretty}
.vitrine{grid-area:4/1;margin:32px calc(var(--margem)*-1) 0 0}
.descricao{grid-area:5/1;padding-top:28px;max-width:36rem;font-size:1.3125rem;line-height:1.45;text-wrap:pretty}
.acao{grid-area:6/1}
.com-foto .fachada::before{margin-bottom:-42vw}
.vitrine img{width:100%;height:auto;aspect-ratio:${Math.max(0.8, coverRatio).toFixed(4)};object-fit:cover;background:var(--linha)}
.sem-foto .fachada{min-height:min(76svh,40rem);grid-template-rows:auto 1fr auto auto auto auto}
.sem-foto .fachada::before{grid-row:1/7}
.sem-foto .nome{align-self:end}
.sem-foto .descricao{color:var(--na-parede)}
.sem-foto .acao{padding-top:36px}
h1{font-size:max(1.75rem,min(${narrow}cqi,24svh));line-height:${narrow < 14 ? 1.06 : 0.95};font-weight:600;letter-spacing:-.025em;text-wrap:balance;margin-left:-.05em}
.logo{display:inline-block;max-width:100%;padding:10px 14px;background:#fff;vertical-align:top}
.logo img{height:72px;width:auto;max-width:min(280px,100vw - 2*var(--margem) - 28px);object-fit:contain;object-position:left}
.sem-medida img{filter:drop-shadow(0 0 1px #000c) drop-shadow(0 0 1px #0006)}
.logo.dark{background:#1c1a1d}
.logo.mid{background:#757575}
.iniciais{display:inline-grid;place-items:center;min-width:64px;height:64px;padding:0 12px;border:2px solid;border-radius:50%;font-size:1.5rem;font-weight:600;line-height:1}

.botao{display:inline-flex;align-items:center;justify-content:center;gap:10px;min-height:56px;padding:12px 28px;border:2px solid var(--cor);border-radius:28px;background:var(--cor);color:var(--na-cor);font:600 1.25rem/1.2 Ysabeau,Reserva,sans-serif;text-align:center;text-decoration:none;cursor:pointer}
.botao svg{flex:none}
.secundario{background:transparent;color:var(--cor)}
@media (hover:hover){.botao:hover{text-decoration:underline}.procedimentos a:hover{text-decoration-thickness:2px}}

.secao{padding:72px var(--margem) 0}
.procedimentos li{position:relative;display:grid;grid-template-columns:minmax(0,1fr) auto;gap:2px 20px;padding:18px 0;border-bottom:1px solid var(--linha)}
.procedimentos{margin-top:12px}
.procedimentos h3{grid-column:1;font-size:1.3125rem;line-height:1.25;font-weight:600}
.preco{grid-area:1/2;font-size:1.3125rem;line-height:1.25;font-feature-settings:"tnum";white-space:nowrap}
.tempo{grid-column:1;color:var(--suave)}
.procedimentos a{grid-column:2;justify-self:end;scroll-margin:40px}
.procedimentos h3+a{grid-row:1}
.procedimentos a::after{content:"";position:absolute;inset:0}
.procedimentos a:focus-visible{outline:0}
.procedimentos a:focus-visible::after{outline:3px solid var(--cor);outline-offset:-1px}
details .procedimentos{margin:0}
summary{display:flex;align-items:center;min-height:56px;color:var(--cor);font-weight:600;text-decoration:underline;text-underline-offset:.2em;text-decoration-thickness:1px;cursor:pointer;list-style:none}
summary::-webkit-details-marker{display:none}
details[open] summary{display:none}

.fotos{--vao:4px;padding-top:72px}
.fotos ul{display:flex;flex-wrap:wrap;gap:var(--vao)}
.fotos img{width:100%;height:auto;object-fit:cover;background:var(--linha)}
${gallery.map((photo, index) => `.f${index} img{aspect-ratio:${ratio(photo).toFixed(4)}}`).join('')}
${galleryRules(gallery, '', { target: 1.5, min: 0.75 })}

.sobre div{max-width:42rem;margin-top:20px}
.sobre p+p{margin-top:1em}
.sobre p:first-child{font-size:1.4375rem;line-height:1.4}

.contato{display:grid;gap:56px;margin-top:80px;padding:64px var(--margem) 72px;background:var(--fundo)}
.sem-foto .fachada+.contato{margin-top:0}
dl{display:grid;gap:22px;margin-top:22px}
dt{color:var(--suave)}
dd{font-size:1.3125rem;line-height:1.4}
dd a{display:inline-block;padding:9px 0;margin:-6px 0}
.interesse{min-width:0;max-width:36rem;scroll-margin-top:0}
.interesse h2+p{margin-top:10px}
form{display:grid;gap:22px;margin-top:26px}
.campo{display:grid;gap:6px;min-width:0}
label{font-weight:600}
input,select,textarea{width:100%;min-width:0;min-height:54px;padding:12px 14px;border:1px solid var(--campo);border-radius:4px;background:#fff;color:var(--tinta);font:inherit;font-weight:400}
textarea{resize:vertical;min-height:120px}
:is(input,select,textarea):focus-visible{outline-offset:0}
[aria-invalid]{border:2px solid var(--erro)}
.dica{color:var(--suave);font-size:1.0625rem;line-height:1.4}
.erro{color:var(--erro);font-weight:600;line-height:1.35}
.aviso{margin-top:22px;padding:16px 18px;border:2px solid var(--erro);background:#fff}
.aviso p{font-weight:600}
.aviso a{display:inline-block;padding:9px 0;color:var(--erro)}
.aceite label{display:grid;grid-template-columns:26px minmax(0,1fr);gap:14px;padding:4px 0;font-weight:400;line-height:1.4;cursor:pointer}
.aceite input{width:26px;min-height:26px;height:26px;margin:0;accent-color:var(--cor)}
.aceite [aria-invalid]{outline:2px solid var(--erro);outline-offset:2px}
.aceite [aria-invalid]:focus-visible{outline:3px solid var(--cor)}
.robo{display:none}

footer{display:flex;flex-wrap:wrap;justify-content:space-between;gap:6px 32px;padding:28px var(--margem);background:var(--parede);color:var(--na-parede);font-size:1.0625rem}

@media (max-width:899px){
.acao{position:fixed;z-index:2;inset:auto 0 0;padding:10px var(--margem) calc(10px + env(safe-area-inset-bottom))!important;background:var(--papel);border-top:1px solid var(--linha)}
.acao .botao{width:100%;padding-inline:12px}
.com-zap footer{padding-bottom:calc(var(--barra) + 24px)}
.sem-zap :is(.contato,footer){position:relative;z-index:3}
.sem-foto .fachada{padding-bottom:36px}
.sem-foto .fachada::before{margin-bottom:-36px}
}
@media (max-width:899px) and (max-height:300px){.acao{position:static;border:0;margin:0 calc(var(--margem)*-1)}}
@media (min-width:600px){
.com-foto .fachada::before{margin-bottom:-30vw}
.vitrine{margin-left:12vw}
${galleryRules(gallery, '', { target: 2.6, min: 1.5 })}
}
@media (min-width:900px){
:root{--margem:max(48px,(100vw - 84rem)/2)}
html{scroll-padding:32px 0}
h2{font-size:2.75rem}
.fachada{--cor:${theme.wallButton};--na-cor:${theme.onWallButton}}
.marca{padding-top:40px}
.titulo{font-size:1.6875rem;padding-top:24px}
.descricao{color:var(--na-parede);padding-top:16px}
.acao{padding-top:32px}
.com-foto .fachada{grid-template-columns:minmax(0,1fr) ${coverColumn}vw;grid-template-rows:auto 1fr auto auto auto 72px;column-gap:56px;padding-right:0}
.com-foto .fachada::before{grid-area:1/1/6/3;margin:0 0 0 calc(var(--margem)*-1)}
.com-foto .nome{align-self:end;padding-top:56px}
.com-foto .descricao{grid-row:4}
.com-foto .acao{grid-row:5;padding-bottom:48px}
.com-foto h1{font-size:clamp(2.25rem,min(${narrow}cqi,19svh),9.5rem)}
.vitrine{grid-area:1/2/7/3;position:relative;margin:40px 0 0;min-height:clamp(30rem,${(coverColumn / Math.max(0.8, coverRatio)).toFixed(2)}vw,46rem)}
.vitrine img{position:absolute;inset:0;height:100%;aspect-ratio:auto}
.sem-foto .fachada{min-height:min(80svh,46rem);padding-bottom:72px}
.sem-foto .fachada::before{margin-bottom:-72px}
.sem-foto h1{font-size:max(3rem,min(${wide}cqi,22svh))}
.secao{display:grid;grid-template-columns:minmax(0,4fr) minmax(0,8fr);gap:56px;padding-top:112px}
.procedimentos{margin-top:-14px}
.sobre div{margin-top:4px}
.fotos{--vao:12px;padding:112px var(--margem) 0}
${galleryRules(gallery, '', { target: 3.4, min: 2.2 })}
.contato{grid-template-columns:minmax(0,5fr) minmax(0,7fr);margin-top:120px;padding-block:96px}
.interesse:only-child{grid-column:2}
}
@media (forced-colors:active){.fachada::before{border-bottom:1px solid}}
`.replace(/\n+/g, '\n');
  return { css, themeColor: theme.wall };
}
