import { describe } from 'bun:test';
import { and, eq, inArray } from 'drizzle-orm';
import { applicationProducts, attendanceApplications, authAccounts, authSessions, authUsers, clinicalNotes, clinicAuditLog, clinicEntitlements, clinicExpenses, clinicInvitations, clinicMessageTemplates, clinicPixSettings, clinicSitePhotos, clinicWhatsapp, whatsappDeliveries, clinicSites, clinicSiteServices, clinicSiteSlugs, clinicSubscriptions, crmOpportunities, documentCleanupJobs, crmOpportunityEvents, followupInstallments, getDatabase, patientAttachments, patientProblems, professionalCommissions, professionals, publicConsents, quotes, recoveryActions, scheduleBlocks, tenants, userTenantMemberships } from '@clinicare/db';
import { hashClinicPassword, provisionClinic } from './admin-commands';

type AppLike = { request(path: string, init?: RequestInit): Response | Promise<Response> };

export function assertSafeIntegrationDatabase() {
  const rawUrl = process.env.DATABASE_URL;
  if (!rawUrl) throw new Error('DATABASE_URL is required for PostgreSQL integration tests.');
  const url = new URL(rawUrl);
  if (!['localhost', '127.0.0.1', '::1', 'postgres'].includes(url.hostname)) {
    throw new Error('Integration tests require a local PostgreSQL DATABASE_URL (localhost, 127.0.0.1, ::1, or postgres).');
  }
}

export const integration = process.env.DATABASE_URL ? (() => {
  assertSafeIntegrationDatabase();
  return describe;
})() : describe.skip;

const integrationCookies = new Map<string, string>();

export type IntegrationClinic = {
  tenantId: string;
  email: string;
  headers(extra?: Record<string, string>): Record<string, string>;
};

export function integrationHeaders(tenantId: string, extra: Record<string, string> = {}) {
  const cookie = integrationCookies.get(tenantId);
  if (!cookie) throw new Error(`No integration session registered for tenant ${tenantId}.`);
  return { 'content-type': 'application/json', 'x-tenant-id': tenantId, cookie, ...extra };
}

export async function provisionIntegrationClinic(api: { request: (...args: any[]) => any }, label: string, requestedTenantId?: string): Promise<IntegrationClinic> {
  const suffix = crypto.randomUUID();
  const email = `integration-${label}-${suffix}@example.test`;
  const provisioned = await provisionClinic({
    tenantId: requestedTenantId ?? crypto.randomUUID(),
    clinicName: `Integration ${label} ${suffix}`,
    administratorName: 'Integration Administrator',
    email,
    password: 'integration-password-123',
  });
  await confirmIntegrationUser(email);
  const response = await api.request('/api/auth/sign-in/email', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': `192.0.2.${Math.floor(Math.random() * 254) + 1}` },
    body: JSON.stringify({ email, password: 'integration-password-123' }),
  });
  if (!response.ok) throw new Error(`Integration authentication failed with status ${response.status}.`);
  const setCookie = response.headers.get('set-cookie');
  const cookie = setCookie?.split(';', 1)[0];
  if (!cookie) throw new Error('Integration authentication did not return a session cookie.');
  integrationCookies.set(provisioned.tenant.id, cookie);
  return {
    tenantId: provisioned.tenant.id,
    email,
    headers: (extra = {}) => ({ 'content-type': 'application/json', cookie, ...extra }),
  };
}

export async function confirmIntegrationUser(email: string) {
  // Existing clinic integration fixtures model an administrator who already completed confirmation.
  await getDatabase().update(authUsers).set({ emailVerified: true }).where(eq(authUsers.email, email));
}

/** Pessoa da equipe já confirmada, com sessão aberta, sem passar pelo convite. */
export async function addIntegrationMember(api: AppLike, tenantId: string, role: 'admin' | 'professional' | 'reception', name = `Integration ${role}`) {
  const id = crypto.randomUUID(), email = `integration-${role}-${id}@example.test`, password = 'integration-password-123';
  const database = getDatabase();
  await database.insert(authUsers).values({ id, name, email, emailVerified: true, initialPasswordChoice: 'accepted' });
  await database.insert(authAccounts).values({ id: crypto.randomUUID(), accountId: id, providerId: 'credential', userId: id, password: await hashClinicPassword(password) });
  await database.insert(userTenantMemberships).values({ userId: id, tenantId, role });
  const response = await api.request('/api/auth/sign-in/email', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': `192.0.2.${Math.floor(Math.random() * 254) + 1}` },
    body: JSON.stringify({ email, password }),
  });
  const cookie = response.headers.get('set-cookie')?.split(';', 1)[0];
  if (!response.ok || !cookie) throw new Error(`Integration member authentication failed with status ${response.status}.`);
  return { userId: id, email, headers: { 'content-type': 'application/json', cookie } };
}

export async function grantIntegrationPlan(tenantId: string, planId: 'standard' | 'pro') {
  await getDatabase().insert(clinicSubscriptions).values({ tenantId, planId, status: 'active', startedAt: new Date() });
}

export async function cleanupIntegrationClinics(tenantIds: string[]) {
  if (!tenantIds.length) return;
  const database = getDatabase();
  await database.delete(clinicEntitlements).where(inArray(clinicEntitlements.tenantId, tenantIds));
  await database.delete(clinicSubscriptions).where(inArray(clinicSubscriptions.tenantId, tenantIds));
  await database.delete(professionals).where(inArray(professionals.tenantId, tenantIds));
  // Convites e auditoria apontam para vínculos.
  await database.delete(clinicInvitations).where(inArray(clinicInvitations.tenantId, tenantIds));
  await database.delete(clinicAuditLog).where(inArray(clinicAuditLog.tenantId, tenantIds));
  // Quem apaga agendamentos antes daqui precisa apagar os envios primeiro.
  await database.delete(whatsappDeliveries).where(inArray(whatsappDeliveries.tenantId, tenantIds));
  await database.delete(clinicWhatsapp).where(inArray(clinicWhatsapp.tenantId, tenantIds));
  await database.delete(clinicPixSettings).where(inArray(clinicPixSettings.tenantId, tenantIds));
  await database.delete(clinicMessageTemplates).where(inArray(clinicMessageTemplates.tenantId, tenantIds));
  await database.delete(clinicExpenses).where(inArray(clinicExpenses.tenantId, tenantIds));
  await database.delete(scheduleBlocks).where(inArray(scheduleBlocks.tenantId, tenantIds));
  // Quem apaga oportunidades ou acompanhamentos antes daqui precisa apagar os orçamentos primeiro.
  await database.delete(quotes).where(inArray(quotes.tenantId, tenantIds));
  // Quem apaga acompanhamentos antes daqui precisa apagar as parcelas primeiro.
  await database.delete(followupInstallments).where(inArray(followupInstallments.tenantId, tenantIds));
  // Quem apaga atendimentos ou pacientes antes daqui precisa apagar as evoluções e os problemas primeiro.
  await database.delete(clinicalNotes).where(inArray(clinicalNotes.tenantId, tenantIds));
  await database.delete(patientProblems).where(inArray(patientProblems.tenantId, tenantIds));
  await database.delete(patientAttachments).where(inArray(patientAttachments.tenantId, tenantIds));
  await database.delete(documentCleanupJobs).where(inArray(documentCleanupJobs.tenantId, tenantIds));
  // Quem apaga atendimentos antes daqui precisa apagar os pontos do mapa primeiro.
  await database.delete(attendanceApplications).where(inArray(attendanceApplications.tenantId, tenantIds));
  await database.delete(applicationProducts).where(inArray(applicationProducts.tenantId, tenantIds));
  // Quem apaga procedimentos antes daqui precisa apagar os do site primeiro.
  await database.delete(clinicSiteServices).where(inArray(clinicSiteServices.tenantId, tenantIds));
  await database.delete(clinicSitePhotos).where(inArray(clinicSitePhotos.tenantId, tenantIds));
  await database.delete(clinicSites).where(inArray(clinicSites.tenantId, tenantIds));
  await database.delete(clinicSiteSlugs).where(inArray(clinicSiteSlugs.tenantId, tenantIds));
  // Quem apaga agendamentos, anamneses aplicadas ou oportunidades antes daqui precisa apagar os consentimentos primeiro.
  await database.delete(publicConsents).where(inArray(publicConsents.tenantId, tenantIds));
  // Quem apaga pacientes ou procedimentos antes daqui precisa apagar as ações do radar e as oportunidades primeiro.
  await database.delete(recoveryActions).where(inArray(recoveryActions.tenantId, tenantIds));
  await database.delete(crmOpportunityEvents).where(inArray(crmOpportunityEvents.tenantId, tenantIds));
  await database.delete(crmOpportunities).where(inArray(crmOpportunities.tenantId, tenantIds));
  await database.delete(professionalCommissions).where(inArray(professionalCommissions.tenantId, tenantIds));
  const users = await database.select({ id: userTenantMemberships.userId })
    .from(userTenantMemberships)
    .where(inArray(userTenantMemberships.tenantId, tenantIds));
  const userIds = [...new Set(users.map(({ id }) => id))];
  if (userIds.length) {
    await database.delete(userTenantMemberships).where(inArray(userTenantMemberships.userId, userIds));
    await database.delete(authSessions).where(inArray(authSessions.userId, userIds));
    await database.delete(authAccounts).where(inArray(authAccounts.userId, userIds));
    await database.delete(authUsers).where(inArray(authUsers.id, userIds));
  }
  await database.delete(tenants).where(inArray(tenants.id, tenantIds));
  for (const tenantId of tenantIds) integrationCookies.delete(tenantId);
}
