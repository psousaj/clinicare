import { Hono } from 'hono';
import { clinicSession } from './auth-routes';
import { getReceptionCash, getReceptionToday, registerArrival, undoArrival } from './reception';

export const receptionRoutes = new Hono();

receptionRoutes.get('/api/reception/today', async (c) => c.json(await getReceptionToday(clinicSession(c))));
receptionRoutes.get('/api/reception/cash', async (c) => c.json(await getReceptionCash(clinicSession(c), c.req.query('date'))));
receptionRoutes.post('/api/appointments/:id/arrival', async (c) => c.json(await registerArrival(clinicSession(c), c.req.param('id'))));
receptionRoutes.delete('/api/appointments/:id/arrival', async (c) => c.json(await undoArrival(clinicSession(c), c.req.param('id'))));
