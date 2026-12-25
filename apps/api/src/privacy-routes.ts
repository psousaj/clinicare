/**
 * Identificação da clínica controladora, para a política de privacidade que os formulários públicos apontam
 * (ADR 0023). Sem sessão e só com o que identifica a empresa: nome, CNPJ, endereço e telefone do cadastro.
 */
import { Hono } from 'hono';
import { and, eq } from 'drizzle-orm';
import type { ClinicIdentification } from '@clinicare/config/legal';
import { clinicSites, getDatabase, tenants } from '@clinicare/db';
import { slugProblem } from './clinic-site/slug';
import { isUuid } from './patients';
import { ipRateLimit } from './public-rate-limit';

const fields = { name: tenants.name, cnpj: tenants.cnpj, address: tenants.address, phone: tenants.phone };

/** `clinic` é o id da clínica ou o endereço do site dela no ar. */
async function clinicIdentification(clinic: string): Promise<ClinicIdentification | null> {
  const byId = isUuid(clinic);
  if (!byId && slugProblem(clinic) === 'invalid') return null;
  const db = getDatabase();
  const [row] = byId
    ? await db.select(fields).from(tenants).where(and(eq(tenants.id, clinic), eq(tenants.active, true)))
    : await db.select(fields).from(clinicSites).innerJoin(tenants, eq(tenants.id, clinicSites.tenantId))
      .where(and(eq(clinicSites.slug, clinic), eq(clinicSites.published, true), eq(tenants.active, true)));
  if (!row) return null;
  return {
    name: row.name,
    ...(row.cnpj ? { cnpj: row.cnpj } : {}),
    ...(row.address ? { address: row.address } : {}),
    ...(row.phone ? { phone: row.phone } : {}),
  };
}

export const privacyRoutes = new Hono();
privacyRoutes.get('/public/clinics/:clinic/identification', ipRateLimit({ limit: 60, windowMs: 60_000 }), async (c) => {
  const found = await clinicIdentification(c.req.param('clinic'));
  c.header('cache-control', 'no-store');
  return found ? c.json(found) : c.json({ error: 'Clínica não encontrada.', code: 'CLINIC_NOT_FOUND' }, 404);
});
