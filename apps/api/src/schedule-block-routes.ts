import { Hono } from 'hono';
import { clinicSession } from './auth-routes';
import { createScheduleBlock, deleteScheduleBlock, listBlockOccurrences, updateScheduleBlock } from './schedule-blocks';

export const scheduleBlockRoutes = new Hono();

scheduleBlockRoutes.get('/api/schedule-blocks', async (c) => c.json(await listBlockOccurrences(clinicSession(c).tenantId, c.req.query('from'), c.req.query('to'))));
scheduleBlockRoutes.post('/api/schedule-blocks', async (c) => c.json(await createScheduleBlock(clinicSession(c), await c.req.json().catch(() => null)), 201));
scheduleBlockRoutes.put('/api/schedule-blocks/:id', async (c) => c.json(await updateScheduleBlock(clinicSession(c), c.req.param('id'), await c.req.json().catch(() => null))));
scheduleBlockRoutes.delete('/api/schedule-blocks/:id', async (c) => c.json(await deleteScheduleBlock(clinicSession(c), c.req.param('id'))));
