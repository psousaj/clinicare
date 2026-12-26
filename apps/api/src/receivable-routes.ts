/**
 * Rotas de vencimentos (spec 2.1 D), de `payments`. Gravar parcelas exige `finance.installments`; ler o que existe e
 * remover um cronograma, não: ninguém fica preso a um atraso por ter perdido o recurso.
 */
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { clinicSession } from './auth-routes';
import { requireEntitlement } from './entitlements';
import { setInstallments } from './installment-store';
import { listReceivables } from './receivables';

const limit = bodyLimit({ maxSize: 16 * 1024, onError: (c) => c.json({ error: 'O pedido é grande demais.' }, 413) });

export const receivableRoutes = new Hono();

receivableRoutes.put('/api/followups/:id/installments', limit, async (c) => {
  c.header('cache-control', 'no-store');
  const actor = clinicSession(c);
  const body = await c.req.json().catch(() => null) as { installments?: unknown } | null;
  const removing = Array.isArray(body?.installments) && body.installments.length === 0;
  if (!removing) await requireEntitlement(actor.tenantId, 'finance.installments');
  return c.json(await setInstallments(actor, c.req.param('id'), body));
});

receivableRoutes.get('/api/receivables', async (c) => {
  c.header('cache-control', 'no-store');
  return c.json(await listReceivables(clinicSession(c), { status: c.req.query('status'), cursor: c.req.query('cursor'), limit: c.req.query('limit') }));
});
