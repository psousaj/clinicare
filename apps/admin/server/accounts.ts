import { and, eq, gt, lt } from 'drizzle-orm';
import { getDatabase, platformAdmins, platformAdminSessions } from '@clinicare/db';

export const ADMIN_SESSION_SECONDS = 12 * 60 * 60;
export const MIN_ADMIN_PASSWORD_LENGTH = 12;

export type PlatformAdmin = { id: string; name: string; email: string };

export const normalizeAdminEmail = (email: string) => email.trim().toLowerCase();

function validatePassword(password: string) {
  if (password.length < MIN_ADMIN_PASSWORD_LENGTH) {
    throw new Error(`A senha deve ter pelo menos ${MIN_ADMIN_PASSWORD_LENGTH} caracteres.`);
  }
}

const hashToken = (token: string) => new Bun.CryptoHasher('sha256').update(token).digest('hex');

export async function createPlatformAdmin(input: { name: string; email: string; password: string }): Promise<PlatformAdmin> {
  const name = input.name.trim();
  const email = normalizeAdminEmail(input.email);
  if (!name) throw new Error('Nome é obrigatório.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('E-mail inválido.');
  validatePassword(input.password);
  const db = getDatabase();
  const [existing] = await db.select({ id: platformAdmins.id }).from(platformAdmins).where(eq(platformAdmins.email, email));
  if (existing) throw new Error('Já existe um administrador da plataforma com este e-mail.');
  // Corrida entre duas criações: a unicidade do banco decide e a mensagem continua a mesma.
  const [created] = await db.insert(platformAdmins)
    .values({ name, email, passwordHash: await Bun.password.hash(input.password) })
    .onConflictDoNothing({ target: platformAdmins.email })
    .returning({ id: platformAdmins.id, name: platformAdmins.name, email: platformAdmins.email });
  if (!created) throw new Error('Já existe um administrador da plataforma com este e-mail.');
  return created;
}

export async function listPlatformAdmins() {
  return getDatabase().select({
    id: platformAdmins.id, name: platformAdmins.name, email: platformAdmins.email,
    active: platformAdmins.active, createdAt: platformAdmins.createdAt,
  }).from(platformAdmins).orderBy(platformAdmins.createdAt);
}

async function adminByEmail(email: string) {
  const [admin] = await getDatabase().select().from(platformAdmins).where(eq(platformAdmins.email, normalizeAdminEmail(email)));
  if (!admin) throw new Error('Administrador da plataforma não encontrado.');
  return admin;
}

/** Trocar a senha ou desativar a conta derruba todas as sessões abertas dela. */
export async function setPlatformAdminPassword(email: string, password: string) {
  validatePassword(password);
  const admin = await adminByEmail(email);
  const passwordHash = await Bun.password.hash(password);
  await getDatabase().transaction(async (tx) => {
    await tx.update(platformAdmins).set({ passwordHash, updatedAt: new Date() }).where(eq(platformAdmins.id, admin.id));
    await tx.delete(platformAdminSessions).where(eq(platformAdminSessions.adminId, admin.id));
  });
  return { id: admin.id, email: admin.email };
}

export async function setPlatformAdminActive(email: string, active: boolean) {
  const admin = await adminByEmail(email);
  await getDatabase().transaction(async (tx) => {
    await tx.update(platformAdmins).set({ active, updatedAt: new Date() }).where(eq(platformAdmins.id, admin.id));
    if (!active) await tx.delete(platformAdminSessions).where(eq(platformAdminSessions.adminId, admin.id));
  });
  return { id: admin.id, email: admin.email, active };
}

let dummyHash: Promise<string> | undefined;

/** Verifica sempre um hash, mesmo sem conta, para não revelar pelo tempo quais e-mails existem. */
export async function authenticatePlatformAdmin(email: string, password: string): Promise<PlatformAdmin | null> {
  const [admin] = await getDatabase().select().from(platformAdmins).where(eq(platformAdmins.email, normalizeAdminEmail(email)));
  const hash = admin?.passwordHash ?? await (dummyHash ??= Bun.password.hash(crypto.randomUUID()));
  const valid = await Bun.password.verify(password, hash).catch(() => false);
  if (!admin || !admin.active || !valid) return null;
  return { id: admin.id, name: admin.name, email: admin.email };
}

export async function createAdminSession(adminId: string) {
  const token = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url');
  const expiresAt = new Date(Date.now() + ADMIN_SESSION_SECONDS * 1000);
  const db = getDatabase();
  await db.delete(platformAdminSessions).where(lt(platformAdminSessions.expiresAt, new Date()));
  await db.insert(platformAdminSessions).values({ adminId, tokenHash: hashToken(token), expiresAt });
  return { token, expiresAt };
}

export async function resolveAdminSession(token: string | undefined): Promise<PlatformAdmin | null> {
  if (!token) return null;
  const [row] = await getDatabase().select({ id: platformAdmins.id, name: platformAdmins.name, email: platformAdmins.email })
    .from(platformAdminSessions)
    .innerJoin(platformAdmins, eq(platformAdmins.id, platformAdminSessions.adminId))
    .where(and(eq(platformAdminSessions.tokenHash, hashToken(token)), gt(platformAdminSessions.expiresAt, new Date()), eq(platformAdmins.active, true)));
  return row ?? null;
}

export async function destroyAdminSession(token: string | undefined) {
  if (!token) return;
  await getDatabase().delete(platformAdminSessions).where(eq(platformAdminSessions.tokenHash, hashToken(token)));
}
