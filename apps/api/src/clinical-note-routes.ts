/**
 * Rotas da evolução clínica (ADR 0022), todas de `clinical`: a recepção não recebe nada daqui, e nada disto entra
 * nas respostas que ela consome. Escrever exige `patient.clinical_notes`; ler o que já foi registrado, não.
 */
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { clinicSession } from './auth-routes';
import {
  createClinicalNote, createPatientProblem, listClinicalNotes, listPatientProblems, resolvePatientProblem, voidClinicalNote,
} from './clinical-notes';
import { requireEntitlement } from './entitlements';

/** Folga sobre 20.000 caracteres, mesmo que todos escapados no JSON. */
const limit = bodyLimit({ maxSize: 256 * 1024, onError: (c) => c.json({ error: 'O texto é grande demais.' }, 413) });

const readBody = (c: Context) => c.req.json().catch(() => null);

async function read(c: Context) {
  c.header('cache-control', 'no-store');
  return clinicSession(c);
}

async function write(c: Context) {
  const actor = await read(c);
  await requireEntitlement(actor.tenantId, 'patient.clinical_notes');
  return actor;
}

export const clinicalNoteRoutes = new Hono();

clinicalNoteRoutes.get('/api/patients/:id/clinical-notes', async (c) =>
  c.json(await listClinicalNotes((await read(c)).tenantId, c.req.param('id'))));

clinicalNoteRoutes.post('/api/patients/:id/clinical-notes', limit, async (c) =>
  c.json(await createClinicalNote(await write(c), c.req.param('id'), await readBody(c)), 201));

clinicalNoteRoutes.post('/api/clinical-notes/:id/void', limit, async (c) =>
  c.json(await voidClinicalNote(await write(c), c.req.param('id'), await readBody(c))));

clinicalNoteRoutes.get('/api/patients/:id/problems', async (c) =>
  c.json(await listPatientProblems((await read(c)).tenantId, c.req.param('id'))));

clinicalNoteRoutes.post('/api/patients/:id/problems', limit, async (c) =>
  c.json(await createPatientProblem(await write(c), c.req.param('id'), await readBody(c)), 201));

clinicalNoteRoutes.post('/api/patient-problems/:id/resolve', async (c) =>
  c.json(await resolvePatientProblem(await write(c), c.req.param('id'))));
