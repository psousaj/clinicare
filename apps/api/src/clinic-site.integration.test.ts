import { LEGAL_VERSION } from '@clinicare/config/legal';
import { afterAll, beforeAll, expect, it, spyOn } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { and, asc, eq, inArray } from 'drizzle-orm';
import {
  clinicAuditLog, clinicEntitlements, clinicSitePhotos, clinicSites, clinicSiteServices, clinicSiteSlugs, clinicSubscriptions,
  closeDatabase, crmOpportunities, crmOpportunityEvents, getDatabase, migrateDatabase, patients, platformAdmins, procedures, tenants, publicConsents,
} from '@clinicare/db';
import { app } from './app';
import { SITE_FORM_RATE, SITE_READ_RATE } from './clinic-site-public';
import * as crm from './crm';
import { gif, jpeg, png, svg, webp, webpExtended } from './image-fixtures';
import { MAX_IMAGE_BYTES } from './images';
import {
  addIntegrationMember, assertSafeIntegrationDatabase, cleanupIntegrationClinics, grantIntegrationPlan, integration,
  provisionIntegrationClinic, type IntegrationClinic,
} from './integration-support';
import { logger } from './logger';
import * as storageModule from './storage';
import { downloadObjectBytes, headObject, storage, ownsObjectKey } from './storage';
import { createWebApp } from './web-server';

type Headers_ = Record<string, string>;

const BASE = '/api/clinic/site';
const tenantIds: string[] = [];
let platformAdminId: string;
const previousAppUrl = process.env.PUBLIC_APP_URL;
const ORIGIN = 'https://app.exemplo.test';

const octet = () => 1 + Math.floor(Math.random() * 254);
const randomIp = () => `10.${octet()}.${octet()}.${octet()}`;
const uniqueSlug = (prefix = 'site') => `${prefix}-${crypto.randomUUID().slice(0, 8)}`;

async function call(headers: Headers_ | null, method: string, path: string, body?: unknown, extra: Headers_ = {}) {
  const raw = body instanceof Uint8Array;
  const response = await app.request(path, {
    method,
    headers: { ...headers, ...(raw ? { 'content-type': 'application/octet-stream' } : {}), ...extra },
    ...(body === undefined ? {} : { body: raw ? body as Uint8Array<ArrayBuffer> : typeof body === 'string' ? body : JSON.stringify(body) }),
  });
  const bytes = new Uint8Array(await response.arrayBuffer());
  const text = new TextDecoder().decode(bytes);
  let json: any = null;
  try { json = JSON.parse(text); } catch { /* HTML, imagem ou vazio */ }
  return { status: response.status, body: json, text, bytes, headers: response.headers };
}

async function clinic(label: string, plan: 'standard' | 'pro' | null = 'pro') {
  const created = await provisionIntegrationClinic(app, `site-${label}`);
  tenantIds.push(created.tenantId);
  if (plan) await grantIntegrationPlan(created.tenantId, plan);
  return created;
}

async function newProcedure(tenantId: string, name: string, priceCents = 15_000, active = true) {
  const id = crypto.randomUUID();
  await getDatabase().insert(procedures).values({ id, tenantId, name, active, durationMinutes: 45, priceCents, sessionSchema: { type: 'object', properties: {} } });
  return id;
}

const content = (overrides: Record<string, unknown> = {}) => ({
  slug: uniqueSlug(), title: 'Estética facial', description: 'Limpeza de pele com hora marcada.', about: 'Atendimento individual.', theme: 'vinho',
  hours: 'Segunda a sexta: 8h às 18h', address: 'Rua das Flores, 120', instagram: '@Estudio.Aurora', whatsapp: '(88) 99999-0000', logoPlate: null, services: [], ...overrides,
});

const save = (owner: IntegrationClinic, data: unknown) => call(owner.headers(), 'PUT', BASE, data);
const publish = (owner: IntegrationClinic) => call(owner.headers(), 'POST', `${BASE}/publish`);
const unpublish = (owner: IntegrationClinic) => call(owner.headers(), 'POST', `${BASE}/unpublish`);
const draft = async (owner: IntegrationClinic) => (await call(owner.headers(), 'GET', BASE)).body;
const upload = (owner: IntegrationClinic, bytes: Uint8Array = webp(1200, 900)) => call(owner.headers(), 'POST', `${BASE}/photos`, bytes);

/** Clínica Pró com o site no ar. */
async function liveClinic(label: string, overrides: Record<string, unknown> = {}) {
  const owner = await clinic(label);
  const data = content(overrides);
  expect((await save(owner, data)).status).toBe(200);
  expect((await publish(owner)).status).toBe(200);
  return { ...owner, slug: data.slug as string, data };
}

const getPage = (slug: string, query = '', extra: Headers_ = {}) => call(null, 'GET', `/c/${slug}${query}`, undefined, { 'x-forwarded-for': randomIp(), ...extra });

const FORM = { name: 'Marina Alves', phone: '(88) 98888-7777', message: 'Tenho horário às terças.', consent: '1', consentVersion: LEGAL_VERSION };
const submit = (slug: string, fields: Record<string, string> = FORM, extra: Headers_ = {}) => call(null, 'POST', `/c/${slug}`, new URLSearchParams(fields).toString(), {
  'content-type': 'application/x-www-form-urlencoded', 'x-forwarded-for': randomIp(), ...extra,
});

const opportunities = (tenantId: string) => getDatabase().select().from(crmOpportunities).where(eq(crmOpportunities.tenantId, tenantId)).orderBy(asc(crmOpportunities.createdAt));
const photoRows = (tenantId: string) => getDatabase().select().from(clinicSitePhotos).where(eq(clinicSitePhotos.tenantId, tenantId)).orderBy(asc(clinicSitePhotos.position));
const stored = (key: string) => headObject(key).then(() => true, () => false);

const revoke = (tenantId: string, featureId: string) => getDatabase().insert(clinicEntitlements)
  .values({ tenantId, featureId, mode: 'revoke', reason: 'Teste de integração', createdByAdminId: platformAdminId });

/** Tudo o que identifica uma resposta, menos o que muda a cada envio. */
const snapshot = (response: { status: number; text: string; headers: Headers }) => ({
  status: response.status, text: response.text, headers: Object.fromEntries([...response.headers].filter(([name]) => name !== 'date')),
});

/** Toda rota do editor, com um corpo válido. */
const editorRoutes = (): Array<[string, string, unknown?]> => {
  const id = crypto.randomUUID();
  return [
    ['GET', BASE], ['PUT', BASE, content()], ['POST', `${BASE}/publish`], ['POST', `${BASE}/unpublish`], ['GET', `${BASE}/slug?value=algum-nome`],
    ['POST', `${BASE}/preview`, content()], ['POST', `${BASE}/photos`, webp()], ['PUT', `${BASE}/photos/order`, { ids: [] }],
    ['GET', `${BASE}/photos/${id}`], ['PATCH', `${BASE}/photos/${id}`, { alt: 'x' }], ['DELETE', `${BASE}/photos/${id}`],
  ];
};

integration('site da clínica com PostgreSQL e storage', () => {
  beforeAll(async () => {
    assertSafeIntegrationDatabase();
    if (!storage) throw new Error('Os testes do site precisam do storage configurado.');
    process.env.PUBLIC_APP_URL = ORIGIN;
    await migrateDatabase();
    platformAdminId = (await getDatabase().insert(platformAdmins)
      .values({ name: 'Site operator', email: `site-operator-${crypto.randomUUID()}@example.test`, passwordHash: 'not-a-login' })
      .returning({ id: platformAdmins.id }))[0]!.id;
  });

  afterAll(async () => {
    if (previousAppUrl === undefined) delete process.env.PUBLIC_APP_URL; else process.env.PUBLIC_APP_URL = previousAppUrl;
    const db = getDatabase();
    if (tenantIds.length) {
      await db.delete(clinicEntitlements).where(inArray(clinicEntitlements.tenantId, tenantIds));
      for (const table of [publicConsents, crmOpportunityEvents, crmOpportunities, clinicSiteServices, procedures, patients]) {
        await db.delete(table).where(inArray(table.tenantId, tenantIds));
      }
      await cleanupIntegrationClinics(tenantIds);
    }
    await db.delete(platformAdmins).where(eq(platformAdmins.id, platformAdminId));
    await closeDatabase();
  });

  it('o editor é só do administrador de clínica com o site no plano', async () => {
    const owner = await clinic('roles');
    const standard = await clinic('standard', 'standard');
    const members = [await addIntegrationMember(app, owner.tenantId, 'professional'), await addIntegrationMember(app, owner.tenantId, 'reception')];
    for (const [method, path, body] of editorRoutes()) {
      for (const member of members) {
        expect([method, path, (await call(member.headers, method, path, body)).body?.code]).toEqual([method, path, 'CLINIC_PERMISSION_REQUIRED']);
      }
      const denied = await call(standard.headers(), method, path, body);
      expect([method, path, denied.status, denied.body?.code]).toEqual([method, path, 403, 'SAAS_CAPABILITY_REQUIRED']);
      expect((await call(null, method, path, body)).status).toBe(401);
    }
    expect(await getDatabase().select().from(clinicSites).where(inArray(clinicSites.tenantId, [owner.tenantId, standard.tenantId]))).toEqual([]);
  });

  it('antes de salvar, sugere um endereço livre e confere os digitados', async () => {
    const owner = await clinic('slug-check');
    const other = await liveClinic('slug-check-other');
    const initial = await draft(owner);
    expect(initial).toMatchObject({ saved: false, published: false, interestForm: true, photos: [], site: { theme: 'rosa', services: [], whatsapp: null } });
    expect(initial.site.slug).toMatch(/^integration-site-slug-check/);
    expect(initial.publicUrl).toBe(`${ORIGIN}/c/${initial.site.slug}`);
    const check = async (value: string) => (await call(owner.headers(), 'GET', `${BASE}/slug?value=${encodeURIComponent(value)}`)).body;
    expect(await check('a-')).toMatchObject({ available: false, problem: 'invalid' });
    expect(await check('suporte')).toMatchObject({ available: false, problem: 'reserved', suggestion: 'clinica-suporte' });
    expect(await check(other.slug)).toMatchObject({ available: false, problem: 'taken' });
    const free = uniqueSlug();
    expect(await check(free)).toEqual({ value: free, available: true, problem: null, suggestion: null });
  });

  it('confere no servidor cada limite e devolve o erro por campo', async () => {
    const owner = await clinic('limits');
    const ids = await Promise.all(Array.from({ length: 25 }, (_, index) => newProcedure(owner.tenantId, `Procedimento ${index}`)));
    const services = (count: number) => ids.slice(0, count).map((procedureId) => ({ procedureId, showPrice: true }));
    const atLimit = { title: 't'.repeat(80), description: 'd'.repeat(200), about: 'a'.repeat(2000), hours: 'h'.repeat(500), address: 'e'.repeat(200), services: services(24) };
    expect((await save(owner, content(atLimit))).status).toBe(200);

    const cases: Array<[string, unknown]> = [
      ['title', 't'.repeat(81)], ['description', 'd'.repeat(201)], ['about', 'a'.repeat(2001)], ['hours', 'h'.repeat(501)], ['address', 'e'.repeat(201)],
      ['services', services(25)], ['services', [...services(1), ...services(1)]], ['services', [{ procedureId: 'x' }]], ['services', undefined],
      ['instagram', 'não é usuário'], ['instagram', 'a'.repeat(31)], ['whatsapp', '123'], ['whatsapp', '+1 202 555 0100'], ['theme', 'verde'], ['logoPlate', 'pink'], ['title', 12],
      ['slug', 'admin'], ['slug', 'Com-Maiúscula'], ['slug', ''],
    ];
    for (const [field, value] of cases) {
      const response = await save(owner, content({ [field]: value }));
      expect([field, response.status, response.body.code, Object.keys(response.body.fields ?? {})]).toEqual([field, 400, 'SITE_INVALID', [field]]);
    }
    for (const body of [null, [], 'x']) expect((await save(owner, body)).status).toBe(400);
    expect((await draft(owner)).site.title).toBe('t'.repeat(80));
  });

  it('normaliza o que foi digitado e guarda o que o banco aceita', async () => {
    const owner = await clinic('normalize');
    const saved = await save(owner, content({
      title: '  Linha\u0000 um\n dois ', about: 'um\r\ndois\u0007', instagram: 'https://www.instagram.com/Estudio_Aurora/', whatsapp: '+55 (88) 99999-0000',
    }));
    expect(saved.status).toBe(200);
    expect(saved.body.site).toMatchObject({ title: 'Linha  um  dois', about: 'um\ndois', instagram: 'estudio_aurora', whatsapp: '5588999990000' });
  });

  it('publicar exige site salvo com WhatsApp, e o site no ar não pode perdê-lo', async () => {
    const owner = await clinic('publish');
    expect((await publish(owner)).body.code).toBe('SITE_NOT_SAVED');
    expect((await unpublish(owner)).status).toBe(200);
    const data = content({ whatsapp: null });
    await save(owner, data);
    expect((await publish(owner)).body).toMatchObject({ code: 'SITE_WHATSAPP_REQUIRED', fields: { whatsapp: expect.any(String) } });
    await save(owner, { ...data, whatsapp: '88999990000' });
    expect((await publish(owner)).body.published).toBe(true);
    expect((await publish(owner)).body.published).toBe(true);
    const refused = await save(owner, { ...data, title: 'Sem telefone' });
    expect([refused.status, refused.body.code]).toEqual([409, 'SITE_WHATSAPP_REQUIRED']);
    expect((await draft(owner)).site.title).toBe(data.title);
    // Salvar um site publicado vale na hora.
    await save(owner, { ...data, whatsapp: '88999990000', title: 'Título novo no ar' });
    expect((await getPage(data.slug)).text).toContain('Título novo no ar');
    expect((await unpublish(owner)).body.published).toBe(false);
    expect((await getPage(data.slug)).status).toBe(404);
    const actions = await getDatabase().select({ action: clinicAuditLog.action }).from(clinicAuditLog)
      .where(and(eq(clinicAuditLog.tenantId, owner.tenantId), inArray(clinicAuditLog.action, ['site.publish', 'site.unpublish'])));
    expect(actions.map((row) => row.action).sort()).toEqual(['site.publish', 'site.unpublish']);
  });

  it('o endereço é único mesmo em corrida', async () => {
    const [first, second] = [await clinic('race-a'), await clinic('race-b')];
    for (let round = 0; round < 6; round += 1) {
      const slug = uniqueSlug('corrida');
      const responses = await Promise.all([save(first, content({ slug })), save(second, content({ slug }))]);
      expect(responses.map((response) => response.status).sort()).toEqual([200, 409]);
      const refused = responses.find((response) => response.status === 409)!;
      expect(refused.body).toMatchObject({ code: 'SITE_SLUG_TAKEN', fields: { slug: expect.any(String) } });
      expect(await getDatabase().select().from(clinicSiteSlugs).where(eq(clinicSiteSlugs.slug, slug))).toHaveLength(1);
    }
  });

  it('endereço que já foi ao ar continua da clínica; o que nunca foi é liberado', async () => {
    const owner = await liveClinic('rename');
    const other = await clinic('rename-other');
    const next = uniqueSlug();
    expect((await save(owner, { ...owner.data, slug: next })).status).toBe(200);
    expect((await getPage(owner.slug)).status).toBe(404);
    expect((await getPage(next)).status).toBe(200);
    expect((await save(other, content({ slug: owner.slug }))).body.code).toBe('SITE_SLUG_TAKEN');
    expect((await save(owner, { ...owner.data, slug: owner.slug })).status).toBe(200);
    expect((await getPage(owner.slug)).status).toBe(200);

    const draftOnly = uniqueSlug();
    await save(other, content({ slug: draftOnly }));
    await save(other, content());
    expect((await save(owner, { ...owner.data, slug: draftOnly })).status).toBe(200);

    // Há um teto de endereços por clínica.
    const statuses: string[] = [];
    for (let index = 0; index < 10; index += 1) statuses.push((await save(owner, { ...owner.data, slug: uniqueSlug() })).body.code ?? 'ok');
    // Três já foram ao ar (o original, o segundo e o que o outro liberou); cabem mais sete.
    expect(statuses).toEqual([...Array(7).fill('ok'), ...Array(3).fill('SITE_SLUG_LIMIT')]);
    await unpublish(owner);
    // Um rascunho no lugar de outro não soma, mas o teto continua valendo.
    expect((await save(owner, { ...owner.data, slug: uniqueSlug() })).body.code).toBe('SITE_SLUG_LIMIT');
    await publish(owner);
    expect(await getDatabase().select().from(clinicSiteSlugs).where(eq(clinicSiteSlugs.tenantId, owner.tenantId))).toHaveLength(10);
    expect((await save(owner, { ...owner.data, slug: owner.slug })).status).toBe(200);
  });

  it('uma clínica não alcança procedimentos nem fotos de outra', async () => {
    const mine = await liveClinic('isolation-mine');
    const theirs = await liveClinic('isolation-theirs');
    const foreign = await newProcedure(theirs.tenantId, 'Procedimento alheio');
    const refused = await save(mine, { ...mine.data, services: [{ procedureId: foreign, showPrice: true }] });
    expect([refused.status, Object.keys(refused.body.fields)]).toEqual([400, ['services']]);
    expect((await call(mine.headers(), 'POST', `${BASE}/preview`, { ...mine.data, services: [{ procedureId: foreign }] })).status).toBe(400);
    // O banco também recusa: a chave do procedimento é composta por clínica.
    const forced = getDatabase().insert(clinicSiteServices).values({ tenantId: mine.tenantId, procedureId: foreign, position: 0 });
    expect(await forced.then(() => 'gravado', (error: { cause?: { code?: string } }) => error.cause?.code)).toBe('23503');

    const photo = (await upload(theirs)).body.photos[0];
    for (const [method, body] of [['GET'], ['PATCH', { alt: 'meu' }], ['DELETE']] as Array<[string, unknown?]>) {
      expect((await call(mine.headers(), method, `${BASE}/photos/${photo.id}`, body)).status).toBe(404);
    }
    const own = (await upload(mine)).body.photos[0];
    expect((await call(mine.headers(), 'PUT', `${BASE}/photos/order`, { ids: [photo.id] })).body.code).toBe('SITE_PHOTOS_CHANGED');
    expect((await getPage(mine.slug, '')).text).not.toContain(photo.id);
    expect((await call(null, 'GET', `/public/sites/${mine.slug}/photos/${photo.id}`)).status).toBe(404);
    expect((await call(null, 'GET', `/public/sites/${theirs.slug}/photos/${own.id}`)).status).toBe(404);
    expect((await call(null, 'GET', `/public/sites/${theirs.slug}/photos/${photo.id}`)).status).toBe(200);
  });

  it('a página pública sai com cabeçalhos estritos, endereço da configuração e nada interno', async () => {
    const owner = await clinic('page');
    const visible = await newProcedure(owner.tenantId, 'Limpeza de pele', 15_000);
    const hidden = await newProcedure(owner.tenantId, 'Peeling químico', 98_700);
    const data = content({ services: [{ procedureId: visible, showPrice: true }, { procedureId: hidden, showPrice: false }] });
    await save(owner, data);
    await publish(owner);
    await getDatabase().update(tenants).set({ cnpj: '11222333000181', phone: '8833334444', address: 'Endereço fiscal interno' }).where(eq(tenants.id, owner.tenantId));

    const page = await getPage(data.slug, '', { host: 'evil.example', 'x-forwarded-host': 'evil.example' });
    expect(page.status).toBe(200);
    expect(page.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(page.headers.get('cache-control')).toBe('no-store');
    expect(page.headers.get('x-content-type-options')).toBe('nosniff');
    expect(page.headers.get('referrer-policy')).toBe('same-origin');
    expect(page.headers.get('x-frame-options')).toBe('SAMEORIGIN');
    const csp = page.headers.get('content-security-policy')!;
    for (const directive of ["default-src 'none'", "form-action 'self'", "frame-ancestors 'self'", "base-uri 'none'"]) expect(csp).toContain(directive);
    expect(csp).toMatch(/style-src 'sha256-/);
    expect(page.headers.get('x-robots-tag')).toBeNull();
    expect(page.text).toContain(`<link rel="canonical" href="${ORIGIN}/c/${data.slug}">`);
    expect(page.text).toContain(`<form method="post" action="/c/${data.slug}#contato"`);
    const visibleText = page.text.replaceAll('\u00a0', ' ');
    expect(visibleText).toContain('R$ 150,00');
    expect(visibleText).not.toContain('987,00');
    expect(visibleText).toContain('Peeling químico');
    for (const secret of ['evil.example', owner.tenantId, owner.email, '11222333000181', '3333', 'Endereço fiscal interno', 'logo_object_key']) expect(page.text).not.toContain(secret);
    expect(page.text).not.toContain('<script');

    const head = await call(null, 'HEAD', `/c/${data.slug}`);
    expect([head.status, head.text, head.headers.get('content-security-policy')]).toEqual([200, '', csp]);
    expect((await getPage(data.slug, '?enviado=1')).text).toContain('Contato enviado');

    // Procedimento desativado sai da página, e continua aceito no que já estava salvo.
    await getDatabase().update(procedures).set({ active: false }).where(eq(procedures.id, hidden));
    expect((await getPage(data.slug)).text).not.toContain('Peeling químico');
    expect((await save(owner, data)).status).toBe(200);
    expect((await draft(owner)).site.services.map((service: any) => service.active)).toEqual([true, false]);
  });

  it('conteúdo hostil chega à página só como texto', async () => {
    const attack = '"><script>alert(1)</script></style><img src=x onerror=alert(1)>';
    const owner = await clinic('hostile');
    const procedureId = await newProcedure(owner.tenantId, attack);
    await getDatabase().update(tenants).set({ name: attack }).where(eq(tenants.id, owner.tenantId));
    const data = content({ title: attack.slice(0, 80), description: attack, about: attack, hours: attack, address: attack, services: [{ procedureId, showPrice: true }] });
    expect((await save(owner, data)).status).toBe(200);
    await publish(owner);
    const photo = (await upload(owner)).body.photos[0];
    expect((await call(owner.headers(), 'PATCH', `${BASE}/photos/${photo.id}`, { alt: attack })).status).toBe(200);
    const pages = [
      (await getPage(data.slug)).text,
      (await submit(data.slug, { name: attack, phone: attack, message: attack, service: attack })).text,
      (await call(owner.headers(), 'POST', `${BASE}/preview`, data)).body.html as string,
    ];
    for (const page of pages) {
      const tags: string[] = [];
      const attributes: string[] = [];
      await new HTMLRewriter().on('*', { element(element) { tags.push(element.tagName); attributes.push(...[...element.attributes].map(([name]) => name!)); } }).transform(new Response(page)).text();
      expect(tags).not.toContain('script');
      expect(attributes.filter((name) => /^on/.test(name))).toEqual([]);
      expect(page.match(/<\/style>/g)).toHaveLength(1);
      expect(page).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    }
  });

  it('todos os motivos de não haver página dão exatamente o mesmo 404', async () => {
    const never = uniqueSlug('nunca');
    const draftOnly = await clinic('404-draft');
    const draftData = content();
    await save(draftOnly, draftData);
    const unpublished = await liveClinic('404-unpublished');
    await unpublish(unpublished);
    const inactive = await liveClinic('404-inactive');
    await getDatabase().update(tenants).set({ active: false }).where(eq(tenants.id, inactive.tenantId));
    const downgraded = await liveClinic('404-downgraded');
    await getDatabase().delete(clinicSubscriptions).where(eq(clinicSubscriptions.tenantId, downgraded.tenantId));
    const revoked = await liveClinic('404-revoked');
    await revoke(revoked.tenantId, 'clinic.website');
    const renamed = await liveClinic('404-renamed');
    await save(renamed, { ...renamed.data, slug: uniqueSlug() });

    const slugs = [never, draftData.slug, unpublished.slug, inactive.slug, downgraded.slug, revoked.slug, renamed.slug, 'admin', 'INVÁLIDO', 'a'.repeat(200)];
    const reference = {
      get: snapshot(await getPage(never)),
      post: snapshot(await submit(never)),
      head: snapshot(await call(null, 'HEAD', `/c/${never}`)),
      image: snapshot(await call(null, 'GET', `/public/sites/${never}/logo`)),
    };
    expect(reference.get.status).toBe(404);
    expect(reference.get.headers).toMatchObject({ 'cache-control': 'no-store', 'x-robots-tag': 'noindex', 'x-content-type-options': 'nosniff', 'content-type': 'text/html; charset=utf-8' });
    expect(reference.get.text).toContain('<meta name="robots" content="noindex">');
    expect(reference.post).toEqual(reference.get);
    expect(reference.image).toEqual(reference.get);
    for (const slug of slugs) {
      const path = encodeURIComponent(slug);
      expect([slug, snapshot(await getPage(path))]).toEqual([slug, reference.get]);
      expect([slug, snapshot(await submit(path))]).toEqual([slug, reference.post]);
      expect([slug, snapshot(await call(null, 'HEAD', `/c/${path}`))]).toEqual([slug, reference.head]);
      expect([slug, snapshot(await call(null, 'GET', `/public/sites/${path}/logo`))]).toEqual([slug, reference.image]);
    }
    for (const path of [`/c/${unpublished.slug}/`, `/c/${unpublished.slug}/x`, '/c/a/b']) expect(snapshot(await call(null, 'GET', path))).toEqual(reference.get);
    expect((await call(null, 'PUT', `/c/${never}`)).text).toBe(reference.get.text);
    expect(await opportunities(inactive.tenantId)).toEqual([]);
    expect(await opportunities(downgraded.tenantId)).toEqual([]);
  });

  it('fotos: formato e dimensões vêm do arquivo, sem metadados, até oito', async () => {
    const owner = await clinic('photos');
    const rejected: Array<[Uint8Array, number, string]> = [
      [svg(), 400, 'IMAGE_UNSUPPORTED'], [gif(), 400, 'IMAGE_UNSUPPORTED'], [png().subarray(0, 30), 400, 'IMAGE_INVALID'],
      [webp(1601, 10), 400, 'IMAGE_DIMENSIONS_EXCEEDED'], [png(10, 1601), 400, 'IMAGE_DIMENSIONS_EXCEEDED'], [png(16, 16, MAX_IMAGE_BYTES), 413, 'IMAGE_TOO_LARGE'],
    ];
    for (const [bytes, status, code] of rejected) {
      const response = await upload(owner, bytes);
      expect([response.status, response.body.code]).toEqual([status, code]);
    }
    expect(await photoRows(owner.tenantId)).toEqual([]);

    const clean = jpeg(1600, 900);
    const secret = Buffer.from('Exif\0\0GPS-SEGREDO', 'latin1');
    const dirty = Uint8Array.from([...clean.subarray(0, 2), 0xff, 0xe1, 0, secret.length + 2, ...secret, ...clean.subarray(2)]);
    const added = await upload(owner, dirty);
    expect(added.status).toBe(201);
    expect(added.body.photos).toEqual([{ id: expect.any(String), url: expect.stringMatching(/^\/api\/clinic\/site\/photos\//), alt: '', width: 1600, height: 900 }]);
    const [row] = await photoRows(owner.tenantId);
    expect(ownsObjectKey({ tenantId: owner.tenantId, kind: 'site' }, row!.objectKey)).toBe(true);
    expect(await downloadObjectBytes(row!.objectKey)).toEqual(clean);
    const served = await call(owner.headers(), 'GET', added.body.photos[0].url);
    expect([served.status, served.headers.get('content-type'), served.headers.get('cache-control'), served.bytes]).toEqual([200, 'image/jpeg', 'private, no-cache', clean]);

    // Envios simultâneos não passam de oito, e o que foi recusado não sobra no storage.
    const written: string[] = [];
    const original = storage!.send.bind(storage);
    const spy = spyOn(storage!, 'send').mockImplementation(((input: any) => {
      if (input.constructor.name === 'PutObjectCommand') written.push(input.input.Key);
      return original(input);
    }) as any);
    let responses;
    try {
      responses = await Promise.all(Array.from({ length: 10 }, (_, index) => upload(owner, index % 2 ? png(800, 600) : webpExtended(600, 800))));
    } finally {
      spy.mockRestore();
    }
    expect(responses.filter((response) => response.status === 201)).toHaveLength(7);
    expect(new Set(responses.filter((response) => response.status !== 201).map((response) => response.body.code))).toEqual(new Set(['SITE_PHOTO_LIMIT']));
    const rows = await photoRows(owner.tenantId);
    expect(rows.map((photo) => photo.position)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    const kept = new Set(rows.map((photo) => photo.objectKey));
    for (const key of written) expect(await stored(key)).toBe(kept.has(key));
    expect((await upload(owner)).body.code).toBe('SITE_PHOTO_LIMIT');

    const ids = rows.map((photo) => photo.id).reverse();
    const ordered = await call(owner.headers(), 'PUT', `${BASE}/photos/order`, { ids });
    expect(ordered.body.photos.map((photo: any) => photo.id)).toEqual(ids);
    for (const bad of [ids.slice(1), [...ids.slice(1), ids[1]], 'x']) {
      expect((await call(owner.headers(), 'PUT', `${BASE}/photos/order`, { ids: bad })).status).toBeOneOf([400, 409]);
    }
    expect((await call(owner.headers(), 'PATCH', `${BASE}/photos/${ids[0]}`, { alt: ' Recepção\nda clínica ' })).body.photos[0].alt).toBe('Recepção da clínica');
    expect((await call(owner.headers(), 'PATCH', `${BASE}/photos/${ids[0]}`, { alt: 'a'.repeat(201) })).status).toBe(400);

    const removedKey = rows.find((photo) => photo.id === ids[2])!.objectKey;
    const remaining = await call(owner.headers(), 'DELETE', `${BASE}/photos/${ids[2]}`);
    expect(remaining.body.photos.map((photo: any) => photo.id)).toEqual(ids.filter((id) => id !== ids[2]));
    expect((await photoRows(owner.tenantId)).map((photo) => photo.position)).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(await stored(removedKey)).toBe(false);
    expect((await call(owner.headers(), 'DELETE', `${BASE}/photos/${ids[2]}`)).status).toBe(404);
  });

  it('foto e logo só são públicas com o site no ar, e despublicar vale na hora', async () => {
    const owner = await clinic('visibility');
    const data = content();
    await save(owner, data);
    await call(owner.headers(), 'PUT', '/api/clinic/logo', png());
    const photo = (await upload(owner)).body.photos[0];
    const photoPath = `/public/sites/${data.slug}/photos/${photo.id}`;
    const logoPath = `/public/sites/${data.slug}/logo`;
    for (const path of [photoPath, logoPath]) expect((await call(null, 'GET', path)).status).toBe(404);
    expect((await call(owner.headers(), 'GET', photo.url)).status).toBe(200);
    expect((await call(null, 'GET', photo.url)).status).toBe(401);

    await publish(owner);
    const page = (await getPage(data.slug)).text;
    expect(page).toContain(`src="${photoPath}"`);
    expect(page).toContain(`src="${logoPath}?v=`);
    expect(page).toContain(`<meta property="og:image" content="${ORIGIN}${photoPath}">`);
    const served = await call(null, 'GET', photoPath);
    expect([served.status, served.headers.get('cache-control'), served.headers.get('x-content-type-options')]).toEqual([200, 'private, no-cache', 'nosniff']);
    const etag = served.headers.get('etag')!;
    expect((await call(null, 'GET', photoPath, undefined, { 'if-none-match': etag })).status).toBe(304);
    expect((await call(null, 'GET', logoPath)).status).toBe(200);
    // O fundo medido vale para a logo em que foi medido.
    await save(owner, { ...data, logoPlate: 'dark' });
    expect((await getPage(data.slug)).text).toContain('<span class="logo dark">');
    await call(owner.headers(), 'PUT', '/api/clinic/logo', webp(64, 64));
    expect((await getPage(data.slug)).text).toContain('<span class="logo sem-medida">');

    await unpublish(owner);
    for (const path of [photoPath, logoPath]) expect((await call(null, 'GET', path, undefined, { 'if-none-match': etag })).status).toBe(404);
  });

  it('a prévia usa o mesmo renderizador com dados não salvos e não grava', async () => {
    const owner = await clinic('preview');
    const procedureId = await newProcedure(owner.tenantId, 'Drenagem', 20_000);
    const photo = (await upload(owner)).body.photos[0];
    const response = await call(owner.headers(), 'POST', `${BASE}/preview`, content({ title: 'Ainda não salvo', services: [{ procedureId, showPrice: true }] }));
    expect(response.status).toBe(200);
    expect(Object.keys(response.body).sort()).toEqual(['csp', 'html']);
    for (const part of ['Ainda não salvo', 'Drenagem', 'noindex', `src="${photo.url}"`, 'Tenho interesse']) expect(response.body.html).toContain(part);
    expect(response.body.html).not.toContain('action=');
    expect(response.body.csp).toContain("form-action 'none'");
    // O endereço incompleto não impede a prévia.
    expect((await call(owner.headers(), 'POST', `${BASE}/preview`, content({ slug: '' }))).status).toBe(200);
    expect((await call(owner.headers(), 'POST', `${BASE}/preview`, content({ title: 't'.repeat(81) }))).body.fields.title).toBeDefined();
    expect(await draft(owner)).toMatchObject({ saved: false });
    await revoke(owner.tenantId, 'crm.pipeline');
    expect((await call(owner.headers(), 'POST', `${BASE}/preview`, content())).body.html).not.toContain('<form');
  });

  it('o interesse vira oportunidade com o consentimento datado, sem consultar pacientes', async () => {
    const owner = await liveClinic('interest');
    const procedureId = await newProcedure(owner.tenantId, 'Peeling');
    const unlisted = await newProcedure(owner.tenantId, 'Não está no site');
    await save(owner, { ...owner.data, services: [{ procedureId, showPrice: false }] });
    expect((await call(owner.headers(), 'POST', '/api/patients', { fullName: 'Paciente Antigo', phone: '88977776666' })).status).toBe(201);

    const response = await submit(owner.slug, { ...FORM, service: procedureId });
    expect([response.status, response.headers.get('location'), response.text]).toEqual([303, `/c/${owner.slug}?enviado=1#contato`, '']);
    // Telefone de paciente e de desconhecido recebem a mesma resposta.
    const known = await submit(owner.slug, { ...FORM, phone: '(88) 97777-6666', service: unlisted, message: '' });
    expect(snapshot(known)).toEqual(snapshot(response));

    const rows = await opportunities(owner.tenantId);
    expect(rows.map((row) => [row.name, row.origin, row.stage, row.procedureId, row.patientId])).toEqual([
      ['Marina Alves', 'site', 'new', procedureId, null], ['Marina Alves', 'site', 'new', null, null],
    ]);
    expect(crm.revealOpportunityField(rows[0]!, 'phone')).toBe('88988887777');
    expect(crm.revealOpportunityField(rows[0]!, 'notes')).toMatch(/^Tenho horário às terças\.\n\nAutorizou o contato pelo formulário do site em \d{2}\/\d{2}\/\d{4} às \d{2}:\d{2}\.$/);
    expect(crm.revealOpportunityField(rows[1]!, 'notes')).toMatch(/^Autorizou o contato pelo formulário do site em /);
  });

  it('erros por campo mantêm o que foi digitado; sem consentimento não grava', async () => {
    const owner = await liveClinic('errors');
    const empty = await submit(owner.slug, { name: 'A', phone: '123', message: 'x'.repeat(501) });
    expect(empty.status).toBe(400);
    expect(empty.headers.get('cache-control')).toBe('no-store');
    expect(empty.headers.get('content-security-policy')).toContain("form-action 'self'");
    for (const id of ['e-name', 'e-phone', 'e-message', 'e-consent']) expect(empty.text).toContain(`id="${id}"`);
    expect(empty.text).toContain('value="123"');
    expect(empty.text).toContain('value="A"');

    const noConsent = await submit(owner.slug, { name: FORM.name, phone: FORM.phone, message: FORM.message });
    expect([noConsent.status, noConsent.text.includes('id="e-consent"'), noConsent.text.includes('id="e-phone"')]).toEqual([400, true, false]);
    expect(noConsent.text).toContain(`value="${FORM.name}"`);
    expect(noConsent.text).toContain(`${FORM.message}</textarea>`);
    // Com o consentimento, o erro que resta é de preenchimento.
    expect((await submit(owner.slug, { ...FORM, phone: '123' })).status).toBe(422);
    // Versão de texto que não foi publicada: a caixa volta desmarcada.
    const stale = await submit(owner.slug, { ...FORM, consentVersion: '2000-01-01' });
    expect([stale.status, stale.text.includes('id="e-consent"'), /name="consent"[^>]*checked/.test(stale.text)]).toEqual([400, true, false]);
    expect(await opportunities(owner.tenantId)).toEqual([]);
  });

  it('o honeypot finge sucesso e não grava', async () => {
    const owner = await liveClinic('honeypot');
    const response = await submit(owner.slug, { ...FORM, website: 'http://spam.example' });
    expect([response.status, response.headers.get('location')]).toEqual([303, `/c/${owner.slug}?enviado=1#contato`]);
    expect(snapshot(await submit(owner.slug, { website: 'x' }))).toEqual(snapshot(response));
    expect(await opportunities(owner.tenantId)).toEqual([]);
  });

  it('envio de outro site, com outro tipo de corpo ou grande demais é recusado', async () => {
    const owner = await liveClinic('cross');
    for (const extra of [{ 'sec-fetch-site': 'cross-site' }, { 'sec-fetch-site': 'same-site' }, { origin: 'https://evil.example' }, { origin: 'null' }] as Headers_[]) {
      expect((await submit(owner.slug, FORM, extra)).status).toBe(403);
    }
    expect((await submit(owner.slug, FORM, { 'content-type': 'application/json' })).status).toBe(415);
    expect((await submit(owner.slug, FORM, { 'content-type': 'text/plain' })).status).toBe(415);
    expect((await submit(owner.slug, { ...FORM, message: 'x'.repeat(20_000) })).status).toBe(413);
    expect(await opportunities(owner.tenantId)).toEqual([]);
    for (const extra of [{ 'sec-fetch-site': 'same-origin', origin: 'null' }, { origin: ORIGIN }] as Headers_[]) expect((await submit(owner.slug, FORM, extra)).status).toBe(303);
    expect(await opportunities(owner.tenantId)).toHaveLength(2);
  });

  it('limita por IP e por clínica', async () => {
    const owner = await liveClinic('rate-ip');
    const ip = { 'x-forwarded-for': randomIp() };
    for (let index = 0; index < SITE_FORM_RATE.ip.limit; index += 1) expect((await submit(owner.slug, { ...FORM, website: 'x' }, ip)).status).toBe(303);
    const limited = await submit(owner.slug, FORM, ip);
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(limited.text).toContain('Muitas tentativas');
    expect(limited.text).toContain('volte à página anterior');
    expect(limited.text).not.toContain(FORM.name);
    expect(await opportunities(owner.tenantId)).toEqual([]);

    const busy = await liveClinic('rate-clinic');
    for (let index = 0; index < SITE_FORM_RATE.clinic.limit; index += 1) expect((await submit(busy.slug)).status).toBe(303);
    const full = await submit(busy.slug);
    expect(full.status).toBe(429);
    expect(full.text).toContain(`value="${FORM.name}"`);
    expect(await opportunities(busy.tenantId)).toHaveLength(SITE_FORM_RATE.clinic.limit);
    // O limite é da clínica: a outra continua recebendo.
    expect((await submit(owner.slug)).status).toBe(303);
  });

  it('envio bloqueado por IP não lê o banco nem o corpo, e não diz se o site existe', async () => {
    const owner = await liveClinic('rate-early');
    const ip = { 'x-forwarded-for': randomIp() };
    for (let index = 0; index < SITE_FORM_RATE.ip.limit; index += 1) await submit(owner.slug, { website: 'x' }, ip);

    const db = getDatabase();
    const selects = spyOn(db, 'select');
    let pulls = 0;
    // Sem `content-length`: o limite de tamanho leria o corpo para medir.
    const body = new ReadableStream<Uint8Array>({ pull(controller) { pulls += 1; controller.close(); } }, { highWaterMark: 0 });
    try {
      const streamed = await app.request(`/c/${owner.slug}`, { method: 'POST', headers: { ...ip, 'content-type': 'application/x-www-form-urlencoded' }, body, duplex: 'half' } as RequestInit);
      expect(streamed.status).toBe(429);
      const existing = await submit(owner.slug, FORM, ip);
      const missing = await submit(uniqueSlug('nunca'), FORM, ip);
      const invalid = await submit('admin', FORM, ip);
      const same = (response: Awaited<ReturnType<typeof submit>>) => {
        expect(Number(response.headers.get('retry-after'))).toBeGreaterThan(0);
        response.headers.delete('retry-after');
        return snapshot(response);
      };
      const reference = same(existing);
      expect(reference.status).toBe(429);
      expect(same(missing)).toEqual(reference);
      expect(same(invalid)).toEqual(reference);
      expect([pulls, selects.mock.calls.length]).toEqual([0, 0]);
    } finally {
      selects.mockRestore();
    }
  });

  it('limita as leituras por IP sem distinguir o que existe', async () => {
    const owner = await liveClinic('rate-read');
    await call(owner.headers(), 'PUT', '/api/clinic/logo', png());
    const photo = (await upload(owner)).body.photos[0];
    const ip = { 'x-forwarded-for': randomIp() };
    const read = (path: string, from = ip) => call(null, 'GET', path, undefined, from);
    const paths = [`/c/${owner.slug}`, `/public/sites/${owner.slug}/logo`, `/public/sites/${owner.slug}/photos/${photo.id}`];
    for (const path of paths) expect((await read(path)).status).toBe(200);
    // Endereço inválido não vai ao banco e gasta o limite do mesmo jeito.
    for (let index = paths.length; index < SITE_READ_RATE.limit; index += 1) expect((await read('/c/admin')).status).toBe(404);

    const limited = async (path: string) => {
      const response = await read(path);
      expect(Number(response.headers.get('retry-after'))).toBeGreaterThan(0);
      response.headers.delete('retry-after');
      return snapshot(response);
    };
    const reference = await limited(paths[0]!);
    expect(reference.status).toBe(429);
    expect(reference.headers).toMatchObject({ 'cache-control': 'no-store', 'x-robots-tag': 'noindex' });
    for (const path of [...paths, `/c/${uniqueSlug('nunca')}`, '/public/sites/admin/logo', `/public/sites/${owner.slug}/photos/${crypto.randomUUID()}`]) {
      expect([path, await limited(path)]).toEqual([path, reference]);
    }
    // É por IP: outro continua vendo.
    expect((await read(paths[0]!, { 'x-forwarded-for': randomIp() })).status).toBe(200);
  }, 30_000);

  it('a imagem é lida do storage uma vez, e tirar do ar vale na hora mesmo com ela em memória', async () => {
    const owner = await liveClinic('cache');
    const photo = (await upload(owner)).body.photos[0];
    const path = `/public/sites/${owner.slug}/photos/${photo.id}`;
    const reads = spyOn(storageModule, 'downloadObjectBytes');
    try {
      const first = await call(null, 'GET', path);
      const second = await call(null, 'GET', path);
      expect([first.status, second.status]).toEqual([200, 200]);
      expect(second.bytes).toEqual(first.bytes);
      expect(reads).toHaveBeenCalledTimes(1);
      await unpublish(owner);
      expect((await call(null, 'GET', path)).status).toBe(404);
      expect(reads).toHaveBeenCalledTimes(1);
    } finally {
      reads.mockRestore();
    }
  });

  it('sem o CRM a página fica só com o WhatsApp e não grava', async () => {
    const owner = await liveClinic('no-crm');
    await revoke(owner.tenantId, 'crm.pipeline');
    const page = await getPage(owner.slug, '?enviado=1');
    expect(page.status).toBe(200);
    expect(page.text).toContain('Chamar no WhatsApp');
    for (const absent of ['<form', 'Tenho interesse', 'Contato enviado']) expect(page.text).not.toContain(absent);
    const response = await submit(owner.slug);
    expect([response.status, response.headers.get('location'), response.text]).toEqual([303, `/c/${owner.slug}#contato`, '']);
    expect(await opportunities(owner.tenantId)).toEqual([]);
    expect((await draft(owner)).interestForm).toBe(false);
  });

  it('nada do visitante vai para log, nem quando a gravação falha', async () => {
    const owner = await liveClinic('logs');
    const logged: string[] = [];
    const spies = (['error', 'warn', 'info', 'debug'] as const).map((level) => spyOn(logger, level).mockImplementation(((...args: unknown[]) => { logged.push(JSON.stringify(args)); return logger; }) as any));
    const failing = spyOn(crm, 'createSiteOpportunity').mockImplementationOnce(() => Promise.reject(new Error(`falhou com ${FORM.name} ${FORM.phone}`)));
    try {
      const failed = await submit(owner.slug);
      expect(failed.status).toBe(503);
      expect(failed.text).toContain('Não foi possível enviar agora');
      expect(failed.text).toContain(`value="${FORM.name}"`);
      await submit(owner.slug);
      await submit(owner.slug, { ...FORM, phone: '1' });
    } finally {
      failing.mockRestore();
      for (const spy of spies) spy.mockRestore();
    }
    expect(logged).toHaveLength(1);
    expect(logged[0]).toContain('clinic_site.request_failed');
    for (const secret of ['Marina', '98888', 'terças']) expect(logged.join()).not.toContain(secret);
  });

  it('o servidor do front repassa /c/ à API, com o IP do cliente, e não toca nas telas', async () => {
    const owner = await liveClinic('proxy');
    const root = await mkdtemp('/tmp/clinicare-site-web-');
    await writeFile(join(root, 'index.html'), '<!doctype html><html>spa-shell</html>');
    const api = Bun.serve({ port: 0, fetch: app.fetch });
    try {
      const web = createWebApp({ apiOrigin: `http://127.0.0.1:${api.port}`, assetRoot: root, indexPath: join(root, 'index.html') });
      const page = await web.request(`/c/${owner.slug}`);
      expect(page.status).toBe(200);
      expect(page.headers.get('content-security-policy')).toContain("default-src 'none'");
      expect(await page.text()).toContain('<h1>');
      expect((await web.request(`/c/${uniqueSlug()}`)).status).toBe(404);
      for (const path of ['/configuracoes', '/confirmar/abc', '/convite/abc', '/cadastro']) expect(await (await web.request(path)).text()).toContain('spa-shell');

      const ip = randomIp();
      const post = () => web.request(`/c/${owner.slug}`, {
        method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'cf-connecting-ip': ip, 'sec-fetch-site': 'same-origin' },
        body: new URLSearchParams(FORM).toString(),
      });
      const sent = await post();
      expect([sent.status, sent.headers.get('location')]).toEqual([303, `/c/${owner.slug}?enviado=1#contato`]);
      for (let index = 1; index < SITE_FORM_RATE.ip.limit; index += 1) await post();
      expect((await post()).status).toBe(429);
    } finally {
      await api.stop(true);
      await rm(root, { recursive: true, force: true });
    }
  });
});
