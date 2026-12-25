/**
 * Site público da clínica (spec J, ADR 0016): `GET` e `POST /c/:slug`, a logo e as fotos.
 *
 * - Só existe para site publicado, de clínica ativa, com `clinic.website` no plano. Todo outro caso, sem distinção,
 *   é o mesmo 404.
 * - A leitura busca só o que sai na página. Nada do visitante vai para log.
 * - O formulário não usa sessão nem cookie, então não há credencial para um envio cruzado aproveitar. Recusamos o
 *   que o navegador declara vir de outro site, para uma página de terceiros não disparar envios pelos visitantes dela.
 */
import { Hono, type Context, type MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { routePath } from 'hono/route';
import { and, asc, eq } from 'drizzle-orm';
import { clinicSitePhotos, clinicSites, clinicSiteServices, getDatabase, procedures, tenants } from '@clinicare/db';
import { isLegalVersion } from '@clinicare/config/legal';
import { normalizeWhatsappPhone } from '@clinicare/config/whatsapp';
import { createByteCache } from './byte-cache';
import { civilDateOf, civilTimeOf } from './civil-date';
import { oneLine, siteOrigin, sitePhotoKey, textBlock } from './clinic-site-editor';
import { renderClinicSite } from './clinic-site/render';
import { slugProblem } from './clinic-site/slug';
import type { SiteThemeId } from './clinic-site/themes';
import { CLINIC_SITE_FORM_LIMITS, CLINIC_SITE_HONEYPOT, type ClinicSiteForm, type ClinicSiteView, type SiteLogoPlate } from './clinic-site/types';
import { createSiteOpportunity } from './crm';
import { hasEntitlement } from './entitlements';
import { logoUrl, serveImage } from './identity-images';
import { logger } from './logger';
import { createRateLimiter } from './public-rate-limit';
import { observedClientIp } from './request-ip';
import { downloadObjectBytes } from './storage';

export const SITE_FORM_RATE = { ip: { limit: 10, windowMs: 10 * 60_000 }, clinic: { limit: 30, windowMs: 60 * 60_000 } } as const;
const FORM_BODY_LIMIT = 16_384;
/**
 * Leituras por IP (página, logo e fotos, existindo ou não). Uma visita com logo e 8 fotos são 10 pedidos, inclusive
 * nas revisitas, porque as imagens são sempre revalidadas. 600 por minuto são 60 visitas completas por minuto do mesmo
 * IP (Wi-Fi da clínica ou CGNAT da operadora), e um só IP fica preso a 10 pedidos por segundo.
 */
export const SITE_READ_RATE = { limit: 600, windowMs: 60_000 } as const;
/**
 * Bytes das imagens públicas em memória, somando todas as clínicas. Uma clínica cheia, no pior caso, são 9 imagens de
 * 2 MB (18 MB); com o tamanho usual de poucas centenas de KB cabem mais de cem.
 */
export const SITE_IMAGE_CACHE_BYTES = 32_000_000;

const hitIp = createRateLimiter(SITE_FORM_RATE.ip);
const hitClinic = createRateLimiter(SITE_FORM_RATE.clinic);
const hitRead = createRateLimiter(SITE_READ_RATE);
// A chave do objeto é nova a cada envio e o conteúdo nunca muda. Quem decide se pode ver é a consulta de cada pedido.
const cachedImage = createByteCache(SITE_IMAGE_CACHE_BYTES, (key) => downloadObjectBytes(key));

// --- Respostas --------------------------------------------------------------------------------------------------

type Status = 200 | 400 | 403 | 404 | 413 | 415 | 422 | 429 | 500 | 503;

const headers = (csp: string) => ({
  'content-type': 'text/html; charset=utf-8',
  'cache-control': 'no-store',
  'content-security-policy': csp,
  'x-content-type-options': 'nosniff',
  // `same-origin`: nada vai a terceiros, e o envio do próprio formulário continua com `Origin`.
  'referrer-policy': 'same-origin',
  'x-frame-options': 'SAMEORIGIN',
});

const PLAIN_CSP = "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

/** Página sem nada da clínica, para quando não há o que mostrar. */
function plainPage(c: Context, status: Status, title: string, message: string) {
  return c.body(`<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${title}</title>
</head>
<body>
<h1>${title}</h1>
<p>${message}</p>
</body>
</html>
`, status, { ...headers(PLAIN_CSP), 'x-robots-tag': 'noindex' });
}

const notFound = (c: Context) => plainPage(c, 404, 'Página não encontrada', 'Confira o endereço digitado.');

/** Corta pelo IP antes de ler banco ou corpo, com a mesma resposta para site que existe ou não. */
function limitByIp(hit: (key: string) => number | null, message: string): MiddlewareHandler {
  return async (c, next) => {
    const seconds = hit(observedClientIp(c.req.raw) ?? 'unknown');
    if (seconds === null) return next();
    c.header('retry-after', String(seconds));
    return plainPage(c, 429, 'Muitas tentativas', message);
  };
}
const readLimit = limitByIp(hitRead, 'Aguarde um minuto e recarregue a página.');
const formLimit = limitByIp(hitIp, 'Aguarde alguns minutos, volte à página anterior (botão Voltar do navegador) e envie de novo.');

// --- Leitura ----------------------------------------------------------------------------------------------------

/** A clínica do endereço, se o site está no ar; `null` para qualquer outro caso. */
async function liveSite(slug: string) {
  if (slugProblem(slug) === 'invalid') return null;
  const [found] = await getDatabase().select({ site: clinicSites, clinicName: tenants.name, logoObjectKey: tenants.logoObjectKey }).from(clinicSites)
    .innerJoin(tenants, eq(tenants.id, clinicSites.tenantId))
    .where(and(eq(clinicSites.slug, slug), eq(clinicSites.published, true), eq(tenants.active, true)));
  if (!found || !(await hasEntitlement(found.site.tenantId, 'clinic.website'))) return null;
  return found;
}
type LiveSite = NonNullable<Awaited<ReturnType<typeof liveSite>>>;

async function publicView({ site, clinicName, logoObjectKey }: LiveSite): Promise<ClinicSiteView> {
  const db = getDatabase();
  const [services, photos] = await Promise.all([
    db.select({ id: procedures.id, name: procedures.name, durationMinutes: procedures.durationMinutes, priceCents: procedures.priceCents, showPrice: clinicSiteServices.showPrice })
      .from(clinicSiteServices)
      .innerJoin(procedures, and(eq(procedures.tenantId, clinicSiteServices.tenantId), eq(procedures.id, clinicSiteServices.procedureId)))
      .where(and(eq(clinicSiteServices.tenantId, site.tenantId), eq(procedures.active, true)))
      .orderBy(asc(clinicSiteServices.position)),
    db.select({ id: clinicSitePhotos.id, alt: clinicSitePhotos.alt, width: clinicSitePhotos.width, height: clinicSitePhotos.height })
      .from(clinicSitePhotos).where(eq(clinicSitePhotos.tenantId, site.tenantId)).orderBy(asc(clinicSitePhotos.position)),
  ]);
  return {
    slug: site.slug,
    clinicName,
    logoUrl: logoUrl(logoObjectKey, `/public/sites/${site.slug}/logo`),
    logoPlate: site.logoPlate as SiteLogoPlate | null,
    title: site.title,
    description: site.description,
    about: site.about,
    theme: site.theme as SiteThemeId,
    hours: site.hours,
    address: site.address,
    instagram: site.instagram,
    whatsapp: site.whatsapp,
    services: services.map(({ showPrice, priceCents, ...service }) => ({ ...service, priceCents: showPrice ? priceCents : null })),
    photos: photos.map(({ id, ...photo }) => ({ url: `/public/sites/${site.slug}/photos/${id}`, ...photo })),
  };
}

async function sitePage(c: Context, view: ClinicSiteView, form: ClinicSiteForm | null, status: Status = 200) {
  const { html, csp } = renderClinicSite(view, { form, baseUrl: siteOrigin(), mode: 'public' });
  return c.body(html, status, headers(csp));
}

// --- Formulário -------------------------------------------------------------------------------------------------

type Values = { name: string; phone: string; service: string; message: string; consent: boolean };

function fromOtherSite(c: Context) {
  const fetchSite = c.req.header('sec-fetch-site');
  if (fetchSite) return fetchSite !== 'same-origin' && fetchSite !== 'none';
  const origin = c.req.header('origin');
  return !!origin && origin !== siteOrigin();
}

async function readValues(c: Context): Promise<Values & { honeypot: string; consentVersion: string }> {
  const body = new URLSearchParams(await c.req.text());
  return {
    name: oneLine(body.get('name') ?? ''),
    phone: oneLine(body.get('phone') ?? ''),
    service: body.get('service') ?? '',
    message: textBlock(body.get('message') ?? ''),
    consent: !!body.get('consent'),
    consentVersion: body.get('consentVersion') ?? '',
    honeypot: body.get(CLINIC_SITE_HONEYPOT) ?? '',
  };
}

function formErrors({ name, phone, message, consent }: Values) {
  const errors: NonNullable<ClinicSiteForm['errors']> = {};
  if (name.length < 2) errors.name = 'Informe seu nome.';
  else if (name.length > CLINIC_SITE_FORM_LIMITS.name) errors.name = `Use no máximo ${CLINIC_SITE_FORM_LIMITS.name} caracteres no nome.`;
  if (phone.length > CLINIC_SITE_FORM_LIMITS.phone || !normalizeWhatsappPhone(phone)) errors.phone = 'Informe o telefone com DDD, como (88) 99999-0000.';
  if (message.length > CLINIC_SITE_FORM_LIMITS.message) errors.message = `A mensagem pode ter até ${CLINIC_SITE_FORM_LIMITS.message} caracteres.`;
  if (!consent) errors.consent = 'Marque a autorização para enviar.';
  return errors;
}

/** Além do registro em `public_consents`, a data aparece para a equipe na oportunidade, junto da mensagem. */
function withConsent(message: string, now: Date) {
  const date = civilDateOf(now).split('-').reverse().join('/');
  return [message, `Autorizou o contato pelo formulário do site em ${date} às ${civilTimeOf(now)}.`].filter(Boolean).join('\n\n');
}

async function receiveInterest(c: Context) {
  const slug = c.req.param('slug')!;
  const found = await liveSite(slug);
  if (!found) return notFound(c);
  const { tenantId } = found.site;
  // Sem o CRM a página não tem formulário: volta a ela, sem gravar e sem dizer que enviou.
  if (!(await hasEntitlement(tenantId, 'crm.pipeline'))) return c.redirect(`/c/${slug}#contato`, 303);

  const { honeypot, consentVersion, ...values } = await readValues(c);
  const view = await publicView(found);
  const refused = (status: Status, errors: NonNullable<ClinicSiteForm['errors']>) => sitePage(c, view, { status: 'error', errors, values }, status);
  const sent = () => c.redirect(`/c/${slug}?enviado=1#contato`, 303);
  // Robô: recebe o mesmo que uma pessoa e nada é gravado.
  if (honeypot) return sent();
  const errors = formErrors(values);
  // Texto de outra versão (página aberta antes de uma mudança, ou campo adulterado): a caixa volta desmarcada.
  if (values.consent && !isLegalVersion(consentVersion)) {
    errors.consent = 'A Política de Privacidade mudou. Leia e marque novamente.';
    values.consent = false;
  }
  // Sem consentimento válido é 400; o resto do preenchimento, 422.
  if (Object.keys(errors).length) return refused(errors.consent ? 400 : 422, errors);
  const clinicWait = hitClinic(tenantId);
  if (clinicWait !== null) {
    c.header('retry-after', String(clinicWait));
    return refused(429, { form: 'Muitas tentativas. Aguarde alguns minutos e tente novamente.' });
  }
  try {
    await createSiteOpportunity(tenantId, {
      name: values.name,
      // Como o telefone dos pacientes: DDD e número, sem o código do país.
      phone: normalizeWhatsappPhone(values.phone)!.slice(2),
      procedureId: view.services.some((service) => service.id === values.service) ? values.service : undefined,
      message: withConsent(values.message, new Date()),
    }, consentVersion);
  } catch (error) {
    logFailure(c, error);
    return refused(503, { form: 'Não foi possível enviar agora. Tente novamente em instantes.' });
  }
  return sent();
}

/** Só o padrão da rota e o nome do erro: a mensagem do banco carrega o que o visitante digitou. */
const logFailure = (c: Context, error: unknown) => logger.error('clinic_site.request_failed', {
  route: routePath(c), method: c.req.method, errorName: error instanceof Error ? error.name : 'UnknownError',
});

// --- Rotas ------------------------------------------------------------------------------------------------------

async function image(c: Context, name: 'logo' | 'foto', key: (site: LiveSite) => Promise<string | null> | string | null) {
  const found = await liveSite(c.req.param('slug')!);
  if (!found) return notFound(c);
  try {
    return await serveImage(c, await key(found), name, cachedImage);
  } catch (error) {
    if ((error as { status?: number }).status === 404) return notFound(c);
    throw error;
  }
}

export const clinicSitePublic = new Hono()
  .get('/c/:slug', readLimit, async (c) => {
    const found = await liveSite(c.req.param('slug'));
    if (!found) return notFound(c);
    const form: ClinicSiteForm | null = await hasEntitlement(found.site.tenantId, 'crm.pipeline')
      ? { status: c.req.query('enviado') === '1' ? 'sent' : 'idle' }
      : null;
    return sitePage(c, await publicView(found), form);
  })
  .post(
    '/c/:slug',
    async (c, next) => {
      if (fromOtherSite(c)) return plainPage(c, 403, 'Envio recusado', 'Abra a página da clínica e envie o formulário por lá.');
      if (!c.req.header('content-type')?.toLowerCase().startsWith('application/x-www-form-urlencoded')) {
        return plainPage(c, 415, 'Envio recusado', 'Envie pelo formulário da página.');
      }
      await next();
    },
    // Antes do limite do corpo: sem `content-length`, ele lê o corpo para medir.
    formLimit,
    bodyLimit({ maxSize: FORM_BODY_LIMIT, onError: (c) => plainPage(c, 413, 'Envio grande demais', 'Volte e escreva uma mensagem menor.') }),
    receiveInterest,
  )
  // Qualquer outro caminho ou método sob `/c/` é o mesmo 404.
  .all('/c/*', notFound)
  .get('/public/sites/:slug/logo', readLimit, (c) => image(c, 'logo', (site) => site.logoObjectKey))
  .get('/public/sites/:slug/photos/:photoId', readLimit, (c) => image(c, 'foto', (site) => sitePhotoKey(site.site.tenantId, c.req.param('photoId'))))
  .onError((error, c) => {
    logFailure(c, error);
    const status = (error as { status?: number }).status === 503 ? 503 : 500;
    return plainPage(c, status, 'Página indisponível', 'Tente novamente em instantes.');
  });
