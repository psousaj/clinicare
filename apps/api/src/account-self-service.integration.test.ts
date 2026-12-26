import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { createHash } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { authSchema, authSessions, authUsers, closeDatabase, connectPostgresDatabase, getDatabase, migrateDatabase, userTenantMemberships } from '@clinicare/db';
import { app } from './app';
import { provisionClinic } from './admin-commands';
import { assertSafeIntegrationDatabase, cleanupIntegrationClinics, confirmIntegrationUser, integration } from './integration-support';

integration('clinic administrator account self-service with PostgreSQL', () => {
  const tenantIds: string[] = [];
  const verificationIdentifiers: string[] = [];
  const originalBetterAuthSecret = process.env.BETTER_AUTH_SECRET;
  const originalResend = { key: process.env.RESEND_API_KEY, from: process.env.EMAIL_FROM };

  beforeAll(async () => {
    assertSafeIntegrationDatabase();
    process.env.BETTER_AUTH_SECRET ??= 'clinicare-account-self-service-integration-secret';
    // O envio é interceptado no `fetch`, mas sem configuração de e-mail a API responde 503 antes de chegar nele.
    process.env.RESEND_API_KEY = 're_test_only';
    process.env.EMAIL_FROM = 'Clínicare <nao-responda@example.test>';
    await migrateDatabase();
    await connectPostgresDatabase();
  });

  afterAll(async () => {
    if (verificationIdentifiers.length) {
      await getDatabase().delete(authSchema.verification).where(inArray(authSchema.verification.identifier, verificationIdentifiers));
    }
    await cleanupIntegrationClinics(tenantIds);
    await closeDatabase();
    if (originalBetterAuthSecret === undefined) delete process.env.BETTER_AUTH_SECRET;
    else process.env.BETTER_AUTH_SECRET = originalBetterAuthSecret;
    for (const [name, value] of [['RESEND_API_KEY', originalResend.key], ['EMAIL_FROM', originalResend.from]] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  async function signIn(email: string, password: string) {
    const response = await app.request('/api/auth/sign-in/email', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
    return { response, cookie: response.headers.get('set-cookie')?.split(';', 1)[0] ?? null };
  }

  it('changes the password, invalidates every session, verifies an email change, and enforces global uniqueness', async () => {
    const originalEmail = `self-service-${crypto.randomUUID()}@example.test`;
    const occupiedEmail = `occupied-${crypto.randomUUID()}@example.test`;
    const initialPassword = 'initial-clinic-password';
    const newPassword = 'replacement-clinic-password';
    const clinic = await provisionClinic({
      clinicName: 'Clínica autosserviço',
      administratorName: 'Admin autosserviço',
      email: originalEmail,
      password: initialPassword,
    });
    const otherClinic = await provisionClinic({
      clinicName: 'Clínica e-mail ocupado',
      administratorName: 'Admin e-mail ocupado',
      email: occupiedEmail,
      password: initialPassword,
    });
    await confirmIntegrationUser(originalEmail);
    await confirmIntegrationUser(occupiedEmail);
    tenantIds.push(clinic.tenant.id, otherClinic.tenant.id);

    const firstDevice = await signIn(originalEmail, initialPassword);
    const secondDevice = await signIn(originalEmail, initialPassword);
    expect(firstDevice.response.status).toBe(200);
    expect(secondDevice.response.status).toBe(200);
    expect(firstDevice.cookie).toBeTruthy();
    expect(secondDevice.cookie).toBeTruthy();
    const [user] = await getDatabase().select({ id: authUsers.id })
      .from(authUsers).innerJoin(userTenantMemberships, eq(userTenantMemberships.userId, authUsers.id))
      .where(eq(userTenantMemberships.tenantId, clinic.tenant.id));
    expect(await getDatabase().select().from(authSessions).where(eq(authSessions.userId, user!.id))).toHaveLength(2);

    const rejectedPasswordChange = await app.request('/api/auth/change-password', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: firstDevice.cookie! },
      body: JSON.stringify({ currentPassword: 'incorrect-current-password', newPassword }),
    });
    expect(rejectedPasswordChange.status).toBe(400);
    expect(await getDatabase().select().from(authSessions).where(eq(authSessions.userId, user!.id))).toHaveLength(2);

    const changedPassword = await app.request('/api/auth/change-password', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: firstDevice.cookie! },
      body: JSON.stringify({ currentPassword: initialPassword, newPassword }),
    });
    expect(changedPassword.status).toBe(200);
    expect(await changedPassword.json()).toEqual({ success: true });
    expect(await getDatabase().select().from(authSessions).where(eq(authSessions.userId, user!.id))).toHaveLength(0);
    expect((await getDatabase().select({ initialPasswordChoice: authUsers.initialPasswordChoice }).from(authUsers).where(eq(authUsers.id, user!.id)))[0]!.initialPasswordChoice).toBe('accepted');
    for (const cookie of [firstDevice.cookie!, secondDevice.cookie!]) {
      expect((await app.request('/api/auth/me', { headers: { cookie } })).status).toBe(401);
    }
    expect((await signIn(originalEmail, initialPassword)).response.status).not.toBe(200);
    const afterPasswordChange = await signIn(originalEmail, newPassword);
    expect(afterPasswordChange.response.status).toBe(200);
    expect(afterPasswordChange.cookie).toBeTruthy();

    const changedEmailValue = `  Changed-${crypto.randomUUID()}@example.test `;
    const normalizedEmail = changedEmailValue.trim().toLowerCase();
    verificationIdentifiers.push(`verification-email-change:${createHash('sha256').update(normalizedEmail).digest('hex')}`);
    const changeEmailMessages: Array<{ to: string; html: string }> = [];
    const originalFetch = globalThis.fetch;
    let rejectNextEmailDelivery = true;
    globalThis.fetch = Object.assign(async (input: URL | RequestInfo, init?: RequestInit) => {
      if (String(input) === 'https://api.resend.com/emails' && init?.method === 'POST') {
        const message = JSON.parse(String(init.body)) as { to: string; html: string };
        changeEmailMessages.push(message);
        if (rejectNextEmailDelivery) {
          rejectNextEmailDelivery = false;
          return new Response('{"name":"validation_error"}', { status: 503 });
        }
        return new Response('{"id":"email-change-integration-test"}', { status: 200 });
      }
      return originalFetch(input, init as RequestInit);
    }, { preconnect: originalFetch.preconnect.bind(originalFetch) });
    let changedEmail: Response;
    const emailChangeRequest = () => app.request('/api/auth/change-email', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: afterPasswordChange.cookie!,
        origin: new URL(process.env.BETTER_AUTH_URL ?? 'http://localhost:3000').origin,
      },
      body: JSON.stringify({ newEmail: changedEmailValue }),
    });
    try {
      const failedDelivery = await emailChangeRequest();
      expect(failedDelivery.status).toBe(503);
      expect(await failedDelivery.json()).toMatchObject({ code: 'EMAIL_DELIVERY_FAILED' });
      // A falha vem do provedor simulado, não da falta de configuração.
      expect(changeEmailMessages).toHaveLength(1);
      expect(await getDatabase().select().from(authUsers).where(eq(authUsers.email, normalizedEmail))).toHaveLength(0);
      expect(await getDatabase().select().from(authUsers).where(eq(authUsers.email, originalEmail))).toHaveLength(1);
      changedEmail = await emailChangeRequest();
    } finally {
      globalThis.fetch = originalFetch;
    }
    expect(changedEmail.status).toBe(200);
    expect(await changedEmail.json()).toEqual({ email: normalizedEmail, status: 'verification-sent' });
    expect(changeEmailMessages).toHaveLength(2);
    expect(changeEmailMessages[1]!.to).toBe(normalizedEmail);
    expect(await getDatabase().select().from(authUsers).where(eq(authUsers.email, normalizedEmail))).toHaveLength(0);
    expect(await getDatabase().select().from(authUsers).where(eq(authUsers.email, originalEmail))).toHaveLength(1);
    expect((await signIn(originalEmail, newPassword)).response.status).toBe(200);
    expect((await signIn(normalizedEmail, newPassword)).response.status).not.toBe(200);

    const confirmationLink = changeEmailMessages[1]!.html.match(/href="([^"]*\/api\/auth\/verify-email\?[^"]*)"/)?.[1]
      ?? changeEmailMessages[1]!.html.match(/href="([^"]*\/verify-email\?[^"]*)"/)?.[1];
    expect(confirmationLink).toBeTruthy();
    const confirmationUrl = new URL(confirmationLink!.replaceAll('&amp;', '&'));
    const emailConfirmation = await app.request(`${confirmationUrl.pathname}${confirmationUrl.search}`, {
      headers: { cookie: afterPasswordChange.cookie! },
    });
    expect(emailConfirmation.status).toBe(302);
    expect(emailConfirmation.headers.get('location')).toContain('/configuracoes?tab=account&emailChange=done');
    expect(await getDatabase().select().from(authUsers).where(eq(authUsers.email, normalizedEmail))).toHaveLength(1);
    expect(await getDatabase().select().from(authUsers).where(eq(authUsers.email, originalEmail))).toHaveLength(0);
    expect((await signIn(originalEmail, newPassword)).response.status).not.toBe(200);
    expect((await signIn(normalizedEmail, newPassword)).response.status).toBe(200);

    const duplicate = await app.request('/api/auth/change-email', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: afterPasswordChange.cookie! },
      body: JSON.stringify({ newEmail: occupiedEmail.toUpperCase() }),
    });
    expect(duplicate.status).toBe(409);
    expect(await getDatabase().select().from(authUsers).where(eq(authUsers.email, normalizedEmail))).toHaveLength(1);
    expect((await getDatabase().select().from(authUsers).where(inArray(authUsers.id, [user!.id, otherClinic.administrator.id])))).toHaveLength(2);
  });

  it('presents a pending initial-password suggestion, persists either choice, and leaves the panel accessible', async () => {
    const email = `initial-choice-${crypto.randomUUID()}@example.test`;
    const clinic = await provisionClinic({
      clinicName: 'Clínica escolha inicial',
      administratorName: 'Admin escolha inicial',
      email,
      password: 'initial-clinic-password',
    });
    await confirmIntegrationUser(email);
    tenantIds.push(clinic.tenant.id);
    const login = await signIn(email, 'initial-clinic-password');
    expect(login.response.status).toBe(200);
    const accountBeforeChoice = await app.request('/api/auth/me', { headers: { cookie: login.cookie! } });
    expect((await accountBeforeChoice.json() as any).user.initialPasswordChoice).toBe('pending');

    const declined = await app.request('/api/auth/initial-password-choice', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: login.cookie! },
      body: JSON.stringify({ choice: 'declined' }),
    });
    expect(declined.status).toBe(200);
    expect((await declined.json()).choice).toBe('declined');
    expect((await getDatabase().select({ initialPasswordChoice: authUsers.initialPasswordChoice }).from(authUsers)
      .innerJoin(userTenantMemberships, eq(userTenantMemberships.userId, authUsers.id))
      .where(eq(userTenantMemberships.tenantId, clinic.tenant.id)))[0]!.initialPasswordChoice).toBe('declined');
    expect((await app.request('/api/auth/me', { headers: { cookie: login.cookie! } })).status).toBe(200);

    const accepted = await app.request('/api/auth/initial-password-choice', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: login.cookie! },
      body: JSON.stringify({ choice: 'accepted' }),
    });
    expect(accepted.status).toBe(200);
    expect((await accepted.json()).choice).toBe('accepted');
    expect((await getDatabase().select({ initialPasswordChoice: authUsers.initialPasswordChoice }).from(authUsers)
      .innerJoin(userTenantMemberships, eq(userTenantMemberships.userId, authUsers.id))
      .where(eq(userTenantMemberships.tenantId, clinic.tenant.id)))[0]!.initialPasswordChoice).toBe('accepted');
  });
});
