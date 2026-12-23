import { and, asc, eq } from 'drizzle-orm';
import { getDatabase, userTenantMemberships } from '@clinicare/db';
import { hasEntitlement } from './entitlements';

/** O administrador que continua entrando quando o plano não inclui equipe: o ativo com o vínculo mais antigo. */
export async function principalAdminUserId(tenantId: string): Promise<string | undefined> {
  const [member] = await getDatabase().select({ userId: userTenantMemberships.userId }).from(userTenantMemberships)
    .where(and(eq(userTenantMemberships.tenantId, tenantId), eq(userTenantMemberships.role, 'admin'), eq(userTenantMemberships.active, true)))
    .orderBy(asc(userTenantMemberships.createdAt), asc(userTenantMemberships.userId))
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
