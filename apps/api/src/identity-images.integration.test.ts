import { afterAll, beforeAll, expect, it, spyOn } from 'bun:test';
import { and, eq, inArray } from 'drizzle-orm';
import { authAccounts, authUsers, clinicAuditLog, clinicInvitations, closeDatabase, getDatabase, migrateDatabase, tenants, userTenantMemberships } from '@clinicare/db';
import { app } from './app';
import { gif, html, jpeg, png, svg, webp, webpExtended } from './image-fixtures';
import { MAX_IMAGE_BYTES } from './images';
import {
  assertSafeIntegrationDatabase, cleanupIntegrationClinics, grantIntegrationPlan, integration, provisionIntegrationClinic, type IntegrationClinic,
} from './integration-support';
import type { ClinicRole } from './permissions';
import { downloadObjectBytes, headObject, ownsObjectKey, storage } from './storage';
import { createWebApp } from './web-server';

type Headers_ = Record<string, string>;
type Person = { userId: string; email: string; headers: Headers_ };

const PASSWORD = 'integration-password-123';
const tenantIds: string[] = [];
const looseEmails: string[] = [];
const originalResendKey = process.env.RESEND_API_KEY;

const latin1 = (text: string) => Buffer.from(text, 'latin1');
const withJpegExif = (file: Uint8Array, text: string) => {
  const data = latin1(`Exif\0\0${text}`);
  return new Uint8Array(Buffer.concat([file.subarray(0, 2), Buffer.from([0xff, 0xe1, (data.length + 2) >> 8, (data.length + 2) & 0xff]), data, file.subarray(2)]));
};
/** O bloco entra antes do IEND, os últimos 12 bytes; o CRC das imagens de teste é zero. */
const withPngText = (file: Uint8Array, text: string) => {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(text.length);
  head.write('tEXt', 4);
  return new Uint8Array(Buffer.concat([file.subarray(0, -12), head, latin1(text), Buffer.alloc(4), file.subarray(-12)]));
};
const withWebpExif = (file: Uint8Array, text: string) => {
  const head = Buffer.alloc(8);
  head.write('EXIF');
  head.writeUInt32LE(text.length, 4);
  const output = Buffer.concat([file, head, latin1(text), Buffer.alloc(text.length % 2)]);
  output.writeUInt32LE(output.length - 8, 4);
  return new Uint8Array(output);
};

const randomIp = () => `198.51.100.${Math.floor(Math.random() * 254) + 1}`;
const userIdOf = async (email: string) => (await getDatabase().select({ id: authUsers.id }).from(authUsers).where(eq(authUsers.email, email)))[0]!.id;
const photoKey = async (userId: string) => (await getDatabase().select({ key: authUsers.photoObjectKey }).from(authUsers).where(eq(authUsers.id, userId)))[0]!.key;
const logoKey = async (tenantId: string) => (await getDatabase().select({ key: tenants.logoObjectKey }).from(tenants).where(eq(tenants.id, tenantId)))[0]!.key;
const stored = async (key: string) => headObject(key).then(() => true, () => false);

async function request(headers: Headers_ | null, method: string, path: string, body?: Uint8Array | object, extra: Headers_ = {}) {
  const raw = body instanceof Uint8Array;
  const response = await app.request(path, {
    method,
    headers: { 'x-forwarded-for': randomIp(), ...headers, 'content-type': raw ? 'application/octet-stream' : 'application/json', ...extra },
    ...(body === undefined ? {} : { body: raw ? body as Uint8Array<ArrayBuffer> : JSON.stringify(body) }),
  });
  const bytes = new Uint8Array(await response.arrayBuffer());
  let json: any = null;
  try { json = JSON.parse(new TextDecoder().decode(bytes)); } catch { /* imagem ou resposta vazia */ }
  return { status: response.status, body: json, bytes, headers: response.headers };
}

async function clinic(label: string, plan: 'pro' | null = 'pro') {
  const created = await provisionIntegrationClinic(app, `images-${label}`);
  tenantIds.push(created.tenantId);
  if (plan) await grantIntegrationPlan(created.tenantId, plan);
  return { ...created, userId: await userIdOf(created.email), headers: created.headers() as Headers_, base: created };
}

/** Pessoa com sessão real, movida da própria clínica recém-criada para a equipe de `owner`. */
async function member(owner: { tenantId: string }, role: ClinicRole): Promise<Person> {
  const donor: IntegrationClinic = await provisionIntegrationClinic(app, `images-${role}`);
  const userId = await userIdOf(donor.email);
  const db = getDatabase();
  await db.delete(userTenantMemberships).where(eq(userTenantMemberships.userId, userId));
  await db.insert(userTenantMemberships).values({ userId, tenantId: owner.tenantId, role });
  await db.delete(tenants).where(eq(tenants.id, donor.tenantId));
  return { userId, email: donor.email, headers: donor.headers() };
}

/** Faz uma operação do storage falhar uma vez; as demais seguem para o storage de verdade. */
function failStorageOnce(command: 'PutObjectCommand' | 'DeleteObjectCommand' | 'GetObjectCommand') {
  const original = storage!.send.bind(storage);
  let failed = false;
  const spy = spyOn(storage!, 'send').mockImplementation(((input: any) => {
    if (!failed && input.constructor.name === command) { failed = true; return Promise.reject(new Error('storage fora do ar')); }
    return original(input);
  }) as any);
  return () => spy.mockRestore();
}

/** Registra as chaves enviadas ao storage durante `run`. */
async function storageWrites<T>(run: () => Promise<T>) {
  const original = storage!.send.bind(storage);
  const keys: string[] = [];
  const spy = spyOn(storage!, 'send').mockImplementation(((input: any) => {
    if (input.constructor.name === 'PutObjectCommand') keys.push(input.input.Key);
    return original(input);
  }) as any);
  try { return { result: await run(), keys }; } finally { spy.mockRestore(); }
}

const invitationToken = async (admin: { headers: Headers_ }, email: string) => {
  const created = await request(admin.headers, 'POST', '/api/team/invitations', { email, role: 'reception' });
  expect(created.status).toBe(201);
  return { id: created.body.invitation.id as string, token: (created.body.link as string).split('/convite/')[1]! };
};

integration('logo da clínica e foto da pessoa com PostgreSQL e storage', () => {
  beforeAll(async () => {
    assertSafeIntegrationDatabase();
    if (!storage) throw new Error('Os testes de logo e foto precisam do storage configurado.');
    // Sem chave do Resend nenhum convite sai para a rede; o link copiável basta aqui.
    delete process.env.RESEND_API_KEY;
    await migrateDatabase();
  });

  afterAll(async () => {
    if (originalResendKey !== undefined) process.env.RESEND_API_KEY = originalResendKey;
    const db = getDatabase();
    if (looseEmails.length) {
      const users = await db.select({ id: authUsers.id }).from(authUsers).where(inArray(authUsers.email, looseEmails));
      for (const { id } of users) {
        await db.delete(authAccounts).where(eq(authAccounts.userId, id));
        await db.delete(authUsers).where(eq(authUsers.id, id));
      }
    }
    if (tenantIds.length) await cleanupIntegrationClinics(tenantIds);
    await closeDatabase();
  });

  it('cada papel cuida da própria foto; só o administrador mexe na logo', async () => {
    const owner = await clinic('roles');
    const reception = await member(owner, 'reception');
    const professional = await member(owner, 'professional');

    for (const person of [reception, professional]) {
      const sent = await request(person.headers, 'PUT', '/api/auth/me/photo', webp(512, 512));
      expect(sent.status).toBe(200);
      expect(sent.body.photoUrl).toStartWith(`/api/users/${person.userId}/photo?v=`);
      for (const method of ['PUT', 'DELETE']) {
        expect(await request(person.headers, method, '/api/clinic/logo', method === 'PUT' ? png() : undefined)).toMatchObject({ status: 403, body: { code: 'CLINIC_PERMISSION_REQUIRED' } });
      }
    }
    expect(await logoKey(owner.tenantId)).toBeNull();
    const logo = await request(owner.headers, 'PUT', '/api/clinic/logo', png(1024, 300));
    expect(logo).toMatchObject({ status: 200 });
    for (const person of [reception, professional]) {
      expect((await request(person.headers, 'GET', logo.body.logoUrl)).status).toBe(200);
      expect((await request(person.headers, 'GET', `/api/users/${professional.userId}/photo`)).status).toBe(200);
    }
    for (const [method, path] of [['PUT', '/api/auth/me/photo'], ['DELETE', '/api/auth/me/photo'], ['PUT', '/api/clinic/logo'], ['GET', '/api/clinic/logo'], ['GET', `/api/users/${owner.userId}/photo`]] as const) {
      expect((await request(null, method, path, method === 'PUT' ? png() : undefined)).status).toBe(401);
    }
  }, 30_000);

  it('confere o conteúdo, o tamanho e as dimensões, sem gravar o que recusa', async () => {
    const owner = await clinic('formats', null); // Vale para todos os planos.
    for (const [file, type, extension] of [[png(), 'image/png', 'png'], [jpeg(), 'image/jpeg', 'jpg'], [webpExtended(), 'image/webp', 'webp']] as const) {
      // O tipo declarado não vale nada.
      expect((await request(owner.headers, 'PUT', '/api/auth/me/photo', file, { 'content-type': 'image/svg+xml' })).status).toBe(200);
      const read = await request(owner.headers, 'GET', `/api/users/${owner.userId}/photo`);
      expect(read.headers.get('content-type')).toBe(type);
      expect(read.headers.get('content-disposition')).toBe(`inline; filename="foto.${extension}"`);
      expect(read.bytes).toEqual(file);
    }
    const before = await photoKey(owner.userId);
    const refused: Array<[Uint8Array, number, string]> = [
      [svg(), 400, 'IMAGE_UNSUPPORTED'], [gif(), 400, 'IMAGE_UNSUPPORTED'], [html(), 400, 'IMAGE_UNSUPPORTED'],
      [png().subarray(0, 40), 400, 'IMAGE_INVALID'], [new Uint8Array(), 400, 'IMAGE_INVALID'],
      [png(2049, 10), 400, 'IMAGE_DIMENSIONS_EXCEEDED'], [new Uint8Array(MAX_IMAGE_BYTES + 1), 413, 'IMAGE_TOO_LARGE'],
    ];
    const { keys } = await storageWrites(async () => {
      for (const [file, status, code] of refused) {
        for (const path of ['/api/auth/me/photo', '/api/clinic/logo']) {
          expect(await request(owner.headers, 'PUT', path, file, { 'content-type': 'image/png' })).toMatchObject({ status, body: { code } });
        }
      }
    });
    expect(keys).toEqual([]);
    expect(await photoKey(owner.userId)).toBe(before);
    expect(await logoKey(owner.tenantId)).toBeNull();
  }, 30_000);

  it('guarda logo e foto sem os metadados de quem enviou direto à API', async () => {
    const owner = await clinic('metadata');
    const secret = 'GPS -3.7319,-38.5267 Aparelho Secreto';
    const tagged = [
      // EXIF como segmento APP1 no JPEG, bloco de texto no PNG e bloco EXIF no WebP.
      [withJpegExif(jpeg(), secret), jpeg()],
      [withPngText(png(), secret), png()],
      [withWebpExif(webp(), secret), webp()],
    ] as const;
    for (const [sent, expected] of tagged) {
      expect(Buffer.from(sent).includes(secret)).toBe(true);
      for (const [path, key] of [['/api/auth/me/photo', () => photoKey(owner.userId)], ['/api/clinic/logo', () => logoKey(owner.tenantId)]] as const) {
        expect((await request(owner.headers, 'PUT', path, sent)).status).toBe(200);
        expect(await downloadObjectBytes((await key())!)).toEqual(expected);
      }
    }
  }, 30_000);

  it('interrompe o envio grande antes de ler o corpo inteiro', async () => {
    const owner = await clinic('stream', null);
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        if (pulled > 100) controller.close();
        else controller.enqueue(new Uint8Array(256 * 1024));
      },
    });
    const response = await app.request('/api/auth/me/photo', { method: 'PUT', headers: owner.headers, body, duplex: 'half' } as RequestInit);
    expect(response.status).toBe(413);
    expect(pulled).toBeLessThan(15);
  });

  it('envia e recebe pela porta do front, que repassa para a API', async () => {
    const owner = await clinic('proxy', null);
    const api = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: app.fetch });
    const web = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: createWebApp({ apiOrigin: `http://127.0.0.1:${api.port}` }).fetch });
    try {
      const url = `http://127.0.0.1:${web.port}/api/clinic/logo`;
      const headers = { cookie: owner.headers.cookie!, 'content-type': 'image/png' };
      const big = await fetch(url, { method: 'PUT', headers, body: new Uint8Array(MAX_IMAGE_BYTES + 500_000) });
      expect(big.status).toBe(413);
      expect((await big.json() as { code: string }).code).toBe('IMAGE_TOO_LARGE');
      const sent = await fetch(url, { method: 'PUT', headers, body: png() as Uint8Array<ArrayBuffer> });
      expect(sent.status).toBe(200);
      const read = await fetch(url, { headers });
      expect(new Uint8Array(await read.arrayBuffer())).toEqual(png());
    } finally {
      web.stop(true);
      api.stop(true);
    }
  });

  it('serve privado, revalida por versão, apaga o objeto trocado ou removido e audita a logo', async () => {
    const owner = await clinic('serving');
    const first = await request(owner.headers, 'PUT', '/api/clinic/logo', png());
    const firstKey = (await logoKey(owner.tenantId))!;
    expect(JSON.stringify(first.body)).not.toContain(firstKey);
    expect(ownsObjectKey({ tenantId: owner.tenantId, kind: 'logo' }, firstKey)).toBe(true);
    expect((await request(owner.headers, 'PUT', '/api/auth/me/photo', png())).status).toBe(200);
    // A foto é da pessoa, que pode estar em mais de uma clínica.
    expect(ownsObjectKey({ userId: owner.userId, kind: 'foto' }, await photoKey(owner.userId))).toBe(true);

    const read = await request(owner.headers, 'GET', first.body.logoUrl);
    expect(read.status).toBe(200);
    expect(Object.fromEntries(['content-type', 'x-content-type-options', 'content-disposition', 'cache-control'].map((name) => [name, read.headers.get(name)]))).toEqual({
      'content-type': 'image/png', 'x-content-type-options': 'nosniff', 'content-disposition': 'inline; filename="logo.png"', 'cache-control': 'private, no-cache',
    });
    const etag = read.headers.get('etag')!;
    expect(first.body.logoUrl).toBe(`/api/clinic/logo?v=${etag.replaceAll('"', '')}`);
    const cached = await request(owner.headers, 'GET', first.body.logoUrl, undefined, { 'if-none-match': `W/${etag}` });
    expect([cached.status, cached.bytes.length]).toEqual([304, 0]);

    const second = await request(owner.headers, 'PUT', '/api/clinic/logo', webp());
    expect(second.body.logoUrl).not.toBe(first.body.logoUrl);
    expect(await stored(firstKey)).toBe(false);
    // O endereço antigo passa a devolver a imagem nova.
    const replaced = await request(owner.headers, 'GET', first.body.logoUrl, undefined, { 'if-none-match': etag });
    expect([replaced.status, replaced.headers.get('content-type')]).toEqual([200, 'image/webp']);

    const secondKey = (await logoKey(owner.tenantId))!;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      expect(await request(owner.headers, 'DELETE', '/api/clinic/logo')).toMatchObject({ status: 200, body: { logoUrl: null } });
    }
    expect(await stored(secondKey)).toBe(false);
    expect(await request(owner.headers, 'GET', '/api/clinic/logo')).toMatchObject({ status: 404, body: { code: 'IMAGE_NOT_FOUND' } });
    expect((await request(owner.headers, 'GET', '/api/auth/me')).body.tenant.logoUrl).toBeNull();

    const audit = await getDatabase().select().from(clinicAuditLog).where(eq(clinicAuditLog.tenantId, owner.tenantId)).orderBy(clinicAuditLog.createdAt);
    expect(audit.map((entry) => [entry.action, entry.actorUserId, entry.targetType, entry.targetId, entry.detail])).toEqual(
      ['clinic.logo.update', 'clinic.logo.update', 'clinic.logo.remove'].map((action) => [action, owner.userId, 'clinic', owner.tenantId, {}]),
    );

    // A foto segue o mesmo ciclo.
    await request(owner.headers, 'PUT', '/api/auth/me/photo', png());
    const oldPhoto = (await photoKey(owner.userId))!;
    await request(owner.headers, 'PUT', '/api/auth/me/photo', jpeg());
    const newPhoto = (await photoKey(owner.userId))!;
    expect([await stored(oldPhoto), await stored(newPhoto)]).toEqual([false, true]);
    expect(await request(owner.headers, 'DELETE', '/api/auth/me/photo')).toMatchObject({ status: 200, body: { photoUrl: null } });
    expect(await stored(newPhoto)).toBe(false);
    expect((await request(owner.headers, 'GET', `/api/users/${owner.userId}/photo`)).status).toBe(404);
  }, 30_000);

  it('falha do storage ou do banco não perde a imagem anterior nem deixa a nova para trás', async () => {
    const owner = await clinic('failures');
    for (const [path, key] of [['/api/auth/me/photo', () => photoKey(owner.userId)], ['/api/clinic/logo', () => logoKey(owner.tenantId)]] as const) {
      expect((await request(owner.headers, 'PUT', path, png())).status).toBe(200);
      const previous = (await key())!;

      let restore = failStorageOnce('PutObjectCommand');
      try {
        expect(await request(owner.headers, 'PUT', path, jpeg())).toMatchObject({ status: 503, body: { code: 'IMAGE_STORAGE_UNAVAILABLE' } });
      } finally { restore(); }
      expect(await key()).toBe(previous);

      const transaction = spyOn(getDatabase(), 'transaction').mockImplementationOnce((() => Promise.reject(new Error('banco fora do ar'))) as any);
      let writes: string[];
      try {
        const attempt = await storageWrites(() => request(owner.headers, 'PUT', path, jpeg()));
        expect(attempt.result.status).toBe(500);
        writes = attempt.keys;
      } finally { transaction.mockRestore(); }
      expect(writes).toHaveLength(1);
      expect(await stored(writes[0]!)).toBe(false);
      expect(await key()).toBe(previous);
      expect(await stored(previous)).toBe(true);

      // Não conseguir apagar o antigo não desfaz a troca.
      restore = failStorageOnce('DeleteObjectCommand');
      try {
        expect((await request(owner.headers, 'PUT', path, jpeg())).status).toBe(200);
      } finally { restore(); }
      expect(await key()).not.toBe(previous);
      expect(await stored(previous)).toBe(true);
    }
    const restore = failStorageOnce('GetObjectCommand');
    try {
      expect(await request(owner.headers, 'GET', '/api/clinic/logo')).toMatchObject({ status: 503, body: { code: 'IMAGE_STORAGE_UNAVAILABLE' } });
    } finally { restore(); }
  }, 30_000);

  it('não mostra foto nem logo a outra clínica, a membro inativo nem de quem saiu', async () => {
    const owner = await clinic('isolation');
    const other = await clinic('isolation-other');
    const reception = await member(owner, 'reception');
    await request(reception.headers, 'PUT', '/api/auth/me/photo', png());
    await request(owner.headers, 'PUT', '/api/clinic/logo', png());
    const photo = `/api/users/${reception.userId}/photo`;

    for (const path of [photo, '/api/users/ninguem/photo', '/api/clinic/logo']) {
      expect(await request(other.headers, 'GET', path)).toMatchObject({ status: 404, body: { code: 'IMAGE_NOT_FOUND' } });
    }
    const etag = (await request(owner.headers, 'GET', photo)).headers.get('etag')!;
    expect((await request(other.headers, 'GET', photo, undefined, { 'if-none-match': etag })).status).toBe(404);

    const mine = and(eq(userTenantMemberships.tenantId, owner.tenantId), eq(userTenantMemberships.userId, reception.userId));
    await getDatabase().update(userTenantMemberships).set({ active: false }).where(mine);
    for (const [method, path] of [['GET', photo], ['GET', '/api/clinic/logo'], ['PUT', '/api/auth/me/photo'], ['DELETE', '/api/auth/me/photo']] as const) {
      expect(await request(reception.headers, method, path, method === 'PUT' ? png() : undefined)).toMatchObject({ status: 403, body: { code: 'CLINIC_MEMBERSHIP_REQUIRED' } });
    }
    // A equipe continua mostrando quem foi desativado.
    expect((await request(owner.headers, 'GET', photo)).status).toBe(200);
    await getDatabase().delete(userTenantMemberships).where(mine);
    expect((await request(owner.headers, 'GET', photo)).status).toBe(404);
  }, 30_000);

  it('mostra a logo na página pública só com um convite válido', async () => {
    const owner = await clinic('public');
    const invitation = await invitationToken(owner, `images-guest-${crypto.randomUUID()}@example.test`);
    const path = `/public/invitations/${invitation.token}/logo`;
    expect((await request(null, 'GET', `/public/invitations/${invitation.token}`)).body.logoUrl).toBeNull();
    expect(await request(null, 'GET', path)).toMatchObject({ status: 404, body: { code: 'IMAGE_NOT_FOUND' } });

    await request(owner.headers, 'PUT', '/api/clinic/logo', png());
    const { logoUrl } = (await request(null, 'GET', `/public/invitations/${invitation.token}`)).body;
    expect(logoUrl).toStartWith(`${path}?v=`);
    const read = await request(null, 'GET', logoUrl);
    expect([read.status, read.headers.get('content-type'), read.headers.get('x-content-type-options')]).toEqual([200, 'image/png', 'nosniff']);
    expect(read.bytes).toEqual(png());
    expect(await request(null, 'GET', `/public/invitations/${'x'.repeat(43)}/logo`)).toMatchObject({ status: 404, body: { code: 'INVITATION_INVALID' } });

    await getDatabase().update(clinicInvitations).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(clinicInvitations.id, invitation.id));
    expect((await request(null, 'GET', path)).body.code).toBe('INVITATION_INVALID');
    await getDatabase().update(clinicInvitations).set({ expiresAt: new Date(Date.now() + 3600_000) }).where(eq(clinicInvitations.id, invitation.id));
    expect((await request(owner.headers, 'DELETE', `/api/team/invitations/${invitation.id}`)).status).toBe(200);
    expect(await request(null, 'GET', path)).toMatchObject({ status: 404, body: { code: 'INVITATION_INVALID' } });
  }, 30_000);

  it('devolve URLs da própria API e nunca a chave do objeto', async () => {
    const owner = await clinic('leaks');
    const professional = await member(owner, 'professional');
    const clinicData = { name: 'Clínica das Imagens', cnpj: '11222333000181', address: 'Rua Um, 1', phone: '11999999999' };
    await getDatabase().update(tenants).set(clinicData).where(eq(tenants.id, owner.tenantId));
    await request(owner.headers, 'PUT', '/api/clinic/logo', png());
    await request(professional.headers, 'PUT', '/api/auth/me/photo', png());
    await request(owner.headers, 'PUT', '/api/auth/me/photo', png());
    const invitation = await invitationToken(owner, `images-leak-${crypto.randomUUID()}@example.test`);

    const me = (await request(owner.headers, 'GET', '/api/auth/me')).body;
    expect(me.user.photoUrl).toStartWith(`/api/users/${owner.userId}/photo?v=`);
    expect(me.tenant.logoUrl).toStartWith('/api/clinic/logo?v=');
    const team = (await request(owner.headers, 'GET', '/api/team')).body;
    expect(team.members.find((row: any) => row.userId === professional.userId).photoUrl).toStartWith(`/api/users/${professional.userId}/photo?v=`);
    const professionals = (await request(owner.headers, 'GET', '/api/professionals')).body;
    expect(Object.fromEntries(professionals.map((row: any) => [row.id, !!row.photoUrl]))).toEqual({ [owner.userId]: true, [professional.userId]: true });

    const signIn = await request(null, 'POST', '/api/auth/sign-in/email', { email: owner.email, password: PASSWORD });
    const session = { cookie: signIn.headers.get('set-cookie')!.split(';', 1)[0]! };
    const state = await request(session, 'GET', '/api/account/state');
    expect(state.body.tenant).toEqual({ id: owner.tenantId, name: clinicData.name });
    const onboarding = await request(session, 'POST', '/api/clinics/onboarding', clinicData);
    expect(onboarding).toMatchObject({ status: 200, body: { tenant: { id: owner.tenantId, name: clinicData.name }, recovered: true } });
    expect(Object.keys(onboarding.body.tenant)).toEqual(['id', 'name']);

    const responses = [
      me, team, professionals, signIn.body, state.body, onboarding.body,
      (await request(session, 'GET', '/api/auth/get-session')).body,
      (await request(session, 'PATCH', '/api/auth/me', { name: 'Nome novo' })).body,
      (await request(null, 'GET', `/public/invitations/${invitation.token}`)).body,
    ];
    const keys = [await logoKey(owner.tenantId), await photoKey(owner.userId), await photoKey(professional.userId)];
    for (const response of responses) {
      const text = JSON.stringify(response);
      expect(text).not.toBe('null');
      expect(text).not.toContain('ObjectKey');
      for (const key of keys) expect(text).not.toContain(key!);
    }
  }, 30_000);

  it('não deixa as rotas do Better Auth gravarem a chave da foto', async () => {
    const owner = await clinic('better-auth', null);
    const origin = { origin: process.env.BETTER_AUTH_URL ?? 'http://localhost:3000' };
    const renamed = await request(owner.headers, 'POST', '/api/auth/update-user', { name: 'Outro nome', photoObjectKey: 'chave-de-outro' }, origin);
    expect(renamed.status).toBe(200);
    expect((await request(owner.headers, 'POST', '/api/auth/update-user', { photoObjectKey: 'chave-de-outro' }, origin)).status).toBe(400);
    expect(await photoKey(owner.userId)).toBeNull();

    const email = `images-signup-${crypto.randomUUID()}@example.test`;
    looseEmails.push(email);
    const signUp = await request(null, 'POST', '/api/auth/sign-up/email', { name: 'Cadastro', email, password: PASSWORD, photoObjectKey: 'chave-de-outro' }, origin);
    expect(JSON.stringify(signUp.body)).not.toContain('chave-de-outro');
    expect(await photoKey(await userIdOf(email))).toBeNull();
  }, 30_000);
});
