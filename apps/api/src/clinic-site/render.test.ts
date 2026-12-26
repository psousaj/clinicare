import { LEGAL_VERSION } from '@clinicare/config/legal';
import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { BASE_URL, COMPLETE, FAILED, IDLE, LONG, MINIMAL, PHOTOS, SENT, hostile } from './fixtures';
import { renderClinicSite, SITE_FONT_URL } from './render';
import { fitName, photoWidths } from './styles';
import { SITE_ERROR_COLOR, SITE_THEME_IDS, SITE_THEMES } from './themes';
import { CLINIC_SITE_HONEYPOT, type ClinicSiteForm, type ClinicSiteView } from './types';

const render = (view: ClinicSiteView, form: ClinicSiteForm | null = IDLE, mode: 'public' | 'preview' = 'public') => renderClinicSite(view, { form, baseUrl: BASE_URL, mode });
const body = (page: string) => page.slice(page.indexOf('<body'));
const styleOf = (page: string) => page.slice(page.indexOf('<style>') + 7, page.indexOf('</style>'));

type Element = { tag: string; attributes: Record<string, string> };
/** Elementos como um parser de verdade os vê, e não como o texto aparenta. */
async function parse(page: string) {
  const elements: Element[] = [];
  await new HTMLRewriter().on('*', { element(element) { elements.push({ tag: element.tagName, attributes: Object.fromEntries(element.attributes) }); } }).transform(new Response(page)).text();
  return elements;
}

const ATTACKS = [
  '<script>alert(1)</script>', '</style><script>alert(1)</script>', '</title><img src=x onerror=alert(1)>', '" onmouseover="alert(1)" x="', "' onfocus='alert(1)' autofocus='",
  'javascript:alert(1)', 'data:text/html,<script>alert(1)</script>', '//evil.example/x', 'https://evil.example/x', '</textarea><script>alert(1)</script>', '&quot;><svg onload=alert(1)>', '\u0000\uD800<b>',
];

describe('escape', () => {
  for (const attack of ATTACKS) {
    for (const mode of ['public', 'preview'] as const) {
      test(`${JSON.stringify(attack)} em todos os campos (${mode})`, async () => {
        const { view, form } = hostile(attack);
        // WhatsApp e Instagram válidos numa segunda página, para exercitar os links montados com o texto hostil.
        for (const candidate of [view, { ...view, whatsapp: '5588999990000', instagram: 'aurora' }]) {
          const { html: page } = render(candidate, form, mode);
          const elements = await parse(page);
          const tags = new Set(elements.map(({ tag }) => tag));
          for (const forbidden of ['script', 'iframe', 'b', 'object', 'base']) expect(tags.has(forbidden)).toBe(false);
          expect(page.match(/<\/style>/g)).toHaveLength(1);
          for (const { tag, attributes } of elements) {
            for (const [name, value] of Object.entries(attributes)) {
              expect(name).not.toMatch(/^on|^style$|^srcdoc$|^autofocus$/);
              if (name === 'src') expect(value).toMatch(/^\/(?!\/)/);
              if (name === 'action') expect(value).toMatch(/^\/c\/[^/"<>]+#contato$/);
              if (name === 'href' && tag === 'a') expect(value).toMatch(/^(#c-|#contato$|\/privacidade\?clinica=[^\/"<>]+$|https:\/\/(wa\.me\/5588999990000\?text=|www\.google\.com\/maps\/search\/\?api=1&|www\.instagram\.com\/aurora\/$))/);
              if (name === 'href' && tag === 'link') expect(value.startsWith('/') || value.startsWith(`${BASE_URL}/c/`)).toBe(true);
            }
          }
        }
      });
    }
  }

  test('o texto hostil continua legível como texto', () => {
    const { html: page } = render({ ...COMPLETE, clinicName: 'Bela & Cia <3 "Pele"' });
    expect(page).toContain('<h1>Bela &amp; Cia &lt;3 &quot;Pele&quot;</h1>');
  });
});

describe('sem JavaScript e CSP', () => {
  const pages = [render(MINIMAL), render(COMPLETE), render(LONG), render(COMPLETE, FAILED), render(COMPLETE, SENT), render(COMPLETE, IDLE, 'preview'), render({ ...COMPLETE, whatsapp: null })];

  test('nenhum script, atributo on* nem style inline', async () => {
    for (const { html: page } of pages) {
      for (const { tag, attributes } of await parse(page)) {
        expect(tag).not.toBe('script');
        expect(Object.keys(attributes).filter((name) => /^on|^style$/.test(name))).toEqual([]);
      }
    }
  });

  test('o hash cobre exatamente o CSS da página, que é o único', () => {
    for (const { html: page, csp } of pages) {
      expect(page.match(/<style/g)).toHaveLength(1);
      expect(csp).toContain(`style-src 'sha256-${createHash('sha256').update(styleOf(page)).digest('base64')}';`);
      expect(csp).not.toContain('unsafe');
    }
  });

  test('diretivas', () => {
    const { csp } = render(COMPLETE);
    expect(csp.replace(/'sha256-[^']+'/, 'HASH')).toBe("default-src 'none'; img-src 'self'; font-src 'self'; style-src HASH; form-action 'self'; base-uri 'none'; frame-ancestors 'self'");
    expect(render(COMPLETE, IDLE, 'preview').csp).toContain("form-action 'none'");
  });

  test('só a fonte própria é carregada pelo CSS', () => {
    expect([...styleOf(render(COMPLETE).html).matchAll(/url\(([^)]*)\)/g)].map((match) => match[1])).toEqual([SITE_FONT_URL]);
  });

  test('HTML e CSS até 40 KB, no caso mais longo', () => {
    for (const { html: page } of [render(COMPLETE), render(LONG), render(LONG, FAILED)]) expect(Buffer.byteLength(page)).toBeLessThan(40_000);
  });
});

describe('conteúdo', () => {
  test('mínimo: só nome, WhatsApp e formulário', () => {
    const page = body(render(MINIMAL).html);
    for (const absent of ['Procedimentos', 'Sobre a clínica', 'Horários', 'Endereço', 'Instagram', '<img', 'class="titulo"', 'class="descricao"', '<select', 'R$']) expect(page).not.toContain(absent);
    expect(page).toContain('<h1>Lumi Estética</h1>');
    expect(page).toContain('>LE</span>');
    expect(page).toContain(`href="https://wa.me/5588999990000?text=${encodeURIComponent('Olá! Vi o site de Lumi Estética e gostaria de saber mais.')}"`);
  });

  test('completo: todas as seções, preço só quando existe', () => {
    const page = body(render(COMPLETE).html).replaceAll('\u00a0', ' ');
    for (const present of ['Procedimentos', 'Sobre a clínica', 'Horários', 'Endereço', '@estudio.aurora', '(88) 99999-0000', 'R$ 150,00', 'R$ 1.234,50', '1 h 30 min', '1 h 15 min', 'rua.<br>A entrada']) expect(page).toContain(present);
    expect(page).not.toContain('R$ 0,00');
    expect(page.toLowerCase()).not.toContain('consulte');
    expect(page.match(/class="preco"/g)).toHaveLength(3);
    expect(page).toContain('Site feito com Clínicare');
  });

  test('título igual ao nome não se repete', () => {
    const { html: page } = render({ ...MINIMAL, title: 'lumi estética' });
    expect(page).toContain('<title>Lumi Estética</title>');
    expect(page).not.toContain('class="titulo"');
  });

  test('sem WhatsApp, o formulário vira a ação principal', () => {
    for (const whatsapp of [null, '', '123', '5500999990000']) {
      const page = body(render({ ...COMPLETE, whatsapp }).html);
      expect(page).not.toContain('wa.me');
      expect(page).toContain('<a class="botao" href="#contato">Tenho interesse</a>');
      expect(page).toContain('<button class="botao" type="submit">');
    }
    expect(body(render({ ...COMPLETE, whatsapp: null }, SENT).html)).not.toContain('class="botao"');
  });

  test('Instagram fora do formato e imagem de outra origem somem', () => {
    const page = body(render({ ...COMPLETE, instagram: 'https://x.com/a', logoUrl: 'https://evil.example/l.png', photos: [{ ...PHOTOS[0]!, url: 'https://evil.example/p.jpg' }] }).html);
    expect(page).not.toContain('Instagram');
    expect(page).not.toContain('evil.example');
    expect(page).toContain('class="sem-foto');
  });

  test('fotos: até 8, com medida, e só a primeira sem lazy', async () => {
    const { html: page } = render({ ...COMPLETE, logoUrl: null, photos: [...PHOTOS, ...PHOTOS] });
    const images = (await parse(page)).filter(({ tag }) => tag === 'img');
    expect(images).toHaveLength(8);
    expect(images.map(({ attributes }) => attributes.loading)).toEqual([undefined, ...Array(7).fill('lazy')] as string[]);
    expect(images.map(({ attributes }) => `${attributes.width}x${attributes.height}`)).toEqual(PHOTOS.map(({ width, height }) => `${width}x${height}`));
  });

  test('lista longa abre num toque e nenhum procedimento se perde', () => {
    const page = body(render(LONG).html);
    expect(page).toContain('<summary>Ver mais 12</summary>');
    expect(page.match(/<h3>/g)).toHaveLength(24);
  });

  test('todo id é único e todo aria aponta para um id existente', async () => {
    for (const form of [IDLE, SENT, FAILED, hostile('x').form]) {
      const elements = await parse(render(COMPLETE, form).html);
      const ids = elements.flatMap(({ attributes }) => attributes.id ?? []);
      expect(new Set(ids).size).toBe(ids.length);
      const references = elements.flatMap(({ attributes }) => [attributes['aria-labelledby'], attributes['aria-describedby'], attributes.for, attributes.href?.startsWith('#') ? attributes.href.slice(1) : undefined]).flatMap((value) => value?.split(' ') ?? []);
      expect(references.filter((id) => !ids.includes(id))).toEqual([]);
    }
  });
});

describe('formulário', () => {
  const field = async (page: string, name: string) => (await parse(page)).find(({ attributes }) => attributes.name === name && attributes.type !== undefined || attributes.name === name)!.attributes;

  test('vazio', async () => {
    const { html: page } = render(COMPLETE);
    expect(page).toContain('<form method="post" action="/c/estudio-aurora#contato"');
    expect(page).not.toContain('role="alert"');
    expect(page).not.toContain('aria-invalid=');
    expect('checked' in await field(page, 'consent')).toBe(false);
    expect('required' in await field(page, 'service')).toBe(false);
    expect('required' in await field(page, 'message')).toBe(false);
  });

  test('consentimento: caixa desmarcada, obrigatória, com a clínica, a política e a versão do texto', async () => {
    const { html: page } = render(COMPLETE);
    expect('required' in await field(page, 'consent')).toBe(true);
    expect(await field(page, 'consentVersion')).toMatchObject({ type: 'hidden', value: LEGAL_VERSION });
    expect(page).toContain('<span>Autorizo Estúdio Aurora');
    expect(page).toContain('<a href="/privacidade?clinica=estudio-aurora" target="_blank" rel="noopener">Política de Privacidade</a>');
  });

  test('honeypot fora da tela, do teclado e do leitor', async () => {
    const { html: page } = render(COMPLETE);
    expect(page).toContain('<div class="robo" aria-hidden="true">');
    expect((await field(page, CLINIC_SITE_HONEYPOT)).tabindex).toBe('-1');
    expect(styleOf(page)).toContain('.robo{display:none}');
  });

  test('erro: por campo, ligado ao campo e com valores preservados', async () => {
    const { html: page } = render(COMPLETE, FAILED);
    expect(page).toContain('<title>Confira o formulário: ');
    expect(page).toContain('role="alert"');
    const phone = await field(page, 'phone');
    expect(phone).toMatchObject({ value: '9999', 'aria-invalid': 'true', 'aria-describedby': 'e-phone' });
    expect(page).toContain('<p class="erro" id="e-phone">Informe o telefone com DDD');
    expect(await field(page, 'name')).toMatchObject({ value: 'Marina Alves' });
    expect('aria-invalid' in await field(page, 'name')).toBe(false);
    expect((await field(page, 'message'))['aria-describedby']).toBe('d-message');
    expect(page).toContain('Tenho horário livre às terças.</textarea>');
    expect(page).toContain('<option value="peeling" selected>');
    expect('checked' in await field(render(COMPLETE, { ...FAILED, values: { consent: true } }).html, 'consent')).toBe(true);
  });

  test('erro geral, sem campo, também aparece', () => {
    expect(render(COMPLETE, { status: 'error', errors: { form: 'Muitas tentativas. Aguarde alguns minutos.' } }).html).toContain('<div class="aviso" role="alert"><p>Muitas tentativas.');
  });

  test('enviado: a confirmação ocupa o lugar do formulário', () => {
    const { html: page } = render(COMPLETE, SENT);
    expect(page).toContain('<title>Contato enviado: ');
    expect(page).toContain('id="contato" tabindex="-1" role="status"');
    expect(page).not.toContain('<form');
  });

  test('sem formulário: nada dele, nem atalho; o WhatsApp continua', async () => {
    for (const mode of ['public', 'preview'] as const) {
      const { html: page } = render(COMPLETE, null, mode);
      for (const absent of ['<form', 'Tenho interesse', 'id="contato"', 'href="#contato"', 't-interesse']) expect(body(page)).not.toContain(absent);
      expect(page).toContain('Chamar no WhatsApp');
      expect(page).toContain('<h2 id="t-contato">Contato</h2>');
    }
    // Sem formulário e sem nenhum dado de contato, a seção some inteira e nenhum aria fica órfão.
    const bare = body(render({ ...MINIMAL, whatsapp: null }, null).html);
    expect(bare).not.toContain('class="contato"');
    expect(bare).not.toContain('aria-labelledby');
    expect(bare).not.toContain('class="botao"');
  });

  test('pré-visualização não envia', () => {
    const { html: page } = render(COMPLETE, IDLE, 'preview');
    expect(page).not.toContain('action=');
    expect(page).not.toContain('type="submit"');
    expect(page).toContain('<meta name="robots" content="noindex">');
    expect(render(COMPLETE).html).not.toContain('noindex');
  });
});

describe('prévia do link', () => {
  const meta = async (page: string) => Object.fromEntries((await parse(page)).filter(({ tag }) => tag === 'meta').map(({ attributes }) => [attributes.property ?? attributes.name, attributes.content]));

  test('canonical, título, descrição e primeira foto em URL absoluta', async () => {
    const { html: page } = render(COMPLETE);
    expect(page).toContain('<link rel="canonical" href="https://app.exemplo.com.br/c/estudio-aurora">');
    expect(page).toContain('<title>Estética facial e corporal em Juazeiro do Norte | Estúdio Aurora</title>');
    expect(await meta(page)).toMatchObject({
      description: COMPLETE.description, 'theme-color': SITE_THEMES.vinho.wall, 'og:url': `${BASE_URL}/c/estudio-aurora`, 'og:title': 'Estética facial e corporal em Juazeiro do Norte | Estúdio Aurora',
      'og:description': COMPLETE.description, 'og:image': `${BASE_URL}/public/sites/estudio-aurora/photos/1`, 'og:image:width': '1200', 'og:locale': 'pt_BR', 'twitter:card': 'summary_large_image',
    });
  });

  test('sem foto usa a logo; sem as duas, não há imagem; sem descrição, usa o que a clínica escreveu', async () => {
    expect((await meta(render({ ...COMPLETE, photos: [] }).html))['og:image']).toBe(`${BASE_URL}/public/sites/estudio-aurora/logo`);
    const minimal = await meta(render(MINIMAL).html);
    expect('og:image' in minimal).toBe(false);
    expect(minimal.description).toBe('Entre em contato com Lumi Estética.');
    expect((await meta(render({ ...COMPLETE, description: '' }).html)).description).toStartWith('O estúdio atende em uma casa');
  });
});

describe('cores', () => {
  const luminance = (hex: string) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255)
    .map((value) => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4).reduce((total, value, index) => total + value * [0.2126, 0.7152, 0.0722][index]!, 0);
  const contrast = (a: string, b: string) => { const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number]; return (light + 0.05) / (dark + 0.05); };

  test('são 6, com nome próprio, e nenhuma é o verde da Clínicare', () => {
    expect(SITE_THEME_IDS).toEqual(['rosa', 'vinho', 'areia', 'oliva', 'ceu', 'grafite']);
    expect(new Set(SITE_THEME_IDS.map((id) => SITE_THEMES[id].name)).size).toBe(6);
    for (const id of SITE_THEME_IDS) for (const color of ['#26785f', '#194d40', '#e8f2ed']) expect(Object.values(SITE_THEMES[id]) as string[]).not.toContain(color);
  });

  for (const id of SITE_THEME_IDS) {
    test(`${id}: AA em texto, botões, erros e contornos`, () => {
      const t = SITE_THEMES[id];
      const text: Array<[string, string]> = [
        [t.onWall, t.wall], [t.onWallButton, t.wallButton], [t.onAccent, t.accent], [t.ink, t.paper], [t.ink, t.tint], [t.muted, t.paper], [t.muted, t.tint],
        [t.accent, t.paper], [t.accent, t.tint], [SITE_ERROR_COLOR, t.tint], [SITE_ERROR_COLOR, '#ffffff'],
      ];
      for (const [foreground, background] of text) expect(contrast(foreground, background)).toBeGreaterThanOrEqual(4.5);
      // Contorno do campo, foco e o botão contra a parede: 3:1 (WCAG 1.4.11).
      for (const [edge, background] of [[t.field, '#ffffff'], [t.field, t.tint], [t.wallButton, t.wall], [t.accent, t.tint]] as const) expect(contrast(edge, background)).toBeGreaterThanOrEqual(3);
      expect(render({ ...COMPLETE, theme: id }).html).toContain(`--parede:${t.wall};`);
    });
  }

  test('cor desconhecida cai na primeira da lista', () => {
    for (const theme of ['toString', '__proto__', 'verde']) expect(render({ ...COMPLETE, theme: theme as never }).html).toContain(`--parede:${SITE_THEMES.rosa.wall};`);
  });
});

describe('medidas', () => {
  test('nome curto cresce, nome longo encolhe', () => {
    const size = (name: string) => fitName(name, { maxLines: 4, max: 34, min: 8 });
    expect(size('Lumi')).toBe(34);
    expect(size('Estúdio Aurora')).toBeGreaterThan(size('Dermatofuncional Cariri'));
    expect(size(LONG.clinicName)).toBeLessThan(size('Estúdio Aurora'));
    expect(size('x'.repeat(200))).toBe(8);
    expect(size('')).toBe(34);
  });

  test('de 0 a 8 fotos, cada linha fecha sem passar da largura', () => {
    for (let count = 0; count <= 8; count += 1) {
      const widths = photoWidths(PHOTOS.slice(0, count), { target: 2.6, min: 1.5 });
      expect(widths).toHaveLength(count);
      for (let index = 0; index < count;) {
        const row = widths.slice(index, index + widths[index]!.gaps + 1);
        expect(row.reduce((total, { share }) => total + share, 0)).toBeLessThanOrEqual(100);
        index += row.length;
      }
    }
  });
});
