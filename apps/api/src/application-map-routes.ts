/**
 * Rotas do mapa de aplicações. Montadas em `app.ts` com `app.route`, então a guarda de `/api/*` e o tratamento de
 * erro de lá valem aqui. Escrever exige `clinical.application_map`; ler o que já foi registrado, não.
 */
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import {
  CANCELLED_ATTENDANCE, createApplicationProduct, getApplicationMap, getPreviousApplicationMap, listApplicationProducts,
  replaceApplicationMap, updateApplicationProduct, type ApplicationMap,
} from './application-map';
import { clinicSession } from './auth-routes';
import { requireEntitlement } from './entitlements';

/** Folga sobre o maior mapa possível (200 pontos com todos os textos no limite). */
const MAP_BODY_LIMIT = 1024 * 1024;
const FEATURE = 'clinical.application_map';

/**
 * `requireAttendanceEdit` é a exigência de plano que a edição do atendimento já faz (atendimento de acompanhamento ou
 * de evento). Vem de `app.ts`, para haver uma regra só.
 */
export function applicationMapRoutes(requireAttendanceEdit: (tenantId: string, attendanceId: string) => Promise<void>) {
  const requireWrite = async (tenantId: string, attendanceId: string) => {
    await requireEntitlement(tenantId, FEATURE);
    await requireAttendanceEdit(tenantId, attendanceId);
  };

  /** Se pode editar e, se não, por quê. O cancelamento vem antes do plano, por ser definitivo. */
  async function view(tenantId: string, { status, ...map }: ApplicationMap) {
    let readOnlyReason: { code: string; message: string } | null = status === 'performed' ? null : { ...CANCELLED_ATTENDANCE };
    if (!readOnlyReason) {
      try {
        await requireWrite(tenantId, map.attendanceId);
      } catch (error) {
        const { status: httpStatus, code, message } = error as Error & { status?: number; code?: string };
        if (httpStatus !== 403 || !code) throw error;
        readOnlyReason = { code, message };
      }
    }
    return { ...map, canEdit: !readOnlyReason, readOnlyReason };
  }

  return new Hono()
    .use('/api/application-products/*', async (c, next) => {
      c.header('cache-control', 'no-store');
      await next();
    })
    .get('/api/attendances/:id/applications', async (c) => {
      const { tenantId } = clinicSession(c);
      c.header('cache-control', 'no-store');
      return c.json(await view(tenantId, await getApplicationMap(tenantId, c.req.param('id'))));
    })
    .put('/api/attendances/:id/applications', bodyLimit({ maxSize: MAP_BODY_LIMIT, onError: (c) => c.json({ error: 'O mapa é grande demais.' }, 413) }), async (c) => {
      const actor = clinicSession(c);
      c.header('cache-control', 'no-store');
      await requireWrite(actor.tenantId, c.req.param('id'));
      return c.json(await view(actor.tenantId, await replaceApplicationMap(actor, c.req.param('id'), await c.req.json().catch(() => null))));
    })
    .get('/api/attendances/:id/applications/previous', async (c) => {
      c.header('cache-control', 'no-store');
      return c.json(await getPreviousApplicationMap(clinicSession(c).tenantId, c.req.param('id')));
    })
    .get('/api/application-products', async (c) => c.json(await listApplicationProducts(clinicSession(c).tenantId, c.req.query('includeInactive') === 'true')))
    .post('/api/application-products', async (c) => {
      const { tenantId } = clinicSession(c);
      await requireEntitlement(tenantId, FEATURE);
      return c.json(await createApplicationProduct(tenantId, await c.req.json().catch(() => null)), 201);
    })
    .patch('/api/application-products/:id', async (c) => {
      const { tenantId } = clinicSession(c);
      await requireEntitlement(tenantId, FEATURE);
      return c.json(await updateApplicationProduct(tenantId, c.req.param('id'), await c.req.json().catch(() => null)));
    });
}
