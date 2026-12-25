/**
 * Página pública da clínica (spec J): dados entram, HTML completo sai. Sem banco, sem rota e sem JavaScript na página.
 *
 * Segurança: todo valor passa por `html`, que escapa o que não foi montado por ele mesmo; endereços saem só das
 * funções de link, a partir de partes validadas; o CSS recebe apenas números calculados e cores da lista fechada.
 */
import { consentText, LEGAL_VERSION, PRIVACY_NOTICE, privacyPath } from '@clinicare/config/legal';
import { createHash } from 'node:crypto';
import { normalizeWhatsappPhone, whatsappUrl } from '@clinicare/config/whatsapp';
import { siteCss } from './styles';
import { DEFAULT_SITE_THEME, isSiteThemeId } from './themes';
import {
  CLINIC_SITE_FORM_LIMITS, CLINIC_SITE_HONEYPOT, CLINIC_SITE_LIMITS,
  type ClinicSiteForm, type ClinicSiteFormField, type ClinicSiteService, type ClinicSiteView, type RenderClinicSiteOptions,
} from './types';

export const SITE_FONT_URL = '/site-fonts/ysabeau-office-1.woff2';

// --- Escape -----------------------------------------------------------------------------------------------------

class Markup {
  constructor(readonly value: string) {}
}
type Fragment = Markup | string | number | null | undefined | false | Fragment[];

const ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
/** Texto e atributo (sempre entre aspas duplas). Caractere de controle e surrogate solto não existem em HTML válido. */
const escape = (value: string) => value
  .replace(/\r\n?/g, '\n')
  .replace(/[^\P{Cc}\n\t]|\p{Surrogate}/gu, '\uFFFD')
  .replace(/[&<>"']/g, (character) => ENTITIES[character]!);

const print = (fragment: Fragment): string => {
  if (fragment instanceof Markup) return fragment.value;
  if (Array.isArray(fragment)) return fragment.map(print).join('');
  return fragment === null || fragment === undefined || fragment === false ? '' : escape(String(fragment));
};
const html = (parts: TemplateStringsArray, ...values: Fragment[]) =>
  new Markup(parts.reduce((output, part, index) => output + print(values[index - 1]) + part));

// --- Endereços --------------------------------------------------------------------------------------------------

const wellFormed = (value: string) => value.replace(/\p{Surrogate}/gu, '\uFFFD');

/** Imagem: só da própria origem, que é o que a CSP permite. */
function ownUrl(value: string | null, baseUrl: string): URL | null {
  if (!value) return null;
  try {
    const url = new URL(value, baseUrl);
    return url.origin === new URL(baseUrl).origin && /^https?:$/.test(url.protocol) && !url.username ? url : null;
  } catch {
    return null;
  }
}
const localPath = (url: URL) => url.pathname + url.search;
const mapUrl = (address: string) => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(wellFormed(address))}`;
const instagramUrl = (user: string | null) => user && /^[a-z0-9._]{1,30}$/i.test(user) ? `https://www.instagram.com/${user}/` : null;

// --- Formatos ---------------------------------------------------------------------------------------------------

const clean = (value: string | null | undefined) => value?.trim() ?? '';
const money = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });

function duration(minutes: number) {
  if (!Number.isFinite(minutes) || minutes <= 0) return null;
  const hours = Math.floor(minutes / 60);
  const rest = Math.round(minutes % 60);
  return [hours && `${hours} h`, rest && `${rest} min`].filter(Boolean).join(' ');
}

const phoneLabel = (phone: string) => `(${phone.slice(2, 4)}) ${phone.slice(4, -4)}-${phone.slice(-4)}`;

const PARTICLES = new Set(['de', 'da', 'do', 'das', 'dos', 'e', 'a', 'o']);
function initials(name: string) {
  const words = name.split(/\s+/).map((word) => word.replace(/[^\p{L}\p{N}]/gu, '')).filter(Boolean);
  const main = words.filter((word) => !PARTICLES.has(word.toLocaleLowerCase('pt-BR')));
  const [first, ...others] = main.length ? main : words;
  return [first, others.at(-1)].map((word) => word ? [...word][0]! : '').join('').toLocaleUpperCase('pt-BR');
}

const sameText = (a: string, b: string) => a.localeCompare(b, 'pt-BR', { sensitivity: 'base' }) === 0;
const shorten = (value: string, limit: number) => {
  const text = value.replace(/\s+/g, ' ');
  return text.length <= limit ? text : `${text.slice(0, limit - 1).replace(/\s+\S*$/, '')}…`;
};

// --- Página -----------------------------------------------------------------------------------------------------

const WHATSAPP_ICON = html`<svg viewBox="0 0 16 16" width="22" height="22" fill="currentColor" aria-hidden="true" focusable="false"><path d="M13.601 2.326A7.85 7.85 0 0 0 7.994 0C3.627 0 .068 3.558.064 7.926c0 1.399.366 2.76 1.057 3.965L0 16l4.204-1.102a7.9 7.9 0 0 0 3.79.965h.004c4.368 0 7.926-3.558 7.93-7.93A7.9 7.9 0 0 0 13.6 2.326zM7.994 14.521a6.6 6.6 0 0 1-3.356-.92l-.24-.144-2.494.654.666-2.433-.156-.251a6.56 6.56 0 0 1-1.007-3.505c0-3.626 2.957-6.584 6.591-6.584a6.56 6.56 0 0 1 4.66 1.931 6.56 6.56 0 0 1 1.928 4.66c-.004 3.639-2.961 6.592-6.592 6.592m3.615-4.934c-.197-.099-1.17-.578-1.353-.646-.182-.065-.315-.099-.445.099-.133.197-.513.646-.627.775-.114.133-.232.148-.43.05-.197-.1-.836-.308-1.592-.985-.59-.525-.985-1.175-1.103-1.372-.114-.198-.011-.304.088-.403.087-.088.197-.232.296-.346.1-.114.133-.198.198-.33.065-.134.034-.248-.015-.347-.05-.099-.445-1.076-.612-1.47-.16-.389-.323-.335-.445-.34-.114-.007-.247-.007-.38-.007a.73.73 0 0 0-.529.247c-.182.198-.691.677-.691 1.654s.71 1.916.81 2.049c.098.133 1.394 2.132 3.383 2.992.47.205.84.326 1.129.418.475.152.904.129 1.246.08.38-.058 1.171-.48 1.338-.943.164-.464.164-.86.114-.943-.049-.084-.182-.133-.38-.232"/></svg>`;

/** Acima disto a lista esconderia endereço e contato; o resto abre num toque. */
const VISIBLE_SERVICES = 12;

export function renderClinicSite(view: ClinicSiteView, { form, baseUrl, mode }: RenderClinicSiteOptions): { html: string; csp: string } {
  const preview = mode === 'preview';
  const name = clean(view.clinicName);
  const title = sameText(clean(view.title), name) ? '' : clean(view.title);
  const description = clean(view.description);
  const paragraphs = clean(view.about).replace(/\r\n?/g, '\n').split(/\n\s*\n/).map(clean).filter(Boolean);
  const hours = clean(view.hours).split(/[\r\n]+/).map(clean).filter(Boolean);
  const address = clean(view.address);
  const instagram = instagramUrl(view.instagram);
  const phone = normalizeWhatsappPhone(view.whatsapp);
  const services = view.services.filter((service) => clean(service.name));

  const logo = ownUrl(view.logoUrl, baseUrl);
  const photos = view.photos.slice(0, CLINIC_SITE_LIMITS.photos).flatMap(({ url, alt, width, height }) => {
    const source = ownUrl(url, baseUrl);
    const measured = width > 0 && height > 0 && Number.isFinite(width) && Number.isFinite(height);
    return source ? [{ source, alt: clean(alt), width: measured ? Math.round(width) : 1000, height: measured ? Math.round(height) : 1000 }] : [];
  });
  const [cover, ...gallery] = photos;

  const greeting = `Olá! Vi o site de ${name} e gostaria de saber mais.`;
  // Sem o nome da clínica: a conversa já é com ela, e este endereço se repete a cada procedimento.
  const question = (service: ClinicSiteService) => `Olá! Vi o site e gostaria de saber mais sobre ${clean(service.name)}.`;
  // Na pré-visualização, o link externo tentaria trocar a página dentro do iframe.
  const external = preview ? html` target="_blank" rel="noopener"` : html` rel="noopener"`;

  const image = (photo: (typeof photos)[number], first: boolean) =>
    html`<img src="${localPath(photo.source)}" alt="${photo.alt}" width="${photo.width}" height="${photo.height}"${first ? html` fetchpriority="high"` : html` loading="lazy"`} decoding="async">`;

  const serviceItem = (service: ClinicSiteService) => {
    const time = duration(service.durationMinutes);
    const price = service.priceCents !== null && service.priceCents > 0 ? money.format(service.priceCents / 100) : null;
    const url = whatsappUrl(phone, question(service));
    return html`<li><h3>${clean(service.name)}</h3>${price && html`<p class="preco">${price}</p>`}${time && html`<p class="tempo">${time}</p>`}${url && html`<a href="${url}"${external}>Perguntar<span class="so-leitor"> no WhatsApp sobre ${clean(service.name)}</span></a>`}</li>`;
  };

  // Sem WhatsApp, a ação é o formulário; depois de enviado, não há mais para onde levar.
  const action = phone
    ? html`<a class="botao" href="${whatsappUrl(phone, greeting)}"${external}>${WHATSAPP_ICON}Chamar no WhatsApp</a>`
    : form && form.status !== 'sent' && html`<a class="botao" href="#contato">Tenho interesse</a>`;

  const header = html`<header class="fachada">
<div class="marca">${logo
    ? html`<span class="logo ${view.logoPlate === 'dark' || view.logoPlate === 'mid' || view.logoPlate === 'light' ? view.logoPlate : 'sem-medida'}"><img src="${localPath(logo)}" alt="" height="72"></span>`
    : html`<span class="iniciais" aria-hidden="true">${initials(name)}</span>`}</div>
<div class="nome"><h1>${name}</h1></div>
${title && html`<p class="titulo">${title}</p>`}
${cover && html`<div class="vitrine">${image(cover, true)}</div>`}
${description && html`<p class="descricao">${description}</p>`}
${action && html`<div class="acao">${action}</div>`}
</header>`;

  const servicesSection = services.length > 0 && html`<section class="secao" aria-labelledby="t-procedimentos">
<h2 id="t-procedimentos">Procedimentos</h2>
<div><ul class="procedimentos">${services.slice(0, VISIBLE_SERVICES).map(serviceItem)}</ul>${services.length > VISIBLE_SERVICES
    && html`<details><summary>Ver mais ${services.length - VISIBLE_SERVICES}</summary><ul class="procedimentos">${services.slice(VISIBLE_SERVICES).map(serviceItem)}</ul></details>`}</div>
</section>`;

  const gallerySection = gallery.length > 0 && html`<section class="fotos" aria-label="Fotos"><ul>${gallery.map((photo, index) => html`<li class="f${index}">${image(photo, false)}</li>`)}</ul></section>`;

  const aboutSection = paragraphs.length > 0 && html`<section class="secao sobre" aria-labelledby="t-sobre">
<h2 id="t-sobre">Sobre a clínica</h2>
<div>${paragraphs.map((paragraph) => html`<p>${paragraph.split('\n').map((line, index) => [index > 0 && html`<br>`, line])}</p>`)}</div>
</section>`;

  const details = [
    hours.length > 0 && html`<div><dt>Horários</dt>${hours.map((line) => html`<dd>${line}</dd>`)}</div>`,
    address && html`<div><dt>Endereço</dt><dd><a href="${mapUrl(address)}"${external}>${address}<span class="so-leitor">, abrir no mapa</span></a></dd></div>`,
    phone && html`<div><dt>WhatsApp</dt><dd><a href="${whatsappUrl(phone, greeting)}"${external}>${phoneLabel(phone)}</a></dd></div>`,
    instagram && html`<div><dt>Instagram</dt><dd><a href="${instagram}"${external}>@${view.instagram}</a></dd></div>`,
  ].filter(Boolean) as Markup[];

  const contact = (form !== null || details.length > 0) && html`<section class="contato"${details.length > 0 ? html` aria-labelledby="t-contato"` : html` aria-labelledby="t-interesse"`}>
${details.length > 0 && html`<div class="dados"><h2 id="t-contato">Contato</h2><dl>${details}</dl></div>`}
${form && renderForm({ form, preview, name, services, slug: view.slug, primary: !phone })}
</section>`;

  const theme = isSiteThemeId(view.theme) ? view.theme : DEFAULT_SITE_THEME;
  const { css, themeColor } = siteCss({ theme, name, cover: cover ?? null, gallery, fontUrl: SITE_FONT_URL });

  const base = new URL(baseUrl).origin;
  const canonical = `${base}/c/${encodeURIComponent(wellFormed(view.slug))}`;
  const pageTitle = !title ? name : title.toLocaleLowerCase('pt-BR').includes(name.toLocaleLowerCase('pt-BR')) ? title : `${title} | ${name}`;
  const summary = shorten(description || paragraphs[0] || services.map((service) => clean(service.name)).join(', ') || title || `Entre em contato com ${name}.`, 200);
  const socialImage = cover?.source ?? logo;
  // O navegador lê o título primeiro depois do envio: é ali que quem usa leitor de tela descobre o que aconteceu.
  const outcome = form?.status === 'sent' ? 'Contato enviado: ' : form?.status === 'error' ? 'Confira o formulário: ' : '';

  const page = html`<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${outcome}${pageTitle}</title>
<meta name="description" content="${summary}">
${preview && html`<meta name="robots" content="noindex">`}
<meta name="theme-color" content="${themeColor}">
<meta name="format-detection" content="telephone=no">
<link rel="canonical" href="${canonical}">
${logo && html`<link rel="icon" href="${localPath(logo)}">`}
<link rel="preload" href="${SITE_FONT_URL}" as="font" type="font/woff2" crossorigin>
<meta property="og:type" content="website">
<meta property="og:locale" content="pt_BR">
<meta property="og:site_name" content="${name}">
<meta property="og:title" content="${pageTitle}">
<meta property="og:description" content="${summary}">
<meta property="og:url" content="${canonical}">
${socialImage && html`<meta property="og:image" content="${socialImage.href}">`}
${cover && html`<meta property="og:image:width" content="${cover.width}">
<meta property="og:image:height" content="${cover.height}">
${cover.alt && html`<meta property="og:image:alt" content="${cover.alt}">`}`}
<meta name="twitter:card" content="${cover ? 'summary_large_image' : 'summary'}">
<style>${new Markup(css)}</style>
</head>
<body class="${cover ? 'com-foto' : 'sem-foto'} ${phone ? 'com-zap' : 'sem-zap'}">
<main>
${header}
${servicesSection}
${gallerySection}
${aboutSection}
${contact}
</main>
<footer><p>${name}</p><p>Site feito com Clínicare</p></footer>
</body>
</html>
`;

  const csp = [
    "default-src 'none'", "img-src 'self'", "font-src 'self'",
    `style-src 'sha256-${createHash('sha256').update(css).digest('base64')}'`,
    `form-action ${preview ? "'none'" : "'self'"}`, "base-uri 'none'", "frame-ancestors 'self'",
  ].join('; ');
  return { html: page.value, csp };
}

type FormInput = { form: ClinicSiteForm; preview: boolean; name: string; services: ClinicSiteService[]; slug: string; primary: boolean };

function renderForm({ form, preview, name, services, slug, primary }: FormInput) {
  if (form.status === 'sent') {
    return html`<div class="interesse" id="contato" tabindex="-1" role="status"><h2 id="t-interesse">Contato enviado</h2>
<p>${name} recebeu seu nome e telefone. O retorno será feito pelo telefone que você informou.</p></div>`;
  }
  const errors = form.status === 'error' ? form.errors ?? {} : {};
  const values = form.values ?? {};
  const failed = (field: ClinicSiteFormField) => Boolean(errors[field]);
  /** Liga o campo à dica e ao erro. */
  const described = (field: ClinicSiteFormField, hint = false) => {
    const ids = [failed(field) && `e-${field}`, hint && `d-${field}`].filter(Boolean).join(' ');
    return [failed(field) && html` aria-invalid="true"`, ids && html` aria-describedby="${ids}"`];
  };
  const error = (field: ClinicSiteFormField) => failed(field) && html`<p class="erro" id="e-${field}">${errors[field]}</p>`;
  const fields: ClinicSiteFormField[] = ['name', 'phone', 'service', 'message', 'consent'];
  const broken = fields.filter((field) => failed(field) && (field !== 'service' || services.length > 0));

  return html`<div class="interesse" id="contato" tabindex="-1"><h2 id="t-interesse">Tenho interesse</h2>
<p>Deixe seu nome e telefone para a clínica entrar em contato.</p>
${form.status === 'error' && html`<div class="aviso" role="alert"><p>${errors.form || 'Seu contato ainda não foi enviado. Corrija:'}</p>${broken.length > 0 && html`<ul>${broken.map((field) => html`<li><a href="#c-${field}">${errors[field]}</a></li>`)}</ul>`}</div>`}
<form${preview ? null : html` method="post" action="/c/${encodeURIComponent(wellFormed(slug))}#contato"`} aria-labelledby="t-interesse">
<div class="campo"><label for="c-name">Nome</label>${error('name')}<input id="c-name" name="name" type="text" autocomplete="name" maxlength="${CLINIC_SITE_FORM_LIMITS.name}" required value="${values.name}"${described('name')}></div>
<div class="campo"><label for="c-phone">Telefone com DDD</label>${error('phone')}<input id="c-phone" name="phone" type="tel" autocomplete="tel-national" maxlength="${CLINIC_SITE_FORM_LIMITS.phone}" required value="${values.phone}"${described('phone')}></div>
${services.length > 0 && html`<div class="campo"><label for="c-service">Procedimento (opcional)</label>${error('service')}<select id="c-service" name="service"${described('service')}><option value="">Ainda não sei</option>${services.map((service) => html`<option value="${service.id}"${service.id === values.service && html` selected`}>${clean(service.name)}</option>`)}</select></div>`}
<div class="campo"><label for="c-message">Mensagem (opcional)</label><p class="dica" id="d-message">Não escreva dados de saúde aqui. Eles ficam para a conversa com a clínica.</p>${error('message')}<textarea id="c-message" name="message" rows="4" maxlength="${CLINIC_SITE_FORM_LIMITS.message}"${described('message', true)}>
${values.message}</textarea></div>
<input type="hidden" name="consentVersion" value="${LEGAL_VERSION}">
<div class="robo" aria-hidden="true"><label for="c-site">Não preencha</label><input id="c-site" name="${CLINIC_SITE_HONEYPOT}" type="text" tabindex="-1" autocomplete="off"></div>
<div class="campo aceite">${error('consent')}<label for="c-consent"><input id="c-consent" name="consent" type="checkbox" value="1" required${values.consent && html` checked`}${described('consent')}><span>${consentText('site', name)} ${PRIVACY_NOTICE.before}<a href="${privacyPath(wellFormed(slug))}" target="_blank" rel="noopener">${PRIVACY_NOTICE.label}</a>${PRIVACY_NOTICE.after}</span></label></div>
<button class="botao${primary ? null : html` secundario`}" type="${preview ? 'button' : 'submit'}">Enviar contato</button>
${preview && html`<p class="dica">Na pré-visualização, o formulário não envia.</p>`}
</form></div>`;
}
