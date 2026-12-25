import { and, asc, desc, eq, gt, isNull, ne, or, sql } from 'drizzle-orm';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  authAccounts, authSessions, authUsers, buildProtectedAad, clinicInvitations, decryptValue, encryptValue, getDatabase,
  searchHmac, SEARCH_HMAC_KEY_VERSION, tenants, userTenantMemberships,
} from '@clinicare/db';
import { hashClinicPassword } from './admin-commands';
import { getAuth, releaseEmailSend, reserveEmailSend } from './auth';
import { authHandler, type ClinicSession } from './auth-routes';
import { recordClinicAudit } from './clinic-audit';
import { appUrl, deliverEmail } from './email-delivery';
import { renderInvitationEmail } from './email-templates';
import { hasEntitlement, requireEntitlement } from './entitlements';
import { logger } from './logger';
import { principalAdminUserId } from './team-access';
import { logoUrl, photoUrl } from './identity-images';
import { membersWithHistory } from './team-history';
import { CLINIC_ROLES, isClinicRole, permissionError, permissionsFor, roleAllows, type ClinicRole } from './permissions';

export const INVITATION_DAYS = 7;
const EMAILS_PER_ADDRESS_PER_HOUR = 3;
const EMAILS_PER_CLINIC_PER_HOUR = 30;
// Mesma regra do login (z.email() do Better Auth): um convite que não pudesse virar conta não serviria.
const LOGIN_EMAIL = /^(?!\.)(?!.*\.\.)([A-Za-z0-9_'+\-.]*)[A-Za-z0-9_+-]@([A-Za-z0-9][A-Za-z0-9-]*\.)+[A-Za-z]{2,}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

type Database = ReturnType<typeof getDatabase>;
type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];
type InvitationRow = typeof clinicInvitations.$inferSelect;

const failure = (message: string, status: 400 | 401 | 403 | 404 | 409 | 429, code: string) => Object.assign(new Error(message), { status, code });
// Inexistente, vencido, revogado ou já usado: a mesma resposta.
const invalidInvitation = () => failure('Convite inválido ou expirado.', 404, 'INVITATION_INVALID');
const loginRequired = () => failure('Já existe uma conta com este e-mail. Entre com ela para aceitar o convite.', 401, 'INVITATION_LOGIN_REQUIRED');

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');
const newToken = () => randomBytes(32).toString('base64url');
const expiryFromNow = () => new Date(Date.now() + INVITATION_DAYS * 86400000);
const emailHash = (tenantId: string, email: string) => searchHmac(tenantId, 'email', email, 1, 'clinic_invitations');
const emailAad = (tenantId: string, id: string) => buildProtectedAad(tenantId, 'clinic_invitations', id, 'email');
const protectEmail = (tenantId: string, id: string, email: string) => {
  const value = encryptValue(email, emailAad(tenantId, id));
  return { emailCiphertext: value.ciphertext, emailNonce: value.nonce, emailKeyVersion: value.keyVersion };
};
const invitationEmail = (row: InvitationRow) => decryptValue({ ciphertext: row.emailCiphertext, nonce: row.emailNonce, keyVersion: row.emailKeyVersion }, emailAad(row.tenantId, row.id));
const invitationResponse = (row: InvitationRow) => ({
  id: row.id, email: invitationEmail(row), role: row.role as ClinicRole, createdAt: row.createdAt, expiresAt: row.expiresAt,
  expired: row.expiresAt <= new Date(), emailSent: row.emailSentAt !== null, invitedByUserId: row.invitedByUserId,
});
const pending = and(isNull(clinicInvitations.acceptedAt), isNull(clinicInvitations.revokedAt));

const invitationUrl = (token: string) => appUrl(`/convite/${token}`).toString();

/** Devolve `false` quando o e-mail não saiu; o convite continua válido pelo link copiável. */
const sendInvitationEmail = (input: { to: string; clinicName: string; role: ClinicRole; url: string }) =>
  deliverEmail('invitation', input.to, renderInvitationEmail({ clinicName: input.clinicName, role: input.role, url: input.url, expiresInDays: INVITATION_DAYS }));

/** Reserva uma tentativa nos dois limites (endereço na clínica e clínica); devolve como desfazer. */
async function reserveInvitationSend(tenantId: string, email: string) {
  const keys = [
    { identifier: `clinic-invitation:${createHash('sha256').update(`${tenantId}:${email}`).digest('hex')}`, limit: EMAILS_PER_ADDRESS_PER_HOUR },
    { identifier: `clinic-invitation-tenant:${tenantId}`, limit: EMAILS_PER_CLINIC_PER_HOUR },
  ];
  const reserved: string[] = [];
  const release = async () => { for (const identifier of reserved) await releaseEmailSend(identifier); };
  for (const { identifier, limit } of keys) {
    if (!(await reserveEmailSend(identifier, limit))) {
      await release();
      throw failure('Muitos convites em pouco tempo. Aguarde antes de enviar outro.', 429, 'INVITATION_RATE_LIMIT');
    }
    reserved.push(identifier);
  }
  return release;
}

/** Trava a linha da clínica: toda mudança de equipe de uma clínica acontece em fila. */
async function lockTeam(tx: Transaction, tenantId: string) {
  const [clinic] = await tx.select({ name: tenants.name, active: tenants.active }).from(tenants).where(eq(tenants.id, tenantId)).for('no key update');
  return clinic;
}

async function isActiveAdmin(executor: Pick<Database, 'select'>, tenantId: string, userId: string) {
  const [member] = await executor.select({ role: userTenantMemberships.role, active: userTenantMemberships.active }).from(userTenantMemberships)
    .where(and(eq(userTenantMemberships.tenantId, tenantId), eq(userTenantMemberships.userId, userId)));
  return member?.role === 'admin' && member.active;
}

/** Trava a equipe e reconfere quem age: outra pessoa pode tê-lo rebaixado enquanto a requisição esperava. */
async function lockTeamAsAdmin(tx: Transaction, actor: ClinicSession) {
  const clinic = await lockTeam(tx, actor.tenantId);
  if (!clinic || !(await isActiveAdmin(tx, actor.tenantId, actor.userId))) throw permissionError();
  return clinic;
}

async function memberByEmail(executor: Pick<Database, 'select'>, tenantId: string, email: string) {
  const [member] = await executor.select({ userId: userTenantMemberships.userId }).from(userTenantMemberships)
    .innerJoin(authUsers, eq(authUsers.id, userTenantMemberships.userId))
    .where(and(eq(userTenantMemberships.tenantId, tenantId), sql`lower(${authUsers.email}) = ${email}`));
  return member;
}
const alreadyMember = () => failure('Esta pessoa já faz parte da equipe. Se o acesso estiver desativado, reative-o.', 409, 'TEAM_ALREADY_MEMBER');

const memberColumns = {
  userId: userTenantMemberships.userId, name: authUsers.name, email: authUsers.email,
  role: userTenantMemberships.role, active: userTenantMemberships.active, createdAt: userTenantMemberships.createdAt,
  emailVerified: authUsers.emailVerified, photoObjectKey: authUsers.photoObjectKey,
};

/** Acrescenta a cada vínculo se é a própria pessoa, se pode ser removido e se o plano atual o deixa sem acesso. */
async function describeMembers<T extends { userId: string; emailVerified: boolean; photoObjectKey: string | null }>(actor: ClinicSession, members: T[]) {
  const candidates = members.filter((member) => !member.emailVerified && member.userId !== actor.userId).map((member) => member.userId);
  const withHistory = await membersWithHistory(getDatabase(), actor.tenantId, candidates);
  const hasTeam = await hasEntitlement(actor.tenantId, 'team.members');
  const principal = hasTeam ? undefined : await principalAdminUserId(actor.tenantId);
  return members.map(({ photoObjectKey, ...member }) => ({
    ...member,
    photoUrl: photoUrl(member.userId, photoObjectKey),
    isSelf: member.userId === actor.userId,
    removable: candidates.includes(member.userId) && !withHistory.has(member.userId),
    planBlocked: !hasTeam && member.userId !== principal,
  }));
}

export async function listTeam(actor: ClinicSession) {
  const db = getDatabase();
  const [members, invitations] = await Promise.all([
    db.select(memberColumns).from(userTenantMemberships)
      .innerJoin(authUsers, eq(authUsers.id, userTenantMemberships.userId))
      .where(eq(userTenantMemberships.tenantId, actor.tenantId))
      .orderBy(asc(authUsers.name), asc(authUsers.id)),
    db.select().from(clinicInvitations)
      .where(and(eq(clinicInvitations.tenantId, actor.tenantId), pending))
      .orderBy(desc(clinicInvitations.createdAt)),
  ]);
  return {
    members: await describeMembers(actor, members),
    invitations: invitations.map(invitationResponse),
  };
}

/** Envia o e-mail de um convite já gravado e monta a resposta, com o link copiável. */
async function deliverInvitation(row: InvitationRow, tokens: { email: string; link: string }, clinicName: string, release: () => Promise<void>) {
  const sent = await sendInvitationEmail({ to: invitationEmail(row), clinicName, role: row.role as ClinicRole, url: invitationUrl(tokens.email) });
  let emailSentAt: Date | null = null;
  if (sent) {
    emailSentAt = new Date();
    // Só marca o envio do token que ainda vale: um reenvio simultâneo pode já o ter trocado.
    await getDatabase().update(clinicInvitations).set({ emailSentAt })
      .where(and(eq(clinicInvitations.id, row.id), eq(clinicInvitations.emailTokenHash, hashToken(tokens.email))));
  } else await release();
  return { invitation: invitationResponse({ ...row, emailSentAt }), emailSent: sent, link: invitationUrl(tokens.link) };
}

export async function createInvitation(actor: ClinicSession, body: unknown) {
  await requireEntitlement(actor.tenantId, 'team.members');
  const input = (body ?? {}) as { email?: unknown; role?: unknown };
  const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : '';
  if (email.length > 254 || !LOGIN_EMAIL.test(email)) throw failure('E-mail inválido.', 400, 'INVITATION_EMAIL_INVALID');
  if (!isClinicRole(input.role)) throw failure(`Perfil inválido. Use ${CLINIC_ROLES.join(', ')}.`, 400, 'TEAM_ROLE_INVALID');
  const role = input.role;
  const release = await reserveInvitationSend(actor.tenantId, email);
  const tokens = { email: newToken(), link: newToken() };
  let created: { row: InvitationRow; clinicName: string };
  try {
    created = await getDatabase().transaction(async (tx) => {
      const clinic = await lockTeamAsAdmin(tx, actor);
      if (await memberByEmail(tx, actor.tenantId, email)) throw alreadyMember();
      const hash = emailHash(actor.tenantId, email);
      const [current] = await tx.select().from(clinicInvitations)
        .where(and(eq(clinicInvitations.tenantId, actor.tenantId), eq(clinicInvitations.emailSearchHash, hash), pending)).for('update');
      if (current && current.expiresAt > new Date()) throw failure('Já existe um convite pendente para este e-mail. Reenvie-o ou cancele-o.', 409, 'INVITATION_PENDING');
      // Vencido não impede um convite novo.
      if (current) await revoke(tx, actor, current.id, 'expired');
      const id = randomUUID();
      const [row] = await tx.insert(clinicInvitations).values({
        id, tenantId: actor.tenantId, ...protectEmail(actor.tenantId, id, email),
        emailSearchHash: hash, emailSearchKeyVersion: SEARCH_HMAC_KEY_VERSION, role,
        emailTokenHash: hashToken(tokens.email), linkTokenHash: hashToken(tokens.link),
        expiresAt: expiryFromNow(), invitedByUserId: actor.userId,
      }).returning();
      await recordClinicAudit(tx, { tenantId: actor.tenantId, actorUserId: actor.userId, action: 'team.invitation.create', targetType: 'invitation', targetId: id, detail: { role } });
      return { row: row!, clinicName: clinic.name };
    });
  } catch (error) {
    await release();
    throw error;
  }
  return deliverInvitation(created.row, tokens, created.clinicName, release);
}

/** Reenviar gera dois tokens novos (os anteriores deixam de valer) e mais sete dias. */
export async function resendInvitation(actor: ClinicSession, id: string) {
  await requireEntitlement(actor.tenantId, 'team.members');
  const notFound = () => failure('Convite não encontrado.', 404, 'INVITATION_NOT_FOUND');
  if (!UUID.test(id)) throw notFound();
  const own = and(eq(clinicInvitations.tenantId, actor.tenantId), eq(clinicInvitations.id, id), pending);
  const [found] = await getDatabase().select().from(clinicInvitations).where(own);
  if (!found) throw notFound();
  const email = invitationEmail(found);
  const release = await reserveInvitationSend(actor.tenantId, email);
  const tokens = { email: newToken(), link: newToken() };
  let updated: { row: InvitationRow; clinicName: string };
  try {
    updated = await getDatabase().transaction(async (tx) => {
      const clinic = await lockTeamAsAdmin(tx, actor);
      if (await memberByEmail(tx, actor.tenantId, email)) throw alreadyMember();
      const [row] = await tx.update(clinicInvitations).set({
        emailTokenHash: hashToken(tokens.email), linkTokenHash: hashToken(tokens.link), expiresAt: expiryFromNow(),
        // Quem reenvia passa a responder pelo convite: é quem tem o link copiável.
        invitedByUserId: actor.userId, emailSentAt: null, updatedAt: new Date(),
      }).where(own).returning();
      if (!row) throw notFound();
      await recordClinicAudit(tx, { tenantId: actor.tenantId, actorUserId: actor.userId, action: 'team.invitation.resend', targetType: 'invitation', targetId: id, detail: { role: row.role } });
      return { row, clinicName: clinic.name };
    });
  } catch (error) {
    await release();
    throw error;
  }
  return deliverInvitation(updated.row, tokens, updated.clinicName, release);
}

async function revoke(tx: Transaction, actor: ClinicSession, id: string, reason: 'manual' | 'expired' | 'inviter_lost_access') {
  const now = new Date();
  const [row] = await tx.update(clinicInvitations).set({ revokedAt: now, updatedAt: now })
    .where(and(eq(clinicInvitations.tenantId, actor.tenantId), eq(clinicInvitations.id, id), pending))
    .returning({ id: clinicInvitations.id });
  if (row) await recordClinicAudit(tx, { tenantId: actor.tenantId, actorUserId: actor.userId, action: 'team.invitation.revoke', targetType: 'invitation', targetId: id, detail: { reason } });
  return !!row;
}

export async function revokeInvitation(actor: ClinicSession, id: string) {
  const notFound = () => failure('Convite não encontrado.', 404, 'INVITATION_NOT_FOUND');
  if (!UUID.test(id)) throw notFound();
  await getDatabase().transaction(async (tx) => {
    await lockTeamAsAdmin(tx, actor);
    if (!(await revoke(tx, actor, id, 'manual'))) throw notFound();
  });
  return { revoked: true };
}

export async function updateMember(actor: ClinicSession, userId: string, body: unknown) {
  const input = (body ?? {}) as { role?: unknown; active?: unknown };
  if (input.role === undefined && input.active === undefined) throw failure('Informe o perfil ou a situação.', 400, 'TEAM_CHANGE_INVALID');
  if (input.role !== undefined && !isClinicRole(input.role)) throw failure(`Perfil inválido. Use ${CLINIC_ROLES.join(', ')}.`, 400, 'TEAM_ROLE_INVALID');
  if (input.active !== undefined && typeof input.active !== 'boolean') throw failure('Situação inválida.', 400, 'TEAM_CHANGE_INVALID');
  if (userId === actor.userId) throw failure('Você não pode alterar o próprio perfil nem se desativar.', 403, 'TEAM_SELF_CHANGE');
  const role = input.role as ClinicRole | undefined;
  const active = input.active as boolean | undefined;
  // Consultado antes da transação.
  const planAllowsMembers = await hasEntitlement(actor.tenantId, 'team.members');

  await getDatabase().transaction(async (tx) => {
    await lockTeamAsAdmin(tx, actor);
    const target = and(eq(userTenantMemberships.tenantId, actor.tenantId), eq(userTenantMemberships.userId, userId));
    const [current] = await tx.select({ role: userTenantMemberships.role, active: userTenantMemberships.active })
      .from(userTenantMemberships).where(target).for('update');
    if (!current) throw failure('Pessoa não encontrada na equipe.', 404, 'TEAM_MEMBER_NOT_FOUND');
    const before = { role: current.role as ClinicRole, active: current.active };
    const after = { role: role ?? before.role, active: active ?? before.active };
    if (after.role === before.role && after.active === before.active) return;
    // Sem equipe no plano só é possível desativar: mudar papel e reativar ficam bloqueados.
    if (!planAllowsMembers && (after.role !== before.role || (after.active && !before.active))) {
      throw failure('Este recurso não está incluído no plano da clínica.', 403, 'SAAS_CAPABILITY_REQUIRED');
    }
    if (before.role === 'admin' && before.active && (after.role !== 'admin' || !after.active)) {
      const [other] = await tx.select({ userId: userTenantMemberships.userId }).from(userTenantMemberships)
        .where(and(eq(userTenantMemberships.tenantId, actor.tenantId), ne(userTenantMemberships.userId, userId), eq(userTenantMemberships.role, 'admin'), eq(userTenantMemberships.active, true)))
        .limit(1);
      if (!other) throw failure('A clínica precisa de pelo menos um administrador ativo.', 409, 'TEAM_LAST_ADMIN');
    }
    await tx.update(userTenantMemberships).set(after).where(target);
    // Perder o acesso, ou qualquer permissão, encerra as sessões abertas.
    if (!after.active || permissionsFor(before.role).some((permission) => !roleAllows(after.role, permission))) {
      await tx.delete(authSessions).where(eq(authSessions.userId, userId));
    }
    // Quem deixa de administrar não pode voltar (ou pôr alguém) por um convite cujo link guardou.
    if (after.role !== 'admin' || !after.active) {
      const invitations = await tx.select({ id: clinicInvitations.id }).from(clinicInvitations)
        .where(and(eq(clinicInvitations.tenantId, actor.tenantId), eq(clinicInvitations.invitedByUserId, userId), pending));
      for (const invitation of invitations) await revoke(tx, actor, invitation.id, 'inviter_lost_access');
    }
    await recordClinicAudit(tx, { tenantId: actor.tenantId, actorUserId: actor.userId, action: 'team.member.update', targetType: 'member', targetId: userId, detail: { before, after } });
  });

  const [member] = await getDatabase().select(memberColumns).from(userTenantMemberships)
    .innerJoin(authUsers, eq(authUsers.id, userTenantMemberships.userId))
    .where(and(eq(userTenantMemberships.tenantId, actor.tenantId), eq(userTenantMemberships.userId, userId)));
  return (await describeMembers(actor, [member!]))[0]!;
}

/**
 * Remove o vínculo de quem nunca confirmou o e-mail e não tem histórico na clínica. A conta continua existindo.
 * Quem age é um administrador ativo e nunca é o alvo, então a clínica não fica sem administrador.
 */
export async function removeMember(actor: ClinicSession, userId: string) {
  if (userId === actor.userId) throw failure('Você não pode remover o próprio acesso.', 409, 'TEAM_SELF_REMOVAL');
  await getDatabase().transaction(async (tx) => {
    await lockTeamAsAdmin(tx, actor);
    const target = and(eq(userTenantMemberships.tenantId, actor.tenantId), eq(userTenantMemberships.userId, userId));
    // A trava do vínculo faz uma escolha simultânea desta pessoa para atender terminar antes da conferência.
    const [current] = await tx.select({ role: userTenantMemberships.role }).from(userTenantMemberships).where(target).for('update');
    if (!current) throw failure('Pessoa não encontrada na equipe.', 404, 'TEAM_MEMBER_NOT_FOUND');
    const [user] = await tx.select({ emailVerified: authUsers.emailVerified }).from(authUsers).where(eq(authUsers.id, userId)).for('update');
    if (user!.emailVerified) throw failure('Esta pessoa já confirmou o e-mail. Desative o acesso em vez de remover.', 409, 'TEAM_MEMBER_EMAIL_CONFIRMED');
    if ((await membersWithHistory(tx, actor.tenantId, [userId])).has(userId)) {
      throw failure('Esta pessoa tem histórico na clínica. Desative o acesso em vez de remover.', 409, 'TEAM_MEMBER_HAS_HISTORY');
    }
    await tx.delete(userTenantMemberships).where(target);
    await tx.delete(authSessions).where(eq(authSessions.userId, userId));
    await recordClinicAudit(tx, { tenantId: actor.tenantId, actorUserId: actor.userId, action: 'team.member.remove', targetType: 'member', targetId: userId, detail: { role: current.role } });
  });
  return { removed: true };
}

/** Convite utilizável pelo token: pendente, na validade, de clínica ativa e de quem ainda administra. */
async function usableInvitation(executor: Pick<Database, 'select'>, token: string, lock = false) {
  if (!TOKEN.test(token)) throw invalidInvitation();
  const hash = hashToken(token);
  const query = executor.select().from(clinicInvitations)
    .where(and(or(eq(clinicInvitations.emailTokenHash, hash), eq(clinicInvitations.linkTokenHash, hash)), pending, gt(clinicInvitations.expiresAt, new Date())));
  const [row] = await (lock ? query.for('update') : query);
  if (!row) throw invalidInvitation();
  const [clinic] = await executor.select({ name: tenants.name, active: tenants.active, logoObjectKey: tenants.logoObjectKey }).from(tenants).where(eq(tenants.id, row.tenantId));
  if (!clinic?.active || !(await isActiveAdmin(executor, row.tenantId, row.invitedByUserId))) throw invalidInvitation();
  // Só o token que foi por e-mail prova a posse do endereço.
  return { row, clinicName: clinic.name, logoObjectKey: clinic.logoObjectKey, provesEmail: row.emailTokenHash === hash };
}

async function accountByEmail(executor: Pick<Database, 'select'>, email: string) {
  const [user] = await executor.select({ id: authUsers.id, emailVerified: authUsers.emailVerified }).from(authUsers)
    .where(sql`lower(${authUsers.email}) = ${email}`);
  return user;
}

/** A clínica de um convite ainda válido, para o que a página pública mostra dela. */
export async function invitationClinicId(token: string) {
  return (await usableInvitation(getDatabase(), token)).row.tenantId;
}

export async function readInvitation(token: string) {
  const db = getDatabase();
  const { row, clinicName, logoObjectKey } = await usableInvitation(db, token);
  const email = invitationEmail(row);
  return {
    clinicName, logoUrl: logoUrl(logoObjectKey, `/public/invitations/${token}/logo`), email, role: row.role as ClinicRole, expiresAt: row.expiresAt,
    accountExists: !!(await accountByEmail(db, email)),
    // Sem equipe no plano o aceite é recusado: a página avisa antes de pedir nome e senha.
    teamAvailable: await hasEntitlement(row.tenantId, 'team.members'),
  };
}

/** Pede ao Better Auth a confirmação normal de e-mail; `false` quando ela não saiu (o login permite pedir outra). */
async function requestEmailConfirmation(request: Request, email: string) {
  const headers = new Headers({ 'content-type': 'application/json' });
  const forwarded = request.headers.get('x-forwarded-for');
  if (forwarded) headers.set('x-forwarded-for', forwarded);
  try {
    const response = await authHandler(new Request(new URL('/api/auth/send-verification-email', process.env.BETTER_AUTH_URL ?? 'http://localhost:3000'), {
      method: 'POST', headers, body: JSON.stringify({ email, callbackURL: '/login?verified=1' }),
    }));
    return response.ok;
  } catch (error) {
    logger.error('email.invitation.confirmation_failed', { errorName: error instanceof Error ? error.name : 'UnknownError' });
    return false;
  }
}

export async function acceptInvitation(request: Request, token: string, body: unknown) {
  const db = getDatabase();
  const found = await usableInvitation(db, token);
  const email = invitationEmail(found.row);
  const tenantId = found.row.tenantId;

  // Conta existente precisa estar logada com o mesmo e-mail; sem conta, a pessoa define nome e senha.
  const existing = await accountByEmail(db, email);
  let account: { name: string; passwordHash: string } | null = null;
  if (existing) {
    const session = await getAuth().api.getSession({ headers: request.headers, query: { disableCookieCache: true } });
    if (!session) throw loginRequired();
    if (session.user.id !== existing.id) throw failure('Este convite é de outro e-mail. Saia e entre com o e-mail convidado.', 403, 'INVITATION_EMAIL_MISMATCH');
  } else {
    const input = (body ?? {}) as { name?: unknown; password?: unknown };
    const name = typeof input.name === 'string' ? input.name.trim() : '';
    if (name.length < 2 || name.length > 200) throw failure('Informe o seu nome.', 400, 'INVITATION_ACCOUNT_INVALID');
    if (typeof input.password !== 'string' || input.password.length < 8 || input.password.length > 128) throw failure('A senha deve ter entre 8 e 128 caracteres.', 400, 'INVITATION_ACCOUNT_INVALID');
    account = { name, passwordHash: await hashClinicPassword(input.password) };
  }
  // Sem o recurso no plano, ninguém novo entra na equipe.
  await requireEntitlement(tenantId, 'team.members');

  const accepted = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`clinic-invitation-email:${hashToken(email)}`}, 0))`);
    await lockTeam(tx, tenantId);
    // Relido sob trava: uso único, mesmo com dois aceites ao mesmo tempo.
    const { row, provesEmail } = await usableInvitation(tx, token, true);
    let user = await accountByEmail(tx, email);
    if (account) {
      if (user) throw loginRequired();
      user = { id: randomUUID(), emailVerified: provesEmail };
      await tx.insert(authUsers).values({ id: user.id, name: account.name, email, emailVerified: provesEmail, initialPasswordChoice: 'accepted' });
      await tx.insert(authAccounts).values({ id: randomUUID(), accountId: user.id, providerId: 'credential', userId: user.id, password: account.passwordHash });
    } else if (!user || user.id !== existing!.id) throw invalidInvitation();
    // A mesma trava do onboarding: a conta não ganha uma clínica enquanto aceita o convite de outra.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`clinic-onboarding:${user.id}`}, 0))`);
    const memberships = await tx.select({ tenantId: userTenantMemberships.tenantId }).from(userTenantMemberships).where(eq(userTenantMemberships.userId, user.id));
    if (memberships.some((membership) => membership.tenantId === tenantId)) throw alreadyMember();
    if (memberships.length) throw failure('Esta conta já está vinculada a outra clínica. Use um e-mail diferente para entrar nesta equipe.', 409, 'INVITATION_ACCOUNT_HAS_CLINIC');
    if (provesEmail && !user.emailVerified) await tx.update(authUsers).set({ emailVerified: true, updatedAt: new Date() }).where(eq(authUsers.id, user.id));
    await tx.insert(userTenantMemberships).values({ userId: user.id, tenantId, role: row.role });
    const now = new Date();
    await tx.update(clinicInvitations).set({ acceptedAt: now, acceptedByUserId: user.id, updatedAt: now }).where(eq(clinicInvitations.id, row.id));
    await recordClinicAudit(tx, { tenantId, actorUserId: user.id, action: 'team.invitation.accept', targetType: 'invitation', targetId: row.id, detail: { role: row.role, via: provesEmail ? 'email' : 'link' } });
    return { role: row.role as ClinicRole, emailVerified: provesEmail || user.emailVerified };
  });

  return {
    accepted: true, email, role: accepted.role,
    emailConfirmationRequired: !accepted.emailVerified,
    verificationEmailSent: accepted.emailVerified ? false : await requestEmailConfirmation(request, email),
  };
}
