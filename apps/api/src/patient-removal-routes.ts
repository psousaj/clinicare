import { Hono } from 'hono';
import { clinicSession } from './auth-routes';
import { archivePatient, erasePatient, getPatientRemoval, unarchivePatient } from './patient-removal';

export const patientRemovalRoutes = new Hono();

patientRemovalRoutes.get('/api/patients/:id/removal', async (c) => {
  const result = await getPatientRemoval(clinicSession(c).tenantId, c.req.param('id'));
  return result ? c.json(result) : c.json({ error: 'Paciente não encontrado.' }, 404);
});

patientRemovalRoutes.post('/api/patients/:id/archive', async (c) => {
  const result = await archivePatient(clinicSession(c), c.req.param('id'), await c.req.json().catch(() => null));
  // A recusa leva a lista ou o saldo, que o tratamento de erro comum não repassa.
  return result.refused ? c.json(result.refused, 409) : c.json(result.patient);
});

patientRemovalRoutes.post('/api/patients/:id/unarchive', async (c) => c.json(await unarchivePatient(clinicSession(c), c.req.param('id'))));

patientRemovalRoutes.post('/api/patients/:id/erase', async (c) => {
  const result = await erasePatient(clinicSession(c), c.req.param('id'), await c.req.json().catch(() => null));
  return result.refused ? c.json(result.refused, 409) : c.json(result);
});
