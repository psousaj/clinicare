import { and, eq } from 'drizzle-orm';
import {
  authAccounts, authSessions, authUsers, getDatabase, platformAdminAuditLog, tenants, userTenantMemberships,
} from '@clinicare/db';
import { hashClinicPassword } from '@clinicare/api/src/admin-commands';
import { AdminError, isUuid } from './clinics';

// Mesma regra do login do app (Better Auth valida com z.email()): só ASCII e domínio com TLD de 2+ letras.
// Um e-mail aceito aqui e recusado lá criaria uma conta que nunca consegue entrar.
const LOGIN_EMAIL = /^(?!\.)(?!.*\.\.)([A-Za-z0-9_'+\-.]*)[A-Za-z0-9_+-]@([A-Za-z0-9][A-Za-z0-9-]*\.)+[A-Za-z]{2,}$/;
const text = (value: unknown, label: string, max: number) => {
  if (typeof value !== 'string' || !value.trim()) throw new AdminError(`${label} é obrigatório.`);
  if (value.trim().length > max) throw new AdminError(`${label} é longo demais.`);
  return value.trim();
};
const isUniqueViolation = (error: unknown): boolean => !!error && typeof error === 'object'
  && ((error as { code?: unknown }).code === '23505' || isUniqueViolation((error as { cause?: unknown }).cause));

/**
 * O erro de consulta do Drizzle carrega os parâmetros (aqui, o hash da senha): para o log segue só o código do banco.
 */
function sanitized(error: unknown) {
  if (error instanceof AdminError) return error;
  let code: unknown;
  for (let current: unknown = error; current && typeof current === 'object' && code === undefined; current = (current as { cause?: unknown }).cause) code = (current as { code?: unknown }).code;
  return new Error(`Falha ao gravar a credencial da clínica${typeof code === 'string' ? ` (${code})` : ''}.`);
}

/**
 * Senha provisória: gerada pelo servidor, mostrada uma única vez ao operador e nunca gravada em claro.
 * A clínica é convidada a trocá-la no primeiro acesso (`initial_password_choice = 'pending'`).
 */
export function generateTemporaryPassword() {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(15))).toString('base64url');
}

/**
 * Cria a clínica e o primeiro administrador dela numa única transação, com auditoria.
 * A clínica nasce no Free e o e-mail fica por confirmar: a confirmação continua sendo do dono do endereço.
 */
export async function createClinic(input: { adminId: string; clinicName: unknown; administratorName: unknown; email: unknown }) {
  const clinicName = text(input.clinicName, 'Nome da clínica', 200);
  if (clinicName.length < 2) throw new AdminError('Nome da clínica deve ter ao menos 2 caracteres.');
  const administratorName = text(input.administratorName, 'Nome do administrador', 200);
  const email = text(input.email, 'E-mail', 320).toLowerCase();
  if (!LOGIN_EMAIL.test(email)) throw new AdminError('E-mail inválido.');
  const temporaryPassword = generateTemporaryPassword();
  const inUse = new AdminError('Já existe uma conta com este e-mail.', 409);
  let created: { tenantId: string; userId: string };
  try {
    created = await getDatabase().transaction(async (tx) => {
      const [existing] = await tx.select({ id: authUsers.id }).from(authUsers).where(eq(authUsers.email, email));
      if (existing) throw inUse;
      const passwordHash = await hashClinicPassword(temporaryPassword);
      const [tenant] = await tx.insert(tenants).values({ name: clinicName, active: true }).returning({ id: tenants.id });
      const userId = crypto.randomUUID();
      await tx.insert(authUsers).values({ id: userId, name: administratorName, email, emailVerified: false, initialPasswordChoice: 'pending' });
      await tx.insert(authAccounts).values({ id: crypto.randomUUID(), accountId: userId, providerId: 'credential', userId, password: passwordHash });
      await tx.insert(userTenantMemberships).values({ userId, tenantId: tenant!.id, role: 'admin' });
      await tx.insert(platformAdminAuditLog).values({ adminId: input.adminId, action: 'clinic.create', tenantId: tenant!.id, detail: { administratorEmail: email } });
      return { tenantId: tenant!.id, userId };
    });
  } catch (error) {
    // Duas criações simultâneas com o mesmo e-mail: a unicidade do banco decide.
    if (isUniqueViolation(error)) throw inUse;
    throw sanitized(error);
  }
  // A resposta sai só do que já está em mãos: depois do commit nada pode fazer a senha provisória se perder.
  return { clinic: { id: created.tenantId, name: clinicName }, administrator: { id: created.userId, name: administratorName, email }, temporaryPassword };
}

/**
 * Redefine a senha de um administrador da clínica: nova senha provisória, sessões abertas encerradas
 * e convite para trocar a senha no próximo acesso, tudo junto com o registro de auditoria.
 */
export async function resetClinicAdministratorPassword(input: { adminId: string; tenantId: string; userId: unknown }) {
  if (!isUuid(input.tenantId)) throw new AdminError('Clínica não encontrada.', 404);
  if (typeof input.userId !== 'string' || !input.userId) throw new AdminError('Informe o administrador.');
  const userId = input.userId;
  const temporaryPassword = generateTemporaryPassword();
  const administrator = await getDatabase().transaction(async (tx) => {
    const [member] = await tx.select({ id: authUsers.id, name: authUsers.name, email: authUsers.email })
      .from(userTenantMemberships).innerJoin(authUsers, eq(authUsers.id, userTenantMemberships.userId))
      .where(and(eq(userTenantMemberships.tenantId, input.tenantId), eq(userTenantMemberships.userId, userId), eq(userTenantMemberships.role, 'admin'), eq(userTenantMemberships.active, true)));
    if (!member) throw new AdminError('Administrador não encontrado nesta clínica.', 404);
    // Duas redefinições simultâneas ficam em fila: a senha devolvida por último é a que vale.
    await tx.select({ id: authUsers.id }).from(authUsers).where(eq(authUsers.id, member.id)).for('update');
    const passwordHash = await hashClinicPassword(temporaryPassword);
    const updated = await tx.update(authAccounts).set({ password: passwordHash, updatedAt: new Date() })
      .where(and(eq(authAccounts.userId, member.id), eq(authAccounts.providerId, 'credential'))).returning({ id: authAccounts.id });
    if (updated.length === 0) throw new AdminError('Este administrador não tem credencial de senha.', 409);
    await tx.delete(authSessions).where(eq(authSessions.userId, member.id));
    await tx.update(authUsers).set({ initialPasswordChoice: 'pending', updatedAt: new Date() }).where(eq(authUsers.id, member.id));
    await tx.insert(platformAdminAuditLog).values({ adminId: input.adminId, action: 'clinic.password_reset', tenantId: input.tenantId, detail: { administratorEmail: member.email } });
    return { name: member.name, email: member.email };
  }).catch((error) => { throw sanitized(error); });
  return { administrator, temporaryPassword };
}
