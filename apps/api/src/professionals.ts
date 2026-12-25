import { and, asc, eq, inArray } from 'drizzle-orm';
import { authUsers, getDatabase, professionals, userTenantMemberships } from '@clinicare/db';
import { photoUrl } from './identity-images';

/** Papéis que podem ser escolhidos como quem atende. */
const ATTENDING_ROLES = ['admin', 'professional'];
const unavailable = () => Object.assign(new Error('Profissional não encontrado na equipe ativa da clínica.'), { status: 400, code: 'PROFESSIONAL_UNAVAILABLE' });

/**
 * Exige, no momento da escolha, vínculo ativo na clínica com papel que atende. A trava compartilhada faz uma
 * desativação simultânea esperar o fim da transação de quem escolheu.
 */
export async function requireAttendingMember(tx: any, tenantId: string, userId: unknown): Promise<string> {
  if (typeof userId !== 'string' || !userId) throw unavailable();
  const [member] = await tx.select({ userId: userTenantMemberships.userId }).from(userTenantMemberships)
    .where(and(
      eq(userTenantMemberships.tenantId, tenantId), eq(userTenantMemberships.userId, userId),
      eq(userTenantMemberships.active, true), inArray(userTenantMemberships.role, ATTENDING_ROLES),
    ))
    .for('share');
  if (!member) throw unavailable();
  return member.userId;
}

/** Perfil profissional da própria pessoa na clínica: a geração de contrato o exige de quem a aciona. */
export async function findProfessionalProfile(executor: any, tenantId: string, userId: string) {
  const [profile] = await executor.select().from(professionals)
    .where(and(eq(professionals.tenantId, tenantId), eq(professionals.userId, userId), eq(professionals.active, true)));
  return profile;
}

export async function listProfessionals(tenantId: string) {
  const rows = await getDatabase().select({ id: authUsers.id, name: authUsers.name, photoObjectKey: authUsers.photoObjectKey }).from(userTenantMemberships)
    .innerJoin(authUsers, eq(authUsers.id, userTenantMemberships.userId))
    .where(and(eq(userTenantMemberships.tenantId, tenantId), eq(userTenantMemberships.active, true), inArray(userTenantMemberships.role, ATTENDING_ROLES)))
    .orderBy(asc(authUsers.name), asc(authUsers.id));
  return rows.map(({ photoObjectKey, ...row }) => ({ ...row, photoUrl: photoUrl(row.id, photoObjectKey) }));
}

/**
 * Nome de cada pessoa citada em registros da clínica, mesmo que o vínculo esteja inativo. Passe só ids lidos de
 * registros da própria clínica.
 */
export async function memberNames(executor: any, userIds: Array<string | null | undefined>): Promise<Map<string, string>> {
  const ids = [...new Set(userIds.filter((id): id is string => !!id))];
  if (!ids.length) return new Map();
  const rows = await executor.select({ id: authUsers.id, name: authUsers.name }).from(authUsers).where(inArray(authUsers.id, ids));
  return new Map(rows.map((row: { id: string; name: string }) => [row.id, row.name]));
}

/** O registro por extenso, como sai na impressão: `CREFITO 123/CE`. */
export const formatRegistration = (profile: { registrationType: string; registrationNumber: string; registrationState: string | null }) =>
  `${profile.registrationType} ${profile.registrationNumber}${profile.registrationState ? `/${profile.registrationState}` : ''}`;

/** Registro profissional de cada pessoa citada em registros da clínica. Quem não tem perfil não aparece. */
export async function memberRegistrations(executor: any, tenantId: string, userIds: Array<string | null | undefined>): Promise<Map<string, string>> {
  const ids = [...new Set(userIds.filter((id): id is string => !!id))];
  if (!ids.length) return new Map();
  const rows = await executor.select().from(professionals).where(and(eq(professionals.tenantId, tenantId), inArray(professionals.userId, ids)));
  return new Map(rows.map((row: typeof professionals.$inferSelect) => [row.userId, formatRegistration(row)]));
}
