/** Conexão do WhatsApp da clínica (ADR 0028), de quem gerencia a clínica. */
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { clinicSession } from './auth-routes';
import { connectWhatsapp, getWhatsapp, removeWhatsapp, updateWhatsapp } from './whatsapp';

const limit = bodyLimit({ maxSize: 1024, onError: (c) => c.json({ error: 'O pedido é grande demais.' }, 413) });
// O QR code dá acesso ao número: nunca fica em cache.
const actorOf = (c: Context) => { c.header('cache-control', 'no-store'); return clinicSession(c); };

export const whatsappRoutes = new Hono();

whatsappRoutes.get('/api/whatsapp', async (c) => c.json(await getWhatsapp(actorOf(c).tenantId)));
whatsappRoutes.post('/api/whatsapp/connect', async (c) => c.json(await connectWhatsapp(actorOf(c))));
whatsappRoutes.patch('/api/whatsapp', limit, async (c) => c.json(await updateWhatsapp(actorOf(c), await c.req.json().catch(() => null))));
whatsappRoutes.delete('/api/whatsapp', async (c) => c.json(await removeWhatsapp(actorOf(c))));
