import { and, eq, inArray, isNull } from 'drizzle-orm';
import {
  closeDatabase,
  getDatabase,
  tenants,
  authUsers,
  authSessions,
  clinicClosures,
  userTenantMemberships,
} from '@clinicare/db';
import { hashPassword, verifyPassword } from 'better-auth/crypto';
import { getAuth } from './auth';

export type ProvisionClinicInput = {
  tenantId?: string;
  clinicName: string;
  administratorName: string;
  email: string;
  password: string;
};

/** Mesmo hash de senha do Better Auth (padrão scrypt), para quem cria ou redefine a credencial fora dele. */
export const hashClinicPassword = (password: string) => hashPassword(password);
export const verifyClinicPassword = (hash: string, password: string) => verifyPassword({ hash, password });

const normalizeEmail = (email: string) => email.trim().toLowerCase();
const requireText = (value: unknown, label: string) => {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${label} é obrigatório.`);
  return value.trim();
};

function validateProvisionInput(input: ProvisionClinicInput) {
  const clinicName = requireText(input.clinicName, 'Nome da clínica');
  const administratorName = requireText(input.administratorName, 'Nome do administrador');
  const email = normalizeEmail(requireText(input.email, 'E-mail'));
  const password = requireText(input.password, 'Senha');
  if (password.length < 8) throw new Error('A senha deve ter pelo menos 8 caracteres.');
  if (!/^\S+@\S+\.\S+$/.test(email)) throw new Error('E-mail inválido.');
  return { clinicName, administratorName, email, password };
}

async function createBetterAuthClinicAdministrator(input: { tenantId: string; administratorName: string; email: string; password: string }) {
  const context = await getAuth().$context;
  const userId = crypto.randomUUID();
  const user = await context.internalAdapter.createUser({
    id: userId,
    name: input.administratorName,
    email: input.email,
    emailVerified: false,
    image: null,
    initialPasswordChoice: 'pending',
  }, { method: 'email-password' });

  try {
    const passwordHash = await context.password.hash(input.password);
    await context.internalAdapter.linkAccount({
      accountId: user.id,
      providerId: 'credential',
      userId: user.id,
      password: passwordHash,
    });
    await getDatabase().insert(userTenantMemberships).values({
      userId: user.id,
      tenantId: input.tenantId,
      role: 'admin',
    }).onConflictDoNothing({
      target: [userTenantMemberships.userId, userTenantMemberships.tenantId],
    });
  } catch (error) {
    await getDatabase().delete(userTenantMemberships).where(eq(userTenantMemberships.userId, user.id)).catch(() => undefined);
    await context.internalAdapter.deleteUser(user.id).catch(() => undefined);
    throw error;
  }

  return user;
}

export async function provisionClinic(input: ProvisionClinicInput) {
  const values = validateProvisionInput(input);
  const database = getDatabase();
  const [tenant] = await database.insert(tenants).values({ id: input.tenantId, name: values.clinicName, active: true }).returning();

  try {
    const user = await createBetterAuthClinicAdministrator({
      tenantId: tenant.id,
      administratorName: values.administratorName,
      email: values.email,
      password: values.password,
    });
    return {
      tenant: { id: tenant.id, name: tenant.name, active: tenant.active },
      administrator: { id: user.id, name: user.name, email: user.email },
    };
  } catch (error) {
    await database.delete(tenants).where(eq(tenants.id, tenant.id)).catch(() => undefined);
    throw error;
  }
}

export type CreateTenantInput = { name: string };
export type CreateAdministratorInput = { tenantId: string; administratorName: string; email: string; password: string };

// Criação avulsa de tenant pelo CLI `manage` (banco vazio sem bootstrap, p. ex.).
export async function createTenant(input: CreateTenantInput) {
  const name = requireText(input.name, 'Nome da clínica');
  if (name.length < 2) throw new Error('Nome da clínica deve ter ao menos 2 caracteres.');
  const [tenant] = await getDatabase().insert(tenants).values({ name, active: true }).returning({ id: tenants.id, name: tenants.name, active: tenants.active });
  return tenant;
}

export async function listTenants() {
  return getDatabase().select({ id: tenants.id, name: tenants.name, active: tenants.active }).from(tenants).orderBy(tenants.name);
}

// Criação avulsa de administrador pelo CLI `manage`. A senha chega pelo
// stdin (prompt oculto) ou --password; nunca é lida do ambiente.
export async function createClinicAdministrator(input: CreateAdministratorInput) {
  const tenantId = requireText(input.tenantId, 'Tenant');
  const administratorName = requireText(input.administratorName, 'Nome do administrador');
  const email = normalizeEmail(requireText(input.email, 'E-mail'));
  const password = requireText(input.password, 'Senha');
  if (password.length < 8) throw new Error('A senha deve ter pelo menos 8 caracteres.');
  if (!/^\S+@\S+\.\S+$/.test(email)) throw new Error('E-mail inválido.');
  const database = getDatabase();
  const [tenant] = await database.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, tenantId));
  if (!tenant) throw new Error('Tenant não encontrado.');
  const [existing] = await database.select({ id: authUsers.id }).from(authUsers).where(eq(authUsers.email, email));
  if (existing) throw new Error('E-mail já está em uso.');
  const user = await createBetterAuthClinicAdministrator({ tenantId, administratorName, email, password });
  return { id: user.id, name: user.name, email: user.email, tenantId };
}

export async function listAdministrators(tenantId?: string) {
  const database = getDatabase();
  // Profissionais e recepção não são administradores, mesmo sendo membros da clínica.
  const where = and(eq(userTenantMemberships.role, 'admin'), tenantId ? eq(userTenantMemberships.tenantId, requireText(tenantId, 'Tenant')) : undefined);
  return database.select({
    id: authUsers.id,
    name: authUsers.name,
    email: authUsers.email,
    tenantId: userTenantMemberships.tenantId,
  }).from(authUsers)
    .innerJoin(userTenantMemberships, eq(userTenantMemberships.userId, authUsers.id))
    .where(where)
    .orderBy(authUsers.email);
}

async function administratorByEmail(email: string) {
  const [user] = await getDatabase().select().from(authUsers).where(eq(authUsers.email, normalizeEmail(email)));
  if (!user) throw new Error('Administrador não encontrado.');
  // Os comandos de administrador não alcançam contas de profissional ou recepção.
  const memberships = await getDatabase().select({ role: userTenantMemberships.role }).from(userTenantMemberships).where(eq(userTenantMemberships.userId, user.id));
  if (memberships.length && !memberships.some(({ role }) => role === 'admin')) throw new Error('Administrador não encontrado.');
  return user;
}

/** Executor de banco: a conexão padrão ou uma transação já aberta por quem chama. */
type TenantExecutor = Pick<ReturnType<typeof getDatabase>, 'select' | 'update' | 'delete'>;

export async function deactivateTenant(tenantId: string, database: TenantExecutor = getDatabase()) {
  const [tenant] = await database.update(tenants).set({ active: false }).where(eq(tenants.id, tenantId)).returning({ id: tenants.id });
  if (!tenant) throw new Error('Tenant não encontrado.');
  const users = await database.select({ id: userTenantMemberships.userId })
    .from(userTenantMemberships)
    .where(eq(userTenantMemberships.tenantId, tenantId));
  if (users.length) {
    await database.delete(authSessions).where(inArray(authSessions.userId, users.map(({ id }) => id)));
  }
  return { tenantId, active: false };
}

/** Clínica em encerramento não volta por desbloqueio: só por `manage tenant reopen` (ADR 0027). */
export class TenantClosingError extends Error {
  readonly code = 'TENANT_CLOSING';
  constructor() { super('A clínica está em encerramento e não pode ser desbloqueada. Para reabrir, use `manage tenant reopen`.'); }
}

export async function reactivateTenant(tenantId: string, database?: TenantExecutor): Promise<{ tenantId: string; active: boolean }> {
  if (!database) return getDatabase().transaction((tx) => reactivateTenant(tenantId, tx));
  // A trava na clínica põe o desbloqueio em fila com o encerramento.
  await database.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, tenantId)).for('no key update');
  const [closure] = await database.select({ id: clinicClosures.id }).from(clinicClosures)
    .where(and(eq(clinicClosures.tenantId, tenantId), isNull(clinicClosures.reopenedAt)));
  if (closure) throw new TenantClosingError();
  const [tenant] = await database.update(tenants).set({ active: true }).where(eq(tenants.id, tenantId)).returning({ id: tenants.id });
  if (!tenant) throw new Error('Tenant não encontrado.');
  return { tenantId, active: true };
}

export async function resetClinicAdministratorPassword(email: string, password: string) {
  const nextPassword = requireText(password, 'Senha');
  if (nextPassword.length < 8) throw new Error('A senha deve ter pelo menos 8 caracteres.');
  const user = await administratorByEmail(email);
  const context = await getAuth().$context;
  const passwordHash = await context.password.hash(nextPassword);
  const [account] = await context.internalAdapter.findAccounts(user.id);
  if (!account) throw new Error('Credencial do administrador não encontrada.');
  await context.internalAdapter.updateAccount(account.id, { password: passwordHash });
  await getDatabase().delete(authSessions).where(eq(authSessions.userId, user.id));
  return { id: user.id, email: user.email };
}

export async function changeClinicAdministratorEmail(email: string, nextEmail: string) {
  const user = await administratorByEmail(email);
  const normalizedEmail = normalizeEmail(requireText(nextEmail, 'Novo e-mail'));
  if (!/^\S+@\S+\.\S+$/.test(normalizedEmail)) throw new Error('E-mail inválido.');
  const [existing] = await getDatabase().select({ id: authUsers.id }).from(authUsers).where(eq(authUsers.email, normalizedEmail));
  if (existing && existing.id !== user.id) throw new Error('E-mail já está em uso.');
  const context = await getAuth().$context;
  await context.internalAdapter.updateUser(user.id, { email: normalizedEmail, emailVerified: false });
  return { id: user.id, email: normalizedEmail };
}

function cliArguments(args: string[]) {
  const [command, ...rest] = args;
  const options = new Map<string, string>();
  for (let index = 0; index < rest.length; index += 2) {
    const key = rest[index];
    const value = rest[index + 1];
    if (!key?.startsWith('--') || value === undefined) throw new Error('Use opções no formato --nome valor.');
    options.set(key.slice(2), value);
  }
  return { command, options };
}

if (import.meta.main) {
  try {
    const { command, options } = cliArguments(Bun.argv.slice(2));
    if (command === 'provision-tenant') {
      console.log(JSON.stringify(await provisionClinic({
        clinicName: options.get('clinic-name') ?? '', administratorName: options.get('admin-name') ?? '',
        email: options.get('admin-email') ?? '', password: options.get('admin-password') ?? '',
      })));
    } else if (command === 'reset-password') {
      console.log(JSON.stringify(await resetClinicAdministratorPassword(options.get('admin-email') ?? '', options.get('admin-password') ?? '')));
    } else if (command === 'change-email') {
      console.log(JSON.stringify(await changeClinicAdministratorEmail(options.get('admin-email') ?? '', options.get('new-email') ?? '')));
    } else if (command === 'deactivate-tenant') {
      console.log(JSON.stringify(await deactivateTenant(requireText(options.get('tenant-id'), 'Tenant'))));
    } else if (command === 'reactivate-tenant') {
      console.log(JSON.stringify(await reactivateTenant(requireText(options.get('tenant-id'), 'Tenant'))));
    } else {
      throw new Error('Comando inválido. Use provision-tenant, reset-password, change-email, deactivate-tenant ou reactivate-tenant.');
    }
  } catch (error) {
    console.error(error instanceof TenantClosingError ? `${error.code}: ${error.message}` : error instanceof Error ? error.message : error);
    process.exitCode = 1;
  } finally {
    await closeDatabase();
  }
}
