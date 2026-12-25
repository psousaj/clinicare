/**
 * Rotas do orçamento (spec 2.1 B). As da equipe são de `crm` (administrador e recepção) e do plano com
 * `sales.quotes`, menos a lista e o cancelamento, que continuam sem ele. As públicas vão pelo token do link.
 */
import { and, eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { followupContracts, getDatabase } from '@clinicare/db';
import { clinicSession } from './auth-routes';
import { requireConsent } from './consents';
import { generateFollowupContract } from './contract-generation';
import { clinicLogoResponse } from './identity-images';
import { permissionError } from './permissions';
import { ipRateLimit } from './public-rate-limit';
import { acceptQuote, quoteClinicId, readPublicQuote } from './quote-public';
import { cancelQuote, createQuote, listQuotes, openQuote, sendQuote, updateQuote } from './quotes';
import { observedClientIp } from './request-ip';

const limit = bodyLimit({ maxSize: 32 * 1024, onError: (c) => c.json({ error: 'O pedido é grande demais.' }, 413) });
const publicLimit = ipRateLimit({ limit: 60, windowMs: 60_000 });
const json = (request: { json(): Promise<unknown> }) => request.json().catch(() => null);

/** Como na criação direta: a geração dos contratos segue depois da resposta, e a falha fica para nova tentativa. */
async function generateContracts(tenantId: string, followupId: string, professionalUserId: string) {
  const pending = await getDatabase().select({ id: followupContracts.id }).from(followupContracts).where(and(
    eq(followupContracts.tenantId, tenantId), eq(followupContracts.followupId, followupId), eq(followupContracts.status, 'generating'),
  ));
  for (const { id } of pending) {
    try { await generateFollowupContract(tenantId, id, professionalUserId); } catch { /* fica em generating/failed, com nova tentativa no cartão */ }
  }
}

export const quoteRoutes = new Hono();

quoteRoutes.use('/api/quotes/*', async (c, next) => { c.header('cache-control', 'no-store'); await next(); });
quoteRoutes.get('/api/quotes', async (c) => {
  c.header('cache-control', 'no-store');
  return c.json(await listQuotes(clinicSession(c).tenantId, { opportunityId: c.req.query('opportunityId'), patientId: c.req.query('patientId') }));
});
quoteRoutes.post('/api/quotes', limit, async (c) => c.json(await createQuote(clinicSession(c), await json(c.req)), 201));
quoteRoutes.put('/api/quotes/:id', limit, async (c) => c.json(await updateQuote(clinicSession(c), c.req.param('id'), await json(c.req))));
quoteRoutes.post('/api/quotes/:id/send', async (c) => c.json(await sendQuote(clinicSession(c), c.req.param('id'))));
quoteRoutes.post('/api/quotes/:id/cancel', limit, async (c) => c.json(await cancelQuote(clinicSession(c), c.req.param('id'), await json(c.req))));
quoteRoutes.post('/api/quotes/:id/open', limit, async (c) => {
  const actor = clinicSession(c);
  const body = await json(c.req) as { depositReceived?: unknown } | null;
  // Registrar a entrada é receber dinheiro.
  if (body?.depositReceived != null && !actor.permissions.includes('payments')) throw permissionError();
  const opened = await openQuote(actor, c.req.param('id'), body);
  if (opened.created) void generateContracts(actor.tenantId, opened.followupId, opened.professionalUserId).catch(() => undefined);
  return c.json(opened.quote);
});

quoteRoutes.get('/public/quotes/:token', publicLimit, async (c) => {
  c.header('cache-control', 'no-store');
  return c.json(await readPublicQuote(c.req.param('token')));
});
quoteRoutes.get('/public/quotes/:token/logo', publicLimit, async (c) => clinicLogoResponse(c, await quoteClinicId(c.req.param('token'))));
quoteRoutes.post('/public/quotes/:token/accept', publicLimit, limit, async (c) => {
  c.header('cache-control', 'no-store');
  const body = await json(c.req);
  return c.json(await acceptQuote(c.req.param('token'), body, requireConsent(body, { current: true }), {
    ip: observedClientIp(c.req.raw) ?? null, userAgent: c.req.header('user-agent') ?? null,
  }));
});
