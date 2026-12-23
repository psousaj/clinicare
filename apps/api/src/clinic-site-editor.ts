/**
 * Editor do site da clínica (spec J, ADR 0016). Há uma só versão do conteúdo: num site publicado, salvar vale na hora;
 * a prévia mostra, pelo mesmo renderizador da página pública, o que ainda não foi salvo.
 *
 * Toda mudança trava o site da clínica até o fim da transação. A unicidade do endereço é do banco.
 */
import { Hono } from 'hono';
import { and, asc, eq, gt, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';
import { clinicSitePhotos, clinicSites, clinicSiteServices, clinicSiteSlugs, getDatabase, procedures, tenants } from '@clinicare/db';
import { normalizeWhatsappPhone } from '@clinicare/config/whatsapp';
import { clinicSession, type ClinicSession } from './auth-routes';
import { recordClinicAudit } from './clinic-audit';
import { renderClinicSite } from './clinic-site/render';
import { slugCandidates, slugProblem } from './clinic-site/slug';
import { DEFAULT_SITE_THEME, isSiteThemeId, type SiteThemeId } from './clinic-site/themes';
import { CLINIC_SITE_LIMITS, type ClinicSiteView, type SiteLogoPlate } from './clinic-site/types';
import { appUrl } from './email-delivery';
import { hasEntitlement, requireEntitlement } from './entitlements';
import { acceptedImage, discardImage, imageBodyLimit, logoUrl, serveImage, storeImage } from './identity-images';
import { inspectImage, stripImageMetadata } from './images';
import { isUuid } from './patients';

export const SITE_PHOTO_MAX_SIDE = 1600;
const ADDRESS_LIMIT = 200;
const ALT_LIMIT = 200;
/** Endereços que uma clínica pode acumular: o atual e os que já foram ao ar e continuam dela. */
const SLUG_LIMIT = 10;

type Database = ReturnType<typeof getDatabase>;
type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];
type Executor = Pick<Database, 'select'>;
type Fields = Record<string, string>;

const failure = (message: string, status: 400 | 404 | 409, code: string, fields?: Fields) =>
  Object.assign(new Error(message), { status, code, ...(fields ? { fields } : {}) });
const invalid = (fields: Fields) => failure('Revise os campos destacados.', 400, 'SITE_INVALID', fields);
const photoNotFound = () => failure('Foto não encontrada.', 404, 'SITE_PHOTO_NOT_FOUND');
const notSaved = () => failure('Salve o site antes de publicar.', 409, 'SITE_NOT_SAVED');
const slugTaken = () => failure('Este endereço já está em uso. Escolha outro.', 409, 'SITE_SLUG_TAKEN', { slug: 'Este endereço já está em uso.' });
const whatsappRequired = () => failure('O site no ar precisa de um WhatsApp.', 409, 'SITE_WHATSAPP_REQUIRED', { whatsapp: 'Informe o WhatsApp da clínica.' });
const photoLimit = () => failure(`O site aceita até ${CLINIC_SITE_LIMITS.photos} fotos.`, 409, 'SITE_PHOTO_LIMIT');

export const siteOrigin = () => appUrl('/').origin;

// --- Entrada ----------------------------------------------------------------------------------------------------

export type SiteContent = {
  title: string; description: string; about: string | null; theme: SiteThemeId; hours: string | null; address: string | null;
  instagram: string | null; whatsapp: string | null; logoPlate: SiteLogoPlate | null;
  services: Array<{ procedureId: string; showPrice: boolean }>;
};

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

/** Sem caracteres de controle (o PostgreSQL recusa o nulo) nem surrogates soltos. */
const printable = (value: string) => value.replace(/\r\n?/g, '\n').replace(/[^\P{Cc}\n]/gu, ' ').replace(/\p{Surrogate}/gu, '\uFFFD');
export const oneLine = (value: string) => printable(value).replace(/\n+/g, ' ').trim();
export const textBlock = (value: string) => printable(value).trim();

function text(input: Record<string, unknown>, field: string, limit: number, errors: Fields, clean = oneLine): string {
  const value = input[field];
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') { errors[field] = 'Envie um texto.'; return ''; }
  const cleaned = clean(value);
  if (cleaned.length > limit) errors[field] = `Use no máximo ${limit} caracteres.`;
  return cleaned;
}

function instagramUser(value: string, errors: Fields) {
  const user = value.replace(/^(https?:\/\/)?(www\.)?instagram\.com\//i, '').replace(/^@/, '').replace(/\/+$/, '').toLowerCase();
  if (!value) return null;
  if (!/^[a-z0-9._]{1,30}$/.test(user)) errors.instagram = 'Informe só o usuário do Instagram, com até 30 letras, números, pontos ou sublinhados.';
  return user;
}

function whatsappNumber(value: string, errors: Fields) {
  if (!value) return null;
  const phone = normalizeWhatsappPhone(value);
  if (!phone) errors.whatsapp = 'Informe um WhatsApp com DDD, como (88) 99999-0000.';
  return phone;
}

function serviceList(value: unknown, errors: Fields): SiteContent['services'] {
  if (!Array.isArray(value)) { errors.services = 'Envie a lista de procedimentos, mesmo vazia.'; return []; }
  if (value.length > CLINIC_SITE_LIMITS.services) { errors.services = `Escolha até ${CLINIC_SITE_LIMITS.services} procedimentos.`; return []; }
  const services = value.flatMap((item) => record(item) && typeof item.procedureId === 'string' && isUuid(item.procedureId)
    ? [{ procedureId: item.procedureId.toLowerCase(), showPrice: item.showPrice === true }]
    : []);
  if (services.length !== value.length) errors.services = 'Há um procedimento inválido na lista.';
  else if (new Set(services.map((service) => service.procedureId)).size !== services.length) errors.services = 'Um procedimento aparece mais de uma vez.';
  return services;
}

/** Os limites que o renderizador pede, conferidos no servidor. O endereço é tratado por quem chama. */
function parseContent(body: unknown): { input: Record<string, unknown>; content: SiteContent; errors: Fields } {
  if (!record(body)) throw failure('Dados do site inválidos.', 400, 'SITE_INVALID');
  const errors: Fields = {};
  const theme = body.theme ?? DEFAULT_SITE_THEME;
  if (!isSiteThemeId(theme)) errors.theme = 'Escolha uma das cores disponíveis.';
  const logoPlate = body.logoPlate ?? null;
  if (logoPlate !== null && logoPlate !== 'light' && logoPlate !== 'dark' && logoPlate !== 'mid') errors.logoPlate = 'Fundo da logo inválido.';
  const content: SiteContent = {
    title: text(body, 'title', CLINIC_SITE_LIMITS.title, errors),
    description: text(body, 'description', CLINIC_SITE_LIMITS.description, errors),
    about: text(body, 'about', CLINIC_SITE_LIMITS.about, errors, textBlock) || null,
    theme: theme as SiteThemeId,
    hours: text(body, 'hours', CLINIC_SITE_LIMITS.hours, errors, textBlock) || null,
    address: text(body, 'address', ADDRESS_LIMIT, errors) || null,
    instagram: instagramUser(text(body, 'instagram', 100, errors), errors),
    whatsapp: whatsappNumber(text(body, 'whatsapp', 40, errors), errors),
    logoPlate: logoPlate as SiteLogoPlate | null,
    services: serviceList(body.services, errors),
  };
  return { input: body, content, errors };
}

// --- Leituras ---------------------------------------------------------------------------------------------------

const lockSite = (tx: Transaction, tenantId: string) => tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`clinic-site:${tenantId}`}, 0))`);

async function readSite(executor: Executor, tenantId: string) {
  const [site] = await executor.select().from(clinicSites).where(eq(clinicSites.tenantId, tenantId));
  return site ?? null;
}

async function readClinic(tenantId: string) {
  const [clinic] = await getDatabase().select({ name: tenants.name, logoObjectKey: tenants.logoObjectKey }).from(tenants).where(eq(tenants.id, tenantId));
  return clinic!;
}

const photosOf = (executor: Executor, tenantId: string) => executor.select().from(clinicSitePhotos)
  .where(eq(clinicSitePhotos.tenantId, tenantId)).orderBy(asc(clinicSitePhotos.position));

const editorPhotoUrl = (id: string) => `/api/clinic/site/photos/${id}`;
const photoView = (photo: typeof clinicSitePhotos.$inferSelect) => ({ id: photo.id, url: editorPhotoUrl(photo.id), alt: photo.alt, width: photo.width, height: photo.height });
export const listSitePhotos = async (tenantId: string) => ({ photos: (await photosOf(getDatabase(), tenantId)).map(photoView) });

const catalogOf = (executor: Executor, tenantId: string, ids: string[]) => ids.length
  ? executor.select({ id: procedures.id, name: procedures.name, durationMinutes: procedures.durationMinutes, priceCents: procedures.priceCents, active: procedures.active })
    .from(procedures).where(and(eq(procedures.tenantId, tenantId), inArray(procedures.id, ids)))
  : Promise.resolve([]);

/** O endereço sugerido a partir do nome, entre os que ainda não são de outra clínica. */
async function suggestSlug(tenantId: string, clinicName: string) {
  const candidates = slugCandidates(clinicName);
  const taken = await getDatabase().select().from(clinicSiteSlugs).where(inArray(clinicSiteSlugs.slug, candidates));
  const others = new Set(taken.filter((row) => row.tenantId !== tenantId).map((row) => row.slug));
  return candidates.find((candidate) => !others.has(candidate)) ?? `clinica-${crypto.randomUUID().slice(0, 8)}`;
}

export async function getSiteDraft(tenantId: string) {
  const db = getDatabase();
  const [site, clinic, photos, interestForm] = await Promise.all([
    readSite(db, tenantId), readClinic(tenantId), photosOf(db, tenantId), hasEntitlement(tenantId, 'crm.pipeline'),
  ]);
  const chosen = await db.select().from(clinicSiteServices).where(eq(clinicSiteServices.tenantId, tenantId)).orderBy(asc(clinicSiteServices.position));
  const catalog = await catalogOf(db, tenantId, chosen.map((row) => row.procedureId));
  const slug = site?.slug ?? await suggestSlug(tenantId, clinic.name);
  return {
    saved: site !== null,
    published: site?.published ?? false,
    publicUrl: `${siteOrigin()}/c/${slug}`,
    /** Sem o CRM no plano, a página pública sai sem o formulário. */
    interestForm,
    clinic: { name: clinic.name, logoUrl: logoUrl(clinic.logoObjectKey) },
    site: {
      slug,
      title: site?.title ?? '',
      description: site?.description ?? '',
      about: site?.about ?? null,
      theme: (site?.theme ?? DEFAULT_SITE_THEME) as SiteThemeId,
      hours: site?.hours ?? null,
      address: site?.address ?? null,
      instagram: site?.instagram ?? null,
      whatsapp: site?.whatsapp ?? null,
      logoPlate: (site?.logoPlate ?? null) as SiteLogoPlate | null,
      services: chosen.map((row) => {
        const procedure = catalog.find((item) => item.id === row.procedureId)!;
        return {
          procedureId: row.procedureId, showPrice: row.showPrice,
          name: procedure.name, durationMinutes: procedure.durationMinutes, priceCents: procedure.priceCents, active: procedure.active,
        };
      }),
    },
    photos: photos.map(photoView),
  };
}

export async function checkSiteSlug(tenantId: string, value: unknown) {
  const slug = typeof value === 'string' ? value : '';
  let problem: 'invalid' | 'reserved' | 'taken' | null = slugProblem(slug);
  if (!problem) {
    const [owner] = await getDatabase().select({ tenantId: clinicSiteSlugs.tenantId }).from(clinicSiteSlugs).where(eq(clinicSiteSlugs.slug, slug));
    if (owner && owner.tenantId !== tenantId) problem = 'taken';
  }
  return { value: slug, available: !problem, problem, suggestion: problem ? await suggestSlug(tenantId, slug || (await readClinic(tenantId)).name) : null };
}

// --- Gravação ---------------------------------------------------------------------------------------------------

/** Procedimentos ativos do catálogo da clínica; o que já estava no site continua aceito mesmo se foi desativado. */
async function requireCatalog(executor: Executor, tenantId: string, services: SiteContent['services']) {
  const ids = services.map((service) => service.procedureId);
  const kept = new Set((await executor.select({ id: clinicSiteServices.procedureId }).from(clinicSiteServices)
    .where(eq(clinicSiteServices.tenantId, tenantId))).map((row) => row.id));
  const catalog = await catalogOf(executor, tenantId, ids);
  if (ids.some((id) => !catalog.some((procedure) => procedure.id === id && (procedure.active || kept.has(id))))) {
    throw invalid({ services: 'Há um procedimento que não está no catálogo ativo da clínica.' });
  }
  return catalog;
}

async function claimSlug(tx: Transaction, tenantId: string, slug: string) {
  // Na corrida, o `insert` espera a outra transação: quem chega depois encontra o dono gravado.
  const [claimed] = await tx.insert(clinicSiteSlugs).values({ slug, tenantId }).onConflictDoNothing({ target: clinicSiteSlugs.slug }).returning();
  if (!claimed) {
    const [owner] = await tx.select({ tenantId: clinicSiteSlugs.tenantId }).from(clinicSiteSlugs).where(eq(clinicSiteSlugs.slug, slug));
    if (owner?.tenantId !== tenantId) throw slugTaken();
    return;
  }
  // Só o que continua reservado: o rascunho que este substitui é liberado no fim da transação.
  const [{ total }] = await tx.select({ total: sql<number>`count(*)::int` }).from(clinicSiteSlugs)
    .where(and(eq(clinicSiteSlugs.tenantId, tenantId), or(isNotNull(clinicSiteSlugs.publishedAt), eq(clinicSiteSlugs.slug, slug)))) as [{ total: number }];
  if (total > SLUG_LIMIT) throw failure('A clínica já usou muitos endereços. Volte a um dos anteriores.', 409, 'SITE_SLUG_LIMIT', { slug: 'Limite de endereços atingido.' });
}

const markSlugPublished = (tx: Transaction, tenantId: string, slug: string) => tx.update(clinicSiteSlugs).set({ publishedAt: new Date() })
  .where(and(eq(clinicSiteSlugs.tenantId, tenantId), eq(clinicSiteSlugs.slug, slug), isNull(clinicSiteSlugs.publishedAt)));

export async function saveSite(actor: ClinicSession, body: unknown) {
  const { input, content, errors } = parseContent(body);
  const slug = typeof input.slug === 'string' ? input.slug.trim() : '';
  const problem = slugProblem(slug);
  if (problem) errors.slug = problem === 'reserved' ? 'Este endereço é reservado.' : 'Use de 3 a 40 letras minúsculas, números e hífens, sem hífen nas pontas ou repetido.';
  if (Object.keys(errors).length) throw invalid(errors);
  const { tenantId } = actor;
  const { services, ...fields } = content;
  await getDatabase().transaction(async (tx) => {
    await lockSite(tx, tenantId);
    const current = await readSite(tx, tenantId);
    await requireCatalog(tx, tenantId, services);
    if (current?.published && !fields.whatsapp) throw whatsappRequired();
    if (current?.slug !== slug) await claimSlug(tx, tenantId, slug);
    const values = { ...fields, slug, updatedAt: new Date() };
    await tx.insert(clinicSites).values({ tenantId, ...values }).onConflictDoUpdate({ target: clinicSites.tenantId, set: values });
    if (current?.published) await markSlugPublished(tx, tenantId, slug);
    // O endereço que nunca foi ao ar é liberado; o que já foi continua da clínica, para ninguém se passar por ela.
    if (current && current.slug !== slug) {
      await tx.delete(clinicSiteSlugs).where(and(eq(clinicSiteSlugs.tenantId, tenantId), eq(clinicSiteSlugs.slug, current.slug), isNull(clinicSiteSlugs.publishedAt)));
    }
    await tx.delete(clinicSiteServices).where(eq(clinicSiteServices.tenantId, tenantId));
    if (services.length) await tx.insert(clinicSiteServices).values(services.map((service, position) => ({ tenantId, position, ...service })));
    await recordClinicAudit(tx, {
      tenantId, actorUserId: actor.userId, action: 'site.update', targetType: 'clinic_site', targetId: tenantId,
      detail: { published: current?.published ?? false, slug, ...(current && current.slug !== slug ? { previousSlug: current.slug } : {}) },
    });
  });
  return getSiteDraft(tenantId);
}

export async function setSitePublished(actor: ClinicSession, published: boolean) {
  const { tenantId } = actor;
  await getDatabase().transaction(async (tx) => {
    await lockSite(tx, tenantId);
    const current = await readSite(tx, tenantId);
    if (!current) {
      if (published) throw notSaved();
      return;
    }
    if (current.published === published) return;
    if (published && !current.whatsapp) throw whatsappRequired();
    await tx.update(clinicSites).set({ published, updatedAt: new Date() }).where(eq(clinicSites.tenantId, tenantId));
    if (published) await markSlugPublished(tx, tenantId, current.slug);
    await recordClinicAudit(tx, {
      tenantId, actorUserId: actor.userId, action: published ? 'site.publish' : 'site.unpublish', targetType: 'clinic_site', targetId: tenantId, detail: { slug: current.slug },
    });
  });
  return getSiteDraft(tenantId);
}

// --- Fotos ------------------------------------------------------------------------------------------------------

export async function addSitePhoto(actor: ClinicSession, bytes: Uint8Array) {
  const { tenantId } = actor;
  const { type } = acceptedImage(bytes, SITE_PHOTO_MAX_SIDE);
  const clean = stripImageMetadata(bytes, type);
  const info = clean && inspectImage(clean);
  if (!clean || !info || 'rejection' in info) throw failure('O arquivo de imagem está incompleto ou corrompido.', 400, 'IMAGE_INVALID');
  // Conferido antes de enviar ao storage e de novo com o site travado.
  if ((await photosOf(getDatabase(), tenantId)).length >= CLINIC_SITE_LIMITS.photos) throw photoLimit();
  const objectKey = await storeImage(clean, info);
  try {
    await getDatabase().transaction(async (tx) => {
      await lockSite(tx, tenantId);
      const photos = await photosOf(tx, tenantId);
      if (photos.length >= CLINIC_SITE_LIMITS.photos) throw photoLimit();
      const id = crypto.randomUUID();
      await tx.insert(clinicSitePhotos).values({ id, tenantId, position: photos.length, width: info.width, height: info.height, objectKey });
      await recordClinicAudit(tx, { tenantId, actorUserId: actor.userId, action: 'site.photo.add', targetType: 'clinic_site_photo', targetId: id });
    });
  } catch (error) {
    await discardImage(objectKey);
    throw error;
  }
  return listSitePhotos(tenantId);
}

const onePhoto = (tenantId: string, id: string) => and(eq(clinicSitePhotos.tenantId, tenantId), eq(clinicSitePhotos.id, id));

export async function describeSitePhoto(actor: ClinicSession, id: string, body: unknown) {
  if (!isUuid(id)) throw photoNotFound();
  if (!record(body) || typeof body.alt !== 'string') throw invalid({ alt: 'Envie um texto.' });
  const alt = oneLine(body.alt);
  if (alt.length > ALT_LIMIT) throw invalid({ alt: `Use no máximo ${ALT_LIMIT} caracteres.` });
  const [updated] = await getDatabase().update(clinicSitePhotos).set({ alt }).where(onePhoto(actor.tenantId, id)).returning({ id: clinicSitePhotos.id });
  if (!updated) throw photoNotFound();
  return listSitePhotos(actor.tenantId);
}

export async function orderSitePhotos(actor: ClinicSession, body: unknown) {
  const ids = record(body) && Array.isArray(body.ids) ? body.ids : null;
  if (!ids) throw invalid({ ids: 'Envie a lista de fotos na ordem desejada.' });
  const { tenantId } = actor;
  await getDatabase().transaction(async (tx) => {
    await lockSite(tx, tenantId);
    const photos = await photosOf(tx, tenantId);
    if (ids.length !== photos.length || new Set(ids).size !== ids.length || photos.some((photo) => !ids.includes(photo.id))) {
      throw failure('As fotos mudaram. Recarregue e ordene de novo.', 409, 'SITE_PHOTOS_CHANGED');
    }
    for (const [position, id] of (ids as string[]).entries()) await tx.update(clinicSitePhotos).set({ position }).where(onePhoto(tenantId, id));
  });
  return listSitePhotos(tenantId);
}

export async function removeSitePhoto(actor: ClinicSession, id: string) {
  if (!isUuid(id)) throw photoNotFound();
  const { tenantId } = actor;
  const objectKey = await getDatabase().transaction(async (tx) => {
    await lockSite(tx, tenantId);
    const [removed] = await tx.delete(clinicSitePhotos).where(onePhoto(tenantId, id)).returning();
    if (!removed) throw photoNotFound();
    await tx.update(clinicSitePhotos).set({ position: sql`${clinicSitePhotos.position} - 1` })
      .where(and(eq(clinicSitePhotos.tenantId, tenantId), gt(clinicSitePhotos.position, removed.position)));
    await recordClinicAudit(tx, { tenantId, actorUserId: actor.userId, action: 'site.photo.remove', targetType: 'clinic_site_photo', targetId: id });
    return removed.objectKey;
  });
  // Só depois de o banco confirmar.
  await discardImage(objectKey);
  return listSitePhotos(tenantId);
}

export async function sitePhotoKey(tenantId: string, id: string) {
  if (!isUuid(id)) return null;
  const [photo] = await getDatabase().select({ objectKey: clinicSitePhotos.objectKey }).from(clinicSitePhotos).where(onePhoto(tenantId, id));
  return photo?.objectKey ?? null;
}

// --- Prévia -----------------------------------------------------------------------------------------------------

/** O HTML da página pública com os dados ainda não salvos e as fotos já enviadas. Não grava nada. */
export async function previewSite(tenantId: string, body: unknown) {
  const { input, content, errors } = parseContent(body);
  if (Object.keys(errors).length) throw invalid(errors);
  const db = getDatabase();
  const catalog = await requireCatalog(db, tenantId, content.services);
  const [site, clinic, photos, interestForm] = await Promise.all([
    readSite(db, tenantId), readClinic(tenantId), photosOf(db, tenantId), hasEntitlement(tenantId, 'crm.pipeline'),
  ]);
  const typed = typeof input.slug === 'string' ? input.slug.trim() : '';
  const view: ClinicSiteView = {
    ...content,
    slug: !slugProblem(typed) ? typed : site?.slug ?? await suggestSlug(tenantId, clinic.name),
    clinicName: clinic.name,
    logoUrl: logoUrl(clinic.logoObjectKey),
    services: content.services.flatMap(({ procedureId, showPrice }) => catalog
      .filter((procedure) => procedure.id === procedureId && procedure.active)
      .map((procedure) => ({ id: procedure.id, name: procedure.name, durationMinutes: procedure.durationMinutes, priceCents: showPrice ? procedure.priceCents : null }))),
    photos: photos.map(({ id, alt, width, height }) => ({ url: editorPhotoUrl(id), alt, width, height })),
  };
  return renderClinicSite(view, { form: interestForm ? { status: 'idle' } : null, baseUrl: siteOrigin(), mode: 'preview' });
}

// --- Rotas ------------------------------------------------------------------------------------------------------

/** Montado em `app.ts`, depois da guarda de `/api/*`: a permissão (`clinic.manage`) está em `permissions.ts`. */
export const clinicSiteEditor = new Hono()
  .use('/api/clinic/site/*', async (c, next) => {
    await requireEntitlement(clinicSession(c).tenantId, 'clinic.website');
    c.header('cache-control', 'no-store');
    await next();
  })
  .get('/api/clinic/site', async (c) => c.json(await getSiteDraft(clinicSession(c).tenantId)))
  .put('/api/clinic/site', async (c) => c.json(await saveSite(clinicSession(c), await c.req.json().catch(() => null))))
  .post('/api/clinic/site/publish', async (c) => c.json(await setSitePublished(clinicSession(c), true)))
  .post('/api/clinic/site/unpublish', async (c) => c.json(await setSitePublished(clinicSession(c), false)))
  .get('/api/clinic/site/slug', async (c) => c.json(await checkSiteSlug(clinicSession(c).tenantId, c.req.query('value'))))
  .post('/api/clinic/site/preview', async (c) => c.json(await previewSite(clinicSession(c).tenantId, await c.req.json().catch(() => null))))
  .post('/api/clinic/site/photos', imageBodyLimit, async (c) => c.json(await addSitePhoto(clinicSession(c), new Uint8Array(await c.req.arrayBuffer())), 201))
  .put('/api/clinic/site/photos/order', async (c) => c.json(await orderSitePhotos(clinicSession(c), await c.req.json().catch(() => null))))
  .get('/api/clinic/site/photos/:id', async (c) => serveImage(c, await sitePhotoKey(clinicSession(c).tenantId, c.req.param('id')), 'foto'))
  .patch('/api/clinic/site/photos/:id', async (c) => c.json(await describeSitePhoto(clinicSession(c), c.req.param('id'), await c.req.json().catch(() => null))))
  .delete('/api/clinic/site/photos/:id', async (c) => c.json(await removeSitePhoto(clinicSession(c), c.req.param('id'))));
