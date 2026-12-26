/**
 * Alertas da anamnese (ADR 0030), de `clinical`. Como no resto do que é clínico, ler o que o paciente já respondeu
 * não exige funcionalidade do plano.
 */
import { Hono } from 'hono';
import { listPatientAnamnesisAlerts } from './anamnesis-alerts';
import { clinicSession } from './auth-routes';

export const anamnesisAlertRoutes = new Hono();

anamnesisAlertRoutes.get('/api/patients/:id/anamnesis-alerts', async (c) => {
  c.header('cache-control', 'no-store');
  const alerts = await listPatientAnamnesisAlerts(clinicSession(c).tenantId, c.req.param('id'));
  return alerts ? c.json({ alerts }) : c.json({ error: 'Paciente não encontrado.' }, 404);
});
