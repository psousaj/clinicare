import { and, asc, desc, eq } from 'drizzle-orm';
import { authUsers, getDatabase, userTenantMemberships } from '@clinicare/db';
import { hasEntitlement } from './entitlements';

/**
 * O administrador que continua entrando quando o plano não inclui equipe: entre os ativos com e-mail confirmado, o de
 * vínculo mais antigo. Só se nenhum confirmou vale o ativo mais antigo, para um convite não confirmado não trancar a clínica.
 */
export async function principalAdminUserId(tenantId: string): Promise<string | undefined> {
  const [member] = await getDatabase().select({ userId: userTenantMemberships.userId }).from(userTenantMemberships)
    .innerJoin(authUsers, eq(authUsers.id, userTenantMemberships.userId))
    .where(and(eq(userTenantMemberships.tenantId, tenantId), eq(userTenantMemberships.role, 'admin'), eq(userTenantMemberships.active, true)))
    .orderBy(desc(authUsers.emailVerified), asc(userTenantMemberships.createdAt), asc(userTenantMemberships.userId))
    .limit(1);
  return member?.userId;
}

/**
 * Equipe é de plano pago, conferido a cada requisição: sem `team.members` efetivo só o administrador principal entra
 * (ADR 0011). O principal só é consultado quando falta o recurso.
 */
export async function blockedByTeamPlan(tenantId: string, member: { userId: string; role: string }) {
  if (await hasEntitlement(tenantId, 'team.members')) return false;
  return member.role !== 'admin' || (await principalAdminUserId(tenantId)) !== member.userId;
}
