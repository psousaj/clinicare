import { Hono, type Context, type Next } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import {
  ADMIN_SESSION_SECONDS, authenticatePlatformAdmin, createAdminSession, destroyAdminSession, resolveAdminSession, type PlatformAdmin,
} from './accounts';
import {
  AdminError, applyClinicSubscription, getClinic, listClinics, listPlanCatalog, listPlanRequests, resolvePlanRequest, setClinicActive, updatePlanCatalog,
} from './clinics';
import {
  getClinicEntitlements, listFeatureCatalog, planImpact, removeClinicEntitlement, setClinicEntitlement, updatePlanFeatures,
} from './entitlements';
import { createClinic, resetClinicAdministratorPassword } from './clinic-accounts';
import { createLoginThrottle } from './login-throttle';
import { createResendMailer, notifyPlanActive } from './plan-email';

const SESSION_COOKIE = 'clinicare_admin_session';
type Env = { Variables: { admin: PlatformAdmin } };

/**
 * Escritas só são aceitas quando o navegador declara a origem do próprio painel (defesa contra CSRF):
 * a mesma do Host, ou uma das origens confiáveis explícitas (em dev, o Vite, cujo proxy troca o Host).
 */
export function isTrustedOrigin(request: Request, trustedOrigins: readonly string[] = []) {
  const origin = request.headers.get('origin');
  if (!origin) return false;
  if (trustedOrigins.includes(origin)) return true;
  const host = request.headers.get('host');
  try { return !!host && new URL(origin).host === host; } catch { return false; }
}

const body = async (c: Context) => (await c.req.json().catch(() => null) ?? {}) as Record<string, unknown>;

export function createAdminApp({ secureCookie = process.env.NODE_ENV === 'production', throttle = createLoginThrottle(), trustedOrigins = [] as readonly string[], mailer = createResendMailer() } = {}) {
  const requireAdmin = async (c: Context<Env>, next: Next) => {
    const admin = await resolveAdminSession(getCookie(c, SESSION_COOKIE));
    if (!admin) return c.json({ error: 'Autenticação necessária.' }, 401);
    c.set('admin', admin);
    await next();
  };

  const app = new Hono<Env>()
    .use('/api/*', async (c, next) => {
      c.header('Cache-Control', 'no-store');
      c.header('X-Content-Type-Options', 'nosniff');
      c.header('X-Frame-Options', 'DENY');
      c.header('Referrer-Policy', 'no-referrer');
      if (!['GET', 'HEAD', 'OPTIONS'].includes(c.req.method) && !isTrustedOrigin(c.req.raw, trustedOrigins)) {
        return c.json({ error: 'Origem não autorizada.' }, 403);
      }
      await next();
    })
    .onError((error, c) => {
      if (error instanceof AdminError) return c.json({ error: error.message }, error.status);
      // Nunca o erro inteiro: o erro de consulta do Drizzle traz os parâmetros da query (e-mails, hashes).
      const cause = error.cause as { code?: unknown; message?: unknown } | undefined;
      console.error('[clinicare-admin] erro inesperado', {
        route: `${c.req.method} ${c.req.path}`,
        name: error.name,
        ...(typeof cause?.code === 'string' ? { code: cause.code } : {}),
        message: (typeof cause?.message === 'string' ? cause.message : error.message).split('\n', 1)[0]!.replace(/params:.*/s, '').slice(0, 300),
      });
      return c.json({ error: 'Erro interno do painel.' }, 500);
    })
    .get('/api/health', (c) => c.json({ ok: true }))
    .get('/api/session', async (c) => {
      const admin = await resolveAdminSession(getCookie(c, SESSION_COOKIE));
      return admin ? c.json({ admin }) : c.json({ error: 'Autenticação necessária.' }, 401);
    })
    .post('/api/session', async (c) => {
      const { email, password } = await body(c);
      if (typeof email !== 'string' || typeof password !== 'string' || !email || !password) return c.json({ error: 'Informe e-mail e senha.' }, 400);
      const key = email.trim().toLowerCase().slice(0, 320);
      if (!throttle.attempt(key)) return c.json({ error: 'Muitas tentativas. Aguarde alguns minutos.' }, 429);
      const admin = await authenticatePlatformAdmin(email, password);
      if (!admin) return c.json({ error: 'E-mail ou senha inválidos.' }, 401);
      throttle.succeed(key);
      const session = await createAdminSession(admin.id);
      setCookie(c, SESSION_COOKIE, session.token, { httpOnly: true, sameSite: 'Strict', secure: secureCookie, path: '/', maxAge: ADMIN_SESSION_SECONDS });
      return c.json({ admin });
    })
    .delete('/api/session', async (c) => {
      await destroyAdminSession(getCookie(c, SESSION_COOKIE));
      deleteCookie(c, SESSION_COOKIE, { path: '/' });
      return c.json({ ok: true });
    })
    .use('/api/*', requireAdmin)
    .get('/api/clinics', async (c) => c.json(await listClinics()))
    .get('/api/clinics/:id', async (c) => c.json(await getClinic(c.req.param('id'))))
    .post('/api/clinics/:id/subscription', async (c) => {
      const { planId, status } = await body(c);
      const tenantId = c.req.param('id');
      const { activatedPlanId } = await applyClinicSubscription({ adminId: c.get('admin').id, tenantId, planId, status });
      // O aviso sai logo depois de a mudança estar gravada, antes de qualquer outra leitura; o resultado vai junto para o operador saber se chegou.
      const planEmail = activatedPlanId ? await notifyPlanActive(mailer, { tenantId, planId: activatedPlanId }) : null;
      return c.json({ ...await getClinic(tenantId), planEmail });
    })
    .post('/api/clinics', async (c) => {
      const { clinicName, administratorName, email } = await body(c);
      return c.json(await createClinic({ adminId: c.get('admin').id, clinicName, administratorName, email }), 201);
    })
    .post('/api/clinics/:id/administrators/password-reset', async (c) => c.json(await resetClinicAdministratorPassword({ adminId: c.get('admin').id, tenantId: c.req.param('id'), userId: (await body(c)).userId })))
    .post('/api/clinics/:id/active', async (c) => c.json(await setClinicActive({ adminId: c.get('admin').id, tenantId: c.req.param('id'), active: (await body(c)).active })))
    .get('/api/requests', async (c) => {
      const status = c.req.query('status');
      if (status && !['pending', 'approved', 'rejected', 'withdrawn'].includes(status)) return c.json({ error: 'Filtro inválido.' }, 400);
      return c.json(await listPlanRequests({ status }));
    })
    .post('/api/requests/:id/resolve', async (c) => {
      const { decision, note } = await body(c);
      const { activatedPlanId, ...resolved } = await resolvePlanRequest({ adminId: c.get('admin').id, requestId: c.req.param('id'), decision, note });
      const planEmail = activatedPlanId ? await notifyPlanActive(mailer, { tenantId: resolved.tenantId, planId: activatedPlanId }) : null;
      return c.json({ ...resolved, planEmail });
    })
    .get('/api/plans', async (c) => c.json(await listPlanCatalog()))
    .put('/api/plans/:id', async (c) => c.json(await updatePlanCatalog(c.get('admin').id, c.req.param('id'), await body(c))))
    .get('/api/features', async (c) => c.json(await listFeatureCatalog()))
    .get('/api/plans/:id/impact', async (c) => c.json(await planImpact(c.req.param('id'))))
    .put('/api/plans/:id/features', async (c) => c.json(await updatePlanFeatures(c.get('admin').id, c.req.param('id'), await body(c))))
    .get('/api/clinics/:id/entitlements', async (c) => c.json(await getClinicEntitlements(c.req.param('id'))))
    .put('/api/clinics/:id/entitlements/:featureId', async (c) => c.json(await setClinicEntitlement({ adminId: c.get('admin').id, tenantId: c.req.param('id'), featureId: c.req.param('featureId'), body: await body(c) })))
    .delete('/api/clinics/:id/entitlements/:featureId', async (c) => c.json(await removeClinicEntitlement({ adminId: c.get('admin').id, tenantId: c.req.param('id'), featureId: c.req.param('featureId') })))
    .all('/api/*', (c) => c.json({ error: 'Rota não encontrada.' }, 404));
  return app;
}
