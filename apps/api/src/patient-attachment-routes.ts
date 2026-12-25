/**
 * Rotas dos anexos (spec 2.1 F), todas de `clinical`. Só enviar exige `patient.attachments`: quem
 * deixou o plano continua lendo, baixando e tirando um arquivo enviado por engano.
 */
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { clinicSession } from './auth-routes';
import { requireEntitlement } from './entitlements';
import { attachmentFile, createAttachment, deleteAttachment, listAttachments, presignAttachment } from './patient-attachments';

/** Só JSON pequeno passa por aqui: o arquivo vai direto ao storage. */
const limit = bodyLimit({ maxSize: 32 * 1024, onError: (c) => c.json({ error: 'O pedido é grande demais.' }, 413) });

const readBody = (c: Context) => c.req.json().catch(() => null);

function read(c: Context) {
  c.header('cache-control', 'no-store');
  return clinicSession(c);
}

async function write(c: Context) {
  const actor = read(c);
  await requireEntitlement(actor.tenantId, 'patient.attachments');
  return actor;
}

export const patientAttachmentRoutes = new Hono();

patientAttachmentRoutes.get('/api/patients/:id/attachments', async (c) =>
  c.json(await listAttachments(read(c).tenantId, c.req.param('id'))));

patientAttachmentRoutes.post('/api/patients/:id/attachments/presign', limit, async (c) =>
  c.json(await presignAttachment(await write(c), c.req.param('id'), await readBody(c))));

patientAttachmentRoutes.post('/api/patients/:id/attachments', limit, async (c) =>
  c.json(await createAttachment(await write(c), c.req.param('id'), await readBody(c)), 201));

patientAttachmentRoutes.get('/api/patient-attachments/:id/file', async (c) =>
  c.json(await attachmentFile(read(c).tenantId, c.req.param('id'))));

patientAttachmentRoutes.delete('/api/patient-attachments/:id', limit, async (c) =>
  c.json(await deleteAttachment(read(c), c.req.param('id'), await readBody(c))));
