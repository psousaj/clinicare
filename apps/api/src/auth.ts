import { drizzleAdapter } from '@better-auth/drizzle-adapter';
import { betterAuth } from 'better-auth';
import { APIError, createAuthMiddleware } from 'better-auth/api';
import { eq, sql } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import { authSchema, authUsers, getDatabase, tenants, userTenantMemberships } from '@clinicare/db';
import { getTrustedOrigins } from './auth-config';
import { markAuthRequestFailed } from './auth-request-state';
import { renderVerificationEmail, type VerificationEmailPurpose } from './email-templates';
import { logger as apiLogger } from './logger';

export const SESSION_DURATION_SECONDS = 24 * 60 * 60;
export const EMAIL_VERIFICATION_SECONDS = 24 * 60 * 60;
const resendRateLimitKey = (email: string) => `verification-resend:${createHash('sha256').update(email.trim().toLowerCase()).digest('hex')}`;
const signupRateLimitKey = (email: string) => `verification-signup:${createHash('sha256').update(email.trim().toLowerCase()).digest('hex')}`;
const changeEmailRateLimitKey = (email: string) => `verification-email-change:${createHash('sha256').update(email.trim().toLowerCase()).digest('hex')}`;
const resendWindowMs = 60 * 60 * 1000;
const resendLimit = 3;

async function reserveVerificationEmail(email: string, identifier = resendRateLimitKey(email)) {
  const now = new Date();
  return getDatabase().transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${identifier}, 0))`);
    const [entry] = await tx.select().from(authSchema.verification)
      .where(eq(authSchema.verification.identifier, identifier)).limit(1);
    const attempts = entry && entry.expiresAt > now ? Number(entry.value) : 0;
    if (attempts >= resendLimit) return false;
    const next = {
      value: String(attempts + 1),
      expiresAt: new Date(now.getTime() + resendWindowMs),
      updatedAt: now,
    };
    if (entry) await tx.update(authSchema.verification).set(next)
      .where(eq(authSchema.verification.id, entry.id));
    else await tx.insert(authSchema.verification).values({
      id: crypto.randomUUID(), identifier, ...next, createdAt: now,
    });
    return true;
  });
}

async function releaseVerificationEmail(email: string, identifier = resendRateLimitKey(email)) {
  await getDatabase().transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${identifier}, 0))`);
    const [entry] = await tx.select().from(authSchema.verification)
      .where(eq(authSchema.verification.identifier, identifier)).limit(1);
    if (!entry) return;
    const attempts = Number(entry.value);
    if (attempts <= 1) await tx.delete(authSchema.verification).where(eq(authSchema.verification.id, entry.id));
    else await tx.update(authSchema.verification).set({ value: String(attempts - 1), updatedAt: new Date() })
      .where(eq(authSchema.verification.id, entry.id));
  });
}

async function reserveOrThrow(email: string) {
  if (await reserveVerificationEmail(email)) return;
  throw new APIError('TOO_MANY_REQUESTS', {
    message: 'Aguarde antes de solicitar outra confirmação.',
    code: 'VERIFICATION_RESEND_LIMIT',
  });
}

async function sendVerificationEmail({ user, url, purpose }: {
  user: { email: string; name: string };
  url: string;
  purpose: VerificationEmailPurpose;
}) {
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.EMAIL_FROM;
  const missingConfig = [
    !apiKey ? 'RESEND_API_KEY' : undefined,
    !from ? 'EMAIL_FROM' : undefined,
  ].filter((value): value is string => Boolean(value));
  if (missingConfig.length) {
    apiLogger.error('email.verification.configuration_missing', { purpose, missingConfig });
    throw new Error('RESEND_API_KEY and EMAIL_FROM are required for email verification.');
  }

  const startedAt = performance.now();
  const message = renderVerificationEmail({
    name: user.name,
    url,
    purpose,
    expiresInHours: EMAIL_VERIFICATION_SECONDS / 3600,
  });
  apiLogger.info('email.verification.delivery_started', { provider: 'resend', purpose });
  let response: Response;
  try {
    response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        from,
        to: user.email,
        subject: message.subject,
        html: message.html,
        text: message.text,
      }),
    });
  } catch (error) {
    apiLogger.error('email.verification.delivery_failed', {
      provider: 'resend',
      purpose,
      errorName: error instanceof Error ? error.name : 'UnknownError',
      durationMs: Math.round((performance.now() - startedAt) * 100) / 100,
    });
    throw error;
  }

  const durationMs = Math.round((performance.now() - startedAt) * 100) / 100;
  const result = await response.clone().json().catch(() => null) as { id?: unknown; name?: unknown } | null;
  if (!response.ok) {
    const providerCode = typeof result?.name === 'string' && /^[a-z0-9_-]{1,64}$/i.test(result.name)
      ? result.name
      : undefined;
    apiLogger.error('email.verification.delivery_failed', {
      provider: 'resend',
      purpose,
      status: response.status,
      ...(providerCode ? { providerCode } : {}),
      durationMs,
    });
    throw new Error(`Resend email delivery failed (${response.status}).`);
  }
  apiLogger.info('email.verification.delivery_accepted', {
    provider: 'resend',
    purpose,
    status: response.status,
    ...(typeof result?.id === 'string' ? { providerMessageId: result.id } : {}),
    durationMs,
  });
}

export function getAuth() {
  return betterAuth({
    appName: 'Clínicare',
    baseURL: process.env.BETTER_AUTH_URL ?? 'http://localhost:3000',
    trustedOrigins: getTrustedOrigins(),
    basePath: '/api/auth',
    logger: {
      log: (level, message) => {
        const category = /background task/i.test(message)
          ? 'background_task_failed'
          : /create user/i.test(message)
            ? 'user_creation_failed'
            : 'library_event';
        apiLogger.log({ level, message: 'auth.internal', category });
      },
    },
    database: drizzleAdapter(getDatabase(), { provider: 'pg', schema: authSchema, transaction: true }),
    emailAndPassword: {
      enabled: true,
      disableSignUp: false,
      minPasswordLength: 8,
      requireEmailVerification: true,
      autoSignIn: false,
      revokeSessionsOnPasswordReset: true,
    },
    databaseHooks: {
      user: {
        create: {
          before: async (user) => ({
            data: {
              ...user,
              email: user.email.trim().toLowerCase(),
            },
          }),
        },
      },
    },
    emailVerification: {
      sendOnSignUp: true,
      sendOnSignIn: false,
      autoSignInAfterVerification: false,
      expiresIn: EMAIL_VERIFICATION_SECONDS,
      sendVerificationEmail: async ({ user, url }, request) => {
        const requestPath = request?.url ? new URL(request.url).pathname : '';
        const isSignup = requestPath.endsWith('/sign-up/email');
        const isEmailChange = requestPath.endsWith('/change-email');
        const identifier = isSignup
          ? signupRateLimitKey(user.email)
          : isEmailChange
            ? changeEmailRateLimitKey(user.email)
            : resendRateLimitKey(user.email);
        let reserved = false;
        try {
          if (!isSignup) {
            await reserveOrThrow(user.email);
            reserved = true;
          } else if (await reserveVerificationEmail(user.email, identifier)) {
            reserved = true;
          } else {
            throw new APIError('TOO_MANY_REQUESTS', {
              message: 'Aguarde antes de solicitar outra confirmação.',
              code: 'VERIFICATION_RESEND_LIMIT',
            });
          }
          const confirmationUrl = new URL(url);
          if (!isEmailChange && !user.emailVerified) confirmationUrl.searchParams.set('callbackURL', '/login?verified=1');
          await sendVerificationEmail({
            user,
            url: confirmationUrl.toString(),
            purpose: isSignup ? 'signup' : isEmailChange ? 'email-change' : 'resend',
          });
        } catch (error) {
          const rateLimited = error instanceof APIError && error.statusCode === 429;
          markAuthRequestFailed(request, {
            status: rateLimited ? 429 : 503,
            code: rateLimited ? 'VERIFICATION_RESEND_LIMIT' : 'EMAIL_DELIVERY_FAILED',
            message: rateLimited
              ? 'Aguarde antes de solicitar outra confirmação.'
              : 'Não foi possível enviar o link de confirmação. Tente novamente.',
          });
          if (reserved) await releaseVerificationEmail(user.email, identifier);
          throw error;
        }
      },
    },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        if (ctx.path === '/sign-in/email' && typeof ctx.body?.email === 'string') {
          ctx.body.email = ctx.body.email.trim().toLowerCase();
        }
        if (ctx.path !== '/sign-in/email' || typeof ctx.body?.email !== 'string') return;
        const email = ctx.body.email;
        const accountMemberships = await getDatabase()
          .select({ active: tenants.active })
          .from(userTenantMemberships)
          .innerJoin(tenants, eq(tenants.id, userTenantMemberships.tenantId))
          .innerJoin(authUsers, eq(authUsers.id, userTenantMemberships.userId))
          .where(eq(authUsers.email, email));
        if (accountMemberships.length > 0 && !accountMemberships.some(({ active }) => active)) {
          throw new APIError('UNAUTHORIZED', {
            message: 'E-mail ou senha inválidos.',
            code: 'INVALID_EMAIL_OR_PASSWORD',
          });
        }
      }),
    },
    user: {
      additionalFields: {
        initialPasswordChoice: { type: 'string', required: false, input: false },
      },
      changeEmail: {
        enabled: true,
        updateEmailWithoutVerification: false,
      },
    },
    session: {
      expiresIn: SESSION_DURATION_SECONDS,
      updateAge: 0,
      disableSessionRefresh: true,
      cookieCache: { enabled: false },
    },
    advanced: {
      database: { validateSchema: false },
      useSecureCookies: process.env.NODE_ENV === 'production',
    },
  });
}

export type AuthInstance = ReturnType<typeof getAuth>;
