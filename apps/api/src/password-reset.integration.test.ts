import { afterAll, beforeAll, expect, it } from 'bun:test';
import { and, eq, inArray, like } from 'drizzle-orm';
import { authSchema, authSessions, authUsers, closeDatabase, getDatabase, migrateDatabase, userTenantMemberships } from '@clinicare/db';
import { app } from './app';
import { settlePasswordResetEmails } from './auth';
import { redactPath } from './logger';
import { assertSafeIntegrationDatabase, cleanupIntegrationClinics, integration, provisionIntegrationClinic, type IntegrationClinic } from './integration-support';

type SentEmail = { to: string; subject: string; text: string };

// Senha com que `provisionIntegrationClinic` cria a conta.
const PASSWORD = 'integration-password-123';
const tenantIds: string[] = [];
const sent: SentEmail[] = [];
let failDelivery = false;
let gate: Promise<void> | null = null;

const originalFetch = globalThis.fetch;
const originalResend = { key: process.env.RESEND_API_KEY, from: process.env.EMAIL_FROM };
const randomIp = () => `198.51.100.${Math.floor(Math.random() * 254) + 1}`;

async function post(path: string, body: unknown) {
  const response = await app.request(path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': randomIp() }, body: JSON.stringify(body) });
  return { status: response.status, body: await response.json().catch(() => null) as any, cookie: response.headers.get('set-cookie') };
}
const forgot = (email: string, extra: object = {}) => post('/api/auth/request-password-reset', { email, ...extra });
const reset = (token: string, newPassword: string) => post('/api/auth/reset-password', { token, newPassword });
const signIn = (email: string, password: string) => post('/api/auth/sign-in/email', { email, password });
const emailsTo = async (email: string) => {
  await settlePasswordResetEmails();
  return sent.filter((message) => message.to === email && message.text.includes('/redefinir-senha'));
};
const tokenFrom = (message: SentEmail) => new URL(message.text.match(/https?:\/\/\S+\/redefinir-senha\?\S+/)![0]).searchParams.get('token')!;
const userOf = async (email: string) => (await getDatabase().select().from(authUsers).where(eq(authUsers.email, email)))[0]!;
const sessionCount = async (userId: string) => (await getDatabase().select({ id: authSessions.id }).from(authSessions).where(eq(authSessions.userId, userId))).length;

async function account(label: string): Promise<IntegrationClinic> {
  const created = await provisionIntegrationClinic(app, `reset-${label}`);
  tenantIds.push(created.tenantId);
  return created;
}

integration('recuperação de senha com PostgreSQL', () => {
  beforeAll(async () => {
    assertSafeIntegrationDatabase();
    process.env.RESEND_API_KEY = 're_test_only';
    process.env.EMAIL_FROM = 'Clínicare <nao-responda@example.test>';
    // Duplo de teste do Resend: nada sai para a rede.
    globalThis.fetch = (async (input: any, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!url.startsWith('https://api.resend.com/')) return originalFetch(input, init);
      if (gate) await gate;
      if (failDelivery) return new Response('{}', { status: 500 });
      sent.push(JSON.parse(String(init?.body)) as SentEmail);
      return Response.json({ id: crypto.randomUUID() });
    }) as typeof fetch;
    await migrateDatabase();
  });

  afterAll(async () => {
    await settlePasswordResetEmails();
    globalThis.fetch = originalFetch;
    for (const [name, value] of [['RESEND_API_KEY', originalResend.key], ['EMAIL_FROM', originalResend.from]] as const) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
    if (tenantIds.length) await cleanupIntegrationClinics(tenantIds);
    await closeDatabase();
  });

  it('responde igual exista ou não a conta, sem esperar o provedor, e redefine uma única vez encerrando as sessões', async () => {
    const owner = await account('flow');
    const user = await userOf(owner.email);
    expect((await signIn(owner.email, PASSWORD)).status).toBe(200);
    expect(await sessionCount(user.id)).toBeGreaterThan(1);

    let release!: () => void;
    gate = new Promise<void>((resolve) => { release = resolve; });
    // Com o provedor parado a resposta sai do mesmo jeito.
    const existing = await forgot(owner.email.toUpperCase());
    const missing = await forgot(`ninguem-${crypto.randomUUID()}@example.test`);
    release();
    gate = null;
    expect(existing.status).toBe(200);
    expect([existing.status, existing.body]).toEqual([missing.status, missing.body]);

    const [message] = await emailsTo(owner.email);
    const link = new URL(message!.text.match(/https?:\/\/\S+\/redefinir-senha\?\S+/)![0]);
    expect(link.origin).toBe(new URL(process.env.PUBLIC_APP_URL || process.env.BETTER_AUTH_URL || 'http://localhost:3000').origin);
    const token = tokenFrom(message!);
    const [row] = await getDatabase().select().from(authSchema.verification).where(eq(authSchema.verification.identifier, `reset-password:${token}`));
    expect(row!.expiresAt.getTime() - Date.now()).toBeGreaterThan(59 * 60_000);
    expect(row!.expiresAt.getTime() - Date.now()).toBeLessThan(61 * 60_000);

    // Senha fraca é recusada como no cadastro e não gasta o link.
    expect((await reset(token, 'curta')).body.code).toBe('PASSWORD_TOO_SHORT');
    expect((await reset(token, 'x'.repeat(129))).body.code).toBe('PASSWORD_TOO_LONG');
    const done = await reset(token, 'senha-nova-123');
    expect(done).toMatchObject({ status: 200, body: { status: true }, cookie: null });
    expect(await sessionCount(user.id)).toBe(0);
    expect((await signIn(owner.email, PASSWORD)).status).toBe(401);
    expect((await signIn(owner.email, 'senha-nova-123')).status).toBe(200);

    const reused = await reset(token, 'outra-senha-123');
    const unknown = await reset('token-que-nao-existe', 'outra-senha-123');
    expect(reused).toMatchObject({ status: 400, body: { code: 'INVALID_TOKEN' } });
    expect([reused.status, reused.body]).toEqual([unknown.status, unknown.body]);
  });

  it('recusa link vencido e invalida os outros links quando um é usado', async () => {
    const owner = await account('expiry');
    await forgot(owner.email);
    await forgot(owner.email);
    const [first, second] = (await emailsTo(owner.email)).map(tokenFrom);
    await getDatabase().update(authSchema.verification).set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(authSchema.verification.identifier, `reset-password:${first}`));
    const expired = await reset(first!, 'senha-nova-123');
    expect(expired).toMatchObject({ status: 400, body: { code: 'INVALID_TOKEN' } });
    await forgot(owner.email);
    const third = tokenFrom((await emailsTo(owner.email)).at(-1)!);
    expect((await reset(third, 'senha-nova-123')).status).toBe(200);
    expect(await reset(second!, 'senha-roubada-123')).toMatchObject({ status: 400, body: { code: 'INVALID_TOKEN' } });
    expect((await signIn(owner.email, 'senha-nova-123')).status).toBe(200);
  });

  it('envia no máximo três por hora, não conta falha do provedor e mantém a mesma resposta', async () => {
    const owner = await account('limit');
    failDelivery = true;
    let failed;
    try {
      failed = await forgot(owner.email);
      await settlePasswordResetEmails();
    } finally { failDelivery = false; }
    const answers = [failed];
    for (let attempt = 0; attempt < 4; attempt += 1) {
      answers.push(await forgot(owner.email));
      await settlePasswordResetEmails();
    }
    const missing = await forgot(`ninguem-${crypto.randomUUID()}@example.test`);
    for (const answer of answers) expect([answer.status, answer.body]).toEqual([missing.status, missing.body]);
    expect(await emailsTo(owner.email)).toHaveLength(3);
  });

  it('não aceita redirectTo de origem não confiável e não manda o link para lá', async () => {
    const owner = await account('redirect');
    const redirectTo = 'https://invasor.example/redefinir-senha';
    const refused = await forgot(owner.email, { redirectTo });
    const missing = await forgot(`ninguem-${crypto.randomUUID()}@example.test`, { redirectTo });
    expect(refused.status).toBe(403);
    expect([refused.status, refused.body]).toEqual([missing.status, missing.body]);
    expect(await emailsTo(owner.email)).toEqual([]);
  });

  it('não grava no log o token do link nativo de redefinição', () => {
    expect(redactPath('/api/auth/reset-password/segredo123')).toBe('/api/auth/reset-password/:token');
    expect(redactPath('/api/auth/reset-password')).toBe('/api/auth/reset-password');
  });

  it('dispensa a senha inicial, mas não confirma o e-mail nem reativa vínculo', async () => {
    const pending = await account('pending');
    await getDatabase().update(authUsers).set({ initialPasswordChoice: 'pending', emailVerified: false }).where(eq(authUsers.email, pending.email));
    await forgot(pending.email);
    expect((await reset(tokenFrom((await emailsTo(pending.email))[0]!), 'senha-nova-123')).status).toBe(200);
    expect(await userOf(pending.email)).toMatchObject({ initialPasswordChoice: 'accepted', emailVerified: false });
    expect((await signIn(pending.email, 'senha-nova-123')).body.code).toBe('EMAIL_NOT_VERIFIED');

    const inactive = await account('inactive');
    await getDatabase().update(userTenantMemberships).set({ active: false }).where(eq(userTenantMemberships.tenantId, inactive.tenantId));
    await forgot(inactive.email);
    expect((await reset(tokenFrom((await emailsTo(inactive.email))[0]!), 'senha-nova-123')).status).toBe(200);
    expect((await signIn(inactive.email, 'senha-nova-123')).status).toBe(401);
    const users = await getDatabase().select({ id: authUsers.id }).from(authUsers).where(inArray(authUsers.email, [pending.email, inactive.email]));
    for (const { id } of users) {
      expect(await sessionCount(id)).toBe(0);
      expect(await getDatabase().select().from(authSchema.verification)
        .where(and(eq(authSchema.verification.value, id), like(authSchema.verification.identifier, 'reset-password:%')))).toEqual([]);
    }
  });
});
