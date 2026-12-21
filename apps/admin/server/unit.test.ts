import { describe, expect, it } from 'bun:test';
import { createAdminApp, isTrustedOrigin } from './app';
import { resolveAdminConfig } from './config';
import { createLoginThrottle } from './login-throttle';
import { parseOptions } from './manage';
import { parsePriceToCents } from '../src/price';
import { generateTemporaryPassword } from './clinic-accounts';
import { createResendMailer, renderPlanActiveEmail } from './plan-email';
import { checkPlanFeatures, parseEntitlementInput } from './entitlements';
import { type PlanMatrix, PLAN_ORDER, planFeaturesViolation, planToSaveFirst } from '../src/plan-matrix';
import { clinicFeatureActions } from '../src/clinic-feature-actions';

const request = (headers: Record<string, string>) => new Request('http://127.0.0.1:3100/api/session', { method: 'POST', headers });

describe('admin origin check', () => {
  it('accepts only the panel origin or an explicitly trusted one', () => {
    expect(isTrustedOrigin(request({ origin: 'http://127.0.0.1:3100', host: '127.0.0.1:3100' }))).toBe(true);
    expect(isTrustedOrigin(request({ origin: 'http://evil.test', host: '127.0.0.1:3100' }))).toBe(false);
    expect(isTrustedOrigin(request({ host: '127.0.0.1:3100' }))).toBe(false);
    expect(isTrustedOrigin(request({ origin: 'not a url', host: '127.0.0.1:3100' }))).toBe(false);
    expect(isTrustedOrigin(request({ origin: 'http://127.0.0.1:5174', host: '127.0.0.1:3100' }), ['http://127.0.0.1:5174'])).toBe(true);
  });

  it('rejects cross-origin writes before touching authentication or the database', async () => {
    const app = createAdminApp();
    const response = await app.request('/api/session', { method: 'POST', headers: { origin: 'http://evil.test', host: '127.0.0.1:3100', 'content-type': 'application/json' }, body: '{}' });
    expect(response.status).toBe(403);
    expect(response.headers.get('cache-control')).toBe('no-store');
  });
});

describe('admin login throttle', () => {
  it('counts the attempt up front and blocks per account until the window passes', () => {
    let now = 0;
    const throttle = createLoginThrottle({ maxFailures: 3, windowMs: 1000, now: () => now });
    expect([throttle.attempt('a'), throttle.attempt('a'), throttle.attempt('a')]).toEqual([true, true, true]);
    expect(throttle.attempt('a')).toBe(false);
    expect(throttle.attempt('b')).toBe(true);
    now = 1001;
    expect(throttle.attempt('a')).toBe(true);
  });

  it('forgets attempts after a successful login and prunes expired keys', () => {
    let now = 0;
    const throttle = createLoginThrottle({ maxFailures: 2, windowMs: 1000, now: () => now });
    throttle.attempt('a');
    throttle.succeed('a');
    expect([throttle.attempt('a'), throttle.attempt('a')]).toEqual([true, true]);
    for (let index = 0; index < 50; index += 1) throttle.attempt(`spray-${index}`);
    now = 1001;
    throttle.attempt('fresh');
    expect(throttle.size()).toBe(1);
  });

  it('refuses a throttled account whatever X-Forwarded-For says', async () => {
    const throttle = createLoginThrottle({ maxFailures: 1 });
    throttle.attempt('someone@example.test');
    const app = createAdminApp({ throttle });
    const response = await app.request('/api/session', {
      method: 'POST',
      headers: { origin: 'http://127.0.0.1:3100', host: '127.0.0.1:3100', 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.9' },
      body: JSON.stringify({ email: ' Someone@Example.test ', password: 'whatever-password' }),
    });
    expect(response.status).toBe(429);
  });
});

describe('admin config', () => {
  it('binds to loopback by default on dedicated ports, trusting the Vite origin only in development', () => {
    expect(resolveAdminConfig({})).toEqual({
      host: '127.0.0.1', apiPort: 3100, webPort: 5174, production: false, secureCookie: false,
      trustedOrigins: ['http://127.0.0.1:5174', 'http://localhost:5174'],
    });
    expect(resolveAdminConfig({ NODE_ENV: 'production' })).toMatchObject({ production: true, secureCookie: true, trustedOrigins: [] });
  });

  it('accepts explicit trusted origins and an explicit cookie override for tunnels', () => {
    expect(resolveAdminConfig({ NODE_ENV: 'production', ADMIN_TRUSTED_ORIGINS: 'https://admin.example.test, http://localhost:9000', ADMIN_COOKIE_SECURE: 'false' }))
      .toMatchObject({ secureCookie: false, trustedOrigins: ['https://admin.example.test', 'http://localhost:9000'] });
    expect(() => resolveAdminConfig({ ADMIN_TRUSTED_ORIGINS: 'https://admin.example.test/path' })).toThrow('origem inválida');
    expect(() => resolveAdminConfig({ ADMIN_COOKIE_SECURE: 'no' })).toThrow('ADMIN_COOKIE_SECURE');
  });

  it('refuses ports that collide with each other or with the commercial app', () => {
    expect(() => resolveAdminConfig({ ADMIN_API_PORT: '5174' })).toThrow('diferentes');
    expect(() => resolveAdminConfig({ ADMIN_API_PORT: '3000', API_PORT: '3000' })).toThrow('API_PORT');
    expect(() => resolveAdminConfig({ ADMIN_WEB_PORT: '5173', WEB_PORT: '5173' })).toThrow('WEB_PORT');
    expect(() => resolveAdminConfig({ ADMIN_API_PORT: 'abc' })).toThrow('ADMIN_API_PORT');
  });
});

describe('catalog price input', () => {
  it('reads comma or dot decimals without multiplying by a hundred', () => {
    expect(parsePriceToCents('149,90')).toBe(14990);
    expect(parsePriceToCents('149.90')).toBe(14990);
    expect(parsePriceToCents('1.499,90')).toBe(149990);
    expect(parsePriceToCents('99')).toBe(9900);
    expect(parsePriceToCents('  ')).toBeNull();
  });

  it('rejects anything that is not a plain amount', () => {
    for (const value of ['-1', 'abc', '1,2,3', '10,999', '1e3', '12345678', '1.4.9,90', '1.49,90', ',90']) expect(parsePriceToCents(value)).toBeUndefined();
  });
});

describe('platform-admin CLI options', () => {
  it('parses flag pairs and rejects malformed input', () => {
    expect(parseOptions(['--name', 'Ana Souza', '--email', 'ana@example.test'])).toEqual({ name: 'Ana Souza', email: 'ana@example.test' });
    expect(() => parseOptions(['--email'])).toThrow('Informe um valor');
    expect(() => parseOptions(['solto'])).toThrow('Argumento inesperado');
    expect(() => parseOptions(['--password', 'segredo-na-linha'])).toThrow('não é aceita como argumento');
  });
});

describe('plan-active email', () => {
  it('names the plan and the clinic, escapes what the clinic typed and links to the app', () => {
    const message = renderPlanActiveEmail({ name: 'Ana <b>Souza</b>', clinicName: 'Clínica <script>', planId: 'pro', url: 'https://app.example.test/' });
    expect(message.subject).toBe('Seu plano Pró está ativo — Clínicare');
    expect(message.html).toContain('Clínica &lt;script&gt;');
    expect(message.html).not.toContain('<script>');
    expect(message.html).toContain('href="https://app.example.test/"');
    expect(message.text).toContain('Olá, Ana. O plano Pró da clínica Clínica <script> já está ativo');
    expect(renderPlanActiveEmail({ name: '', clinicName: 'C', planId: 'standard', url: null }).html).not.toContain('<a ');
  });

  it('reports itself as not configured instead of failing when the provider keys are absent', async () => {
    expect(await createResendMailer({})({ to: 'a@example.test', subject: 's', html: 'h', text: 't' })).toBe(false);
    expect(await createResendMailer({ RESEND_API_KEY: 'key' })({ to: 'a@example.test', subject: 's', html: 'h', text: 't' })).toBe(false);
  });
});

describe('temporary clinic passwords', () => {
  it('are long, URL-safe and never repeat', () => {
    const passwords = new Set(Array.from({ length: 50 }, generateTemporaryPassword));
    expect(passwords.size).toBe(50);
    for (const password of passwords) expect(password).toMatch(/^[A-Za-z0-9_-]{20}$/);
  });
});

describe('clinic entitlement input', () => {
  const now = new Date('2026-12-21T12:00:00Z');
  it('accepts grant and revoke with a trimmed reason and an optional future expiry', () => {
    expect(parseEntitlementInput({ mode: 'grant', reason: '  bônus de teste ' }, now)).toEqual({ mode: 'grant', reason: 'bônus de teste', expiresAt: null });
    expect(parseEntitlementInput({ mode: 'revoke', reason: 'x', expiresAt: null }, now).expiresAt).toBeNull();
    expect(parseEntitlementInput({ mode: 'grant', reason: 'x', expiresAt: '2026-12-22T00:00:00Z' }, now).expiresAt?.toISOString()).toBe('2026-12-22T00:00:00.000Z');
  });

  it('rejects an unknown mode, a blank reason and an invalid or past expiry', () => {
    const bad = (input: Record<string, unknown>) => () => parseEntitlementInput(input as never, now);
    expect(bad({ mode: 'inherit', reason: 'x' })).toThrow('liberar ou bloquear');
    expect(bad({ reason: 'x' })).toThrow('liberar ou bloquear');
    expect(bad({ mode: 'grant', reason: '   ' })).toThrow('motivo');
    expect(bad({ mode: 'grant', reason: 1 })).toThrow('motivo');
    expect(bad({ mode: 'grant', reason: 'x'.repeat(501) })).toThrow('500');
    expect(bad({ mode: 'grant', reason: 'x', expiresAt: 'amanhã' })).toThrow('inválida');
    expect(bad({ mode: 'grant', reason: 'x', expiresAt: 123 })).toThrow('inválida');
    expect(bad({ mode: 'grant', reason: 'x', expiresAt: '2026-12-21T12:00:00Z' })).toThrow('futuro');
    expect(bad({ mode: 'grant', reason: 'x', expiresAt: '2026-01-01T00:00:00Z' })).toThrow('futuro');
  });
});

describe('plan matrix validation in the panel', () => {
  const names = new Map([['a', 'Agenda'], ['b', 'Bônus'], ['c', 'Contratos']]);
  const saved: PlanMatrix = { free: ['a'], standard: ['a', 'b'], pro: ['a', 'b', 'c'] };

  it('repeats the API messages for the cumulative rule, the Free loss and unknown ids', () => {
    expect(planFeaturesViolation('standard', ['b'], saved, names)).toBe('Standard precisa incluir "Agenda", que já faz parte do Free: um plano superior inclui tudo do inferior.');
    expect(planFeaturesViolation('pro', ['a', 'c'], saved, names)).toBe('Pró precisa incluir "Bônus", que já faz parte do Standard: um plano superior inclui tudo do inferior.');
    expect(planFeaturesViolation('free', [], saved, names)).toBe('O Free não pode perder funcionalidades que já oferece: Agenda.');
    expect(planFeaturesViolation('free', ['a', 'c'], saved, names)).toBe('Standard precisa incluir "Contratos", que já faz parte do Free: um plano superior inclui tudo do inferior.');
    expect(planFeaturesViolation('pro', ['a', 'b', 'c', 'x'], saved, names)).toBe('Funcionalidade fora do catálogo: x.');
    expect(planFeaturesViolation('standard', ['a', 'b', 'c'], saved, names)).toBeNull();
    expect(planFeaturesViolation('standard', ['b', 'a', 'a'], saved, names)).toBeNull();
  });

  it('agrees with the server check on every matrix of three features', () => {
    const subsets = Array.from({ length: 8 }, (_, mask) => ['a', 'b', 'c'].filter((_, bit) => mask & (1 << bit)));
    const server = (planId: (typeof PLAN_ORDER)[number], requested: string[], matrix: PlanMatrix) => {
      try {
        checkPlanFeatures(planId, [...requested].sort(), new Map(Object.entries(matrix)), names);
        return null;
      } catch (error) {
        return (error as Error).message;
      }
    };
    let compared = 0;
    for (const free of subsets) for (const standard of subsets) for (const pro of subsets) {
      const matrix: PlanMatrix = { free, standard, pro };
      for (const planId of PLAN_ORDER) for (const requested of subsets) {
        expect(planFeaturesViolation(planId, requested, matrix, names)).toBe(server(planId, requested, matrix));
        compared += 1;
      }
    }
    expect(compared).toBe(8 ** 3 * 3 * 8);
  });

  it('points to the plan whose draft must be saved first when the order is what fails', () => {
    // Incluir "c" no Free exige o Standard com "c": o rascunho do Standard já tem, então ele vai antes.
    const adding = { ...saved, free: ['a', 'c'], standard: ['a', 'b', 'c'] };
    expect(planToSaveFirst('free', adding, saved, names)).toBe('standard');
    // Retirar "b" do Pró e do Standard: o Standard vai antes.
    const removing = { ...saved, standard: ['a'], pro: ['a', 'c'] };
    expect(planToSaveFirst('pro', removing, saved, names)).toBe('standard');
    // Sem rascunho que resolva, nada a sugerir.
    expect(planToSaveFirst('standard', { ...saved, standard: ['b'] }, saved, names)).toBeNull();
  });
});

describe('clinic feature actions', () => {
  const override = (mode: 'grant' | 'revoke', expired = false) => ({ mode, reason: 'x', expiresAt: null, expired });
  it('offers only what changes access today, plus inheriting when an exception is recorded', () => {
    expect(clinicFeatureActions({ inPlan: true, override: null })).toEqual({ change: 'revoke', inherit: false });
    expect(clinicFeatureActions({ inPlan: false, override: null })).toEqual({ change: 'grant', inherit: false });
    expect(clinicFeatureActions({ inPlan: false, override: override('grant') })).toEqual({ change: null, inherit: true });
    expect(clinicFeatureActions({ inPlan: true, override: override('revoke') })).toEqual({ change: null, inherit: true });
  });

  it('treats an expired or redundant exception as no exception, keeping inherit to clear the record', () => {
    expect(clinicFeatureActions({ inPlan: false, override: override('grant', true) })).toEqual({ change: 'grant', inherit: true });
    expect(clinicFeatureActions({ inPlan: true, override: override('revoke', true) })).toEqual({ change: 'revoke', inherit: true });
    expect(clinicFeatureActions({ inPlan: true, override: override('grant') })).toEqual({ change: 'revoke', inherit: true });
    expect(clinicFeatureActions({ inPlan: false, override: override('revoke') })).toEqual({ change: 'grant', inherit: true });
  });
});
