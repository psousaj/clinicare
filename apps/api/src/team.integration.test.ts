import { afterAll, beforeAll, expect, it } from 'bun:test';
import { createHash } from 'node:crypto';
import { and, eq, inArray, sql } from 'drizzle-orm';
import PizZip from 'pizzip';
import {
  anamneses, anamnesisProcedures, anamnesisVersions, appliedAnamneses, appliedDocuments, appointmentItems, appointments, attendances,
  authAccounts, authSessions, authUsers, clinicAuditLog, clinicEntitlements, clinicInvitations, clinicSubscriptions, closeDatabase,
  comboItems, combos, contracts, contractVersions, documentCleanupJobs, eventContracts, eventItems, events, followupContracts, followupItems, followups,
  followupSnapshots, getDatabase, migrateDatabase, patients, payments, platformAdmins, procedures, professionals, signatureEvents, signatureParticipants,
  signatureProcesses, signatureTokens, tenants, userTenantMemberships,
} from '@clinicare/db';
import { app } from './app';
import { listAdministrators } from './admin-commands';
import { deleteAppliedDocument } from './clinical';
import {
  assertSafeIntegrationDatabase, cleanupIntegrationClinics, confirmIntegrationUser, grantIntegrationPlan, integration,
  provisionIntegrationClinic, type IntegrationClinic,
} from './integration-support';
import { permissionsFor, ROUTE_PERMISSIONS, roleAllows, type ClinicRole } from './permissions';
import { principalAdminUserId } from './team-access';
import { uploadObjectBytes } from './storage';

type Headers_ = Record<string, string>;
type Member = { userId: string; email: string; role: ClinicRole; headers: Headers_ };
type SentEmail = { to: string; subject: string; text: string };

const PASSWORD = 'team-password-123';
const tenantIds: string[] = [];
const looseEmails: string[] = [];
const sent: SentEmail[] = [];
let failInvitationEmail = false;

const originalFetch = globalThis.fetch;
const originalResend = { key: process.env.RESEND_API_KEY, from: process.env.EMAIL_FROM };

const randomIp = () => `198.51.100.${Math.floor(Math.random() * 254) + 1}`;
const newEmail = (label: string) => `team-${label}-${crypto.randomUUID()}@example.test`;
const tokenFrom = (value: string) => value.match(/\/convite\/([A-Za-z0-9_-]{43})/)![1]!;
const emailTokenFor = (email: string) => tokenFrom(sent.filter((message) => message.to === email && message.text.includes('/convite/')).at(-1)!.text);

async function call(headers: Headers_ | null, method: string, path: string, body?: unknown) {
  const response = await app.request(path, {
    method,
    headers: { 'content-type': 'application/json', 'x-forwarded-for': randomIp(), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { /* resposta sem JSON */ }
  return { status: response.status, body: json };
}

async function signIn(email: string, password = PASSWORD) {
  const response = await app.request('/api/auth/sign-in/email', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': randomIp() },
    body: JSON.stringify({ email, password }),
  });
  return { status: response.status, headers: { cookie: response.headers.get('set-cookie')?.split(';', 1)[0] ?? '' } };
}

async function clinic(label: string, plan: 'standard' | 'pro' | null = 'pro') {
  const created = await provisionIntegrationClinic(app, `team-${label}`);
  tenantIds.push(created.tenantId);
  if (plan) await grantIntegrationPlan(created.tenantId, plan);
  return created;
}

const invite = (admin: IntegrationClinic, email: string, role: ClinicRole) => call(admin.headers(), 'POST', '/api/team/invitations', { email, role });

/** Caminho completo: convite, aceite pelo link do e-mail e login. */
async function addMember(admin: IntegrationClinic, role: ClinicRole, label: string = role): Promise<Member> {
  const email = newEmail(label);
  expect((await invite(admin, email, role)).status).toBe(201);
  const accepted = await call(null, 'POST', `/public/invitations/${emailTokenFor(email)}/accept`, { name: `Pessoa ${label}`, password: PASSWORD });
  expect(accepted.status).toBe(201);
  const session = await signIn(email);
  expect(session.status).toBe(200);
  const [user] = await getDatabase().select({ id: authUsers.id }).from(authUsers).where(eq(authUsers.email, email));
  return { userId: user!.id, email, role, headers: session.headers };
}

/** Acompanhamento de um combo com uma sessão do procedimento. */
async function followupFor(admin: IntegrationClinic, patientId: string, procedureId: string) {
  const comboId = crypto.randomUUID();
  await getDatabase().insert(combos).values({ id: comboId, tenantId: admin.tenantId, name: `Combo ${comboId}`, priceCents: 1000 });
  await getDatabase().insert(comboItems).values({ tenantId: admin.tenantId, comboId, procedureId, sessions: 1 });
  const followup = await call(admin.headers(), 'POST', '/api/followups', { patientId, offerType: 'combo', offerId: comboId });
  expect(followup.status).toBe(201);
  return followup.body;
}

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const NS = 'http://schemas.openxmlformats.org';
const MONEY = ['contractedCents', 'paidCents', 'pendingCents', 'dueForPerformedCents'];
const profile = { registrationType: 'CRM', registrationNumber: '123456', registrationState: 'SP' };

function docxBytes() {
  const zip = new PizZip();
  zip.file('[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="${NS}/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="${DOCX}.main+xml"/></Types>`);
  zip.file('_rels/.rels', `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="${NS}/package/2006/relationships"><Relationship Id="rId1" Type="${NS}/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`);
  zip.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="${NS}/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Paciente: {patient.name}</w:t></w:r></w:p></w:body></w:document>`);
  return zip.generate({ type: 'uint8array' });
}

async function newProcedure(tenantId: string) {
  const id = crypto.randomUUID();
  await getDatabase().insert(procedures).values({ id, tenantId, name: `Procedimento ${id}`, durationMinutes: 30, priceCents: 1000, sessionSchema: { type: 'object', properties: {} } });
  return id;
}

const newPatient = async (admin: IntegrationClinic) => (await call(admin.headers(), 'POST', '/api/patients', { fullName: `Paciente ${crypto.randomUUID()}`, phone: `119${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}` })).body;

/** Contrato publicado: PDF pronto (vai direto para assinatura) ou fonte DOCX (precisa ser gerado). */
async function publishedContract(tenantId: string, source: 'pdf' | { key: string; hash: string; size: number }) {
  const id = crypto.randomUUID();
  await getDatabase().insert(contracts).values({ id, tenantId, title: `Contrato ${id}`, kind: 'standard', currentVersion: 1 });
  await getDatabase().insert(contractVersions).values({
    tenantId, contractId: id, version: 1,
    ...(source === 'pdf'
      ? { content: 'termos', renderedPdfObjectKey: crypto.randomUUID(), renderedPdfHash: 'a'.repeat(64), renderedPdfSize: 123, renderedPdfContentType: 'application/pdf' }
      : {
          content: null, sourceDocxObjectKey: source.key, sourceDocxHash: source.hash, sourceDocxSize: source.size, sourceDocxContentType: DOCX, origin: 'created' as const,
          contextConfiguration: Object.fromEntries(['patient', 'professional', 'clinic', 'application', 'plan'].map((key) => [key, { enabled: key === 'patient', required: key === 'patient' }])), allowedPlaceholders: ['patient.name'], requiredPlaceholders: ['patient.name'],
        }),
  });
  return id;
}

/** Evento de hoje com dois procedimentos e o contrato informado. */
async function eventWith(admin: IntegrationClinic, contractId: string) {
  const items = [await newProcedure(admin.tenantId), await newProcedure(admin.tenantId)].map((procedureId) => ({ kind: 'procedure', procedureId, sessions: 1 }));
  const eventDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
  const created = await call(admin.headers(), 'POST', '/api/events', { name: 'Evento da equipe', eventDate, items, contractIds: [contractId] });
  expect(created.status).toBe(201);
  return created.body.id as string;
}

const membership = async (tenantId: string, userId: string) => (await getDatabase().select().from(userTenantMemberships)
  .where(and(eq(userTenantMemberships.tenantId, tenantId), eq(userTenantMemberships.userId, userId))))[0];
const adminUserId = async (email: string) => (await getDatabase().select({ id: authUsers.id }).from(authUsers).where(eq(authUsers.email, email)))[0]!.id;
const sessionCount = async (userId: string) => (await getDatabase().select({ id: authSessions.id }).from(authSessions).where(eq(authSessions.userId, userId))).length;

integration('equipe e acessos com PostgreSQL', () => {
  let main: IntegrationClinic;
  let other: IntegrationClinic;
  let professional: Member;
  let reception: Member;

  beforeAll(async () => {
    assertSafeIntegrationDatabase();
    process.env.RESEND_API_KEY = 're_test_only';
    process.env.EMAIL_FROM = 'Clínicare <nao-responda@example.test>';
    // Duplo de teste do Resend: nada sai para a rede.
    globalThis.fetch = (async (input: any, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!url.startsWith('https://api.resend.com/')) return originalFetch(input, init);
      const body = JSON.parse(String(init?.body)) as SentEmail;
      if (failInvitationEmail && body.text.includes('/convite/')) return new Response('{}', { status: 500 });
      sent.push(body);
      return Response.json({ id: crypto.randomUUID() });
    }) as typeof fetch;
    await migrateDatabase();
    main = await clinic('main');
    other = await clinic('other');
    professional = await addMember(main, 'professional');
    reception = await addMember(main, 'reception');
  });

  afterAll(async () => {
    globalThis.fetch = originalFetch;
    for (const [name, value] of [['RESEND_API_KEY', originalResend.key], ['EMAIL_FROM', originalResend.from]] as const) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
    const db = getDatabase();
    if (tenantIds.length) {
      for (const document of await db.select().from(appliedDocuments).where(inArray(appliedDocuments.tenantId, tenantIds))) {
        await deleteAppliedDocument(document.tenantId, document.id).catch(() => null);
      }
      for (const table of [documentCleanupJobs, signatureEvents, signatureTokens, signatureParticipants, signatureProcesses, payments, attendances, appointmentItems, appointments,
        appliedAnamneses, followupContracts, followupSnapshots, followupItems, followups, eventContracts, eventItems, events, professionals,
        contractVersions, contracts, anamnesisProcedures, anamnesisVersions, anamneses, comboItems, combos, procedures, patients]) {
        await db.delete(table).where(inArray(table.tenantId, tenantIds));
      }
      await cleanupIntegrationClinics(tenantIds);
    }
    if (looseEmails.length) {
      const users = await db.select({ id: authUsers.id }).from(authUsers).where(inArray(authUsers.email, looseEmails));
      const ids = users.map((user) => user.id);
      if (ids.length) {
        await db.delete(authSessions).where(inArray(authSessions.userId, ids));
        await db.delete(authAccounts).where(inArray(authAccounts.userId, ids));
        await db.delete(authUsers).where(inArray(authUsers.id, ids));
      }
    }
    await closeDatabase();
  });

  it('aplica a matriz a todas as rotas mapeadas, para os três papéis', async () => {
    const actors: Array<[ClinicRole, Headers_]> = [['admin', main.headers()], ['professional', professional.headers], ['reception', reception.headers]];
    const wrong: string[] = [];
    for (const [key, requirement] of Object.entries(ROUTE_PERMISSIONS)) {
      const [method, pattern] = key.split(' ') as [string, string];
      const path = pattern.replace(':userId', 'ninguem').replace(/:[A-Za-z]+/g, () => crypto.randomUUID());
      for (const [role, headers] of actors) {
        // Corpo vazio: quem pode passar pela guarda para na validação, sem efeito colateral.
        const response = await call(headers, method, path, method === 'GET' ? undefined : {});
        const denied = response.status === 403 && response.body?.code === 'CLINIC_PERMISSION_REQUIRED';
        const expected = !roleAllows(role, requirement);
        if (denied !== expected || response.status === 401) wrong.push(`${role} ${key} -> ${response.status}`);
      }
    }
    expect(wrong).toEqual([]);
  }, 30_000); // Centenas de requisições: passa dos 5 s padrão na suíte completa.

  it('nega rota autenticada sem mapeamento e informa papel e permissões em /api/auth/me', async () => {
    const unknown = await call(main.headers(), 'GET', '/api/nao-mapeada');
    expect(unknown).toMatchObject({ status: 403, body: { code: 'CLINIC_PERMISSION_REQUIRED' } });
    expect((await call(null, 'GET', '/api/nao-mapeada')).status).toBe(401);
    for (const [role, headers] of [['admin', main.headers()], ['professional', professional.headers], ['reception', reception.headers]] as const) {
      expect(await call(headers, 'GET', '/api/auth/me')).toMatchObject({ status: 200, body: { role, permissions: permissionsFor(role) } });
    }
  });

  it('deixa cada pessoa mudar o próprio nome, mas o da clínica só a gestão', async () => {
    expect((await call(reception.headers, 'PATCH', '/api/auth/me', { name: 'Recepção Renomeada' })).status).toBe(200);
    const [before] = await getDatabase().select({ name: tenants.name }).from(tenants).where(eq(tenants.id, main.tenantId));
    const refused = await call(professional.headers, 'PATCH', '/api/auth/me', { name: 'Não gravar', clinicName: 'Outra' });
    expect(refused).toMatchObject({ status: 403, body: { code: 'CLINIC_PERMISSION_REQUIRED' } });
    const [after] = await getDatabase().select({ name: tenants.name }).from(tenants).where(eq(tenants.id, main.tenantId));
    expect(after!.name).toBe(before!.name);
    expect((await getDatabase().select({ name: authUsers.name }).from(authUsers).where(eq(authUsers.id, professional.userId)))[0]!.name).not.toBe('Não gravar');
  });

  it('não entrega nem deixa a recepção gravar dado clínico', async () => {
    const db = getDatabase();
    const admin = main.headers();
    const patient = (await call(admin, 'POST', '/api/patients', { fullName: 'Paciente Clínico', notes: 'alergia grave' })).body;

    for (const path of ['/api/patients', `/api/patients/${patient.id}`]) {
      const seen = await call(reception.headers, 'GET', path);
      expect(seen.status).toBe(200);
      expect(JSON.stringify(seen.body)).not.toContain('alergia grave');
      for (const item of [seen.body].flat()) expect(item).not.toHaveProperty('notes');
    }
    expect((await call(professional.headers, 'GET', `/api/patients/${patient.id}`)).body.notes).toBe('alergia grave');

    // PUT de quem não vê as notas não as apaga nem sobrescreve.
    for (const notes of ['', null, 'sobrescrita']) {
      const updated = await call(reception.headers, 'PUT', `/api/patients/${patient.id}`, { fullName: 'Paciente Atualizado', notes });
      expect(updated.status).toBe(200);
      expect(updated.body).not.toHaveProperty('notes');
    }
    expect((await call(admin, 'GET', `/api/patients/${patient.id}`)).body).toMatchObject({ fullName: 'Paciente Atualizado', notes: 'alergia grave' });

    const byReception = (await call(reception.headers, 'POST', '/api/patients', { fullName: 'Cadastro da recepção', notes: 'não grava' })).body;
    expect(byReception).not.toHaveProperty('notes');
    expect((await call(admin, 'GET', `/api/patients/${byReception.id}`)).body.notes).toBeNull();

    const procedureId = crypto.randomUUID(), anamnesisId = crypto.randomUUID(), contractId = crypto.randomUUID();
    await db.insert(procedures).values({ id: procedureId, tenantId: main.tenantId, name: 'Procedimento da agenda', durationMinutes: 30, priceCents: 1000, sessionSchema: { type: 'object', properties: {} } });
    const startsAt = new Date(Date.now() + 86400000);
    const appointment = { patientId: patient.id, startsAt: startsAt.toISOString(), endsAt: new Date(startsAt.getTime() + 1800000).toISOString(), items: [{ procedureId }] };
    const created = await call(admin, 'POST', '/api/appointments', { ...appointment, notes: 'queixa sigilosa' });
    expect(created.status).toBe(201);
    const listed = await call(reception.headers, 'GET', '/api/appointments');
    expect(listed.status).toBe(200);
    expect(JSON.stringify(listed.body)).not.toContain('queixa sigilosa');
    for (const row of listed.body) expect(row).not.toHaveProperty('notes');
    const rescheduled = await call(reception.headers, 'PATCH', `/api/appointments/${created.body.id}`, { startsAt: appointment.startsAt, endsAt: appointment.endsAt, status: 'rescheduled', notes: 'x' });
    expect(rescheduled.status).toBe(200);
    expect(rescheduled.body).not.toHaveProperty('notes');
    const mine = await call(admin, 'GET', '/api/appointments');
    expect(mine.body.find((row: any) => row.id === created.body.id).notes).toBe('queixa sigilosa');
    const later = { startsAt: new Date(startsAt.getTime() + 3_600_000).toISOString(), endsAt: new Date(startsAt.getTime() + 5_400_000).toISOString() };
    const fromReception = await call(reception.headers, 'POST', '/api/appointments', { ...appointment, ...later, notes: 'da recepção' });
    expect(fromReception.status).toBe(201);
    expect((await db.select().from(appointments).where(eq(appointments.id, fromReception.body.id)))[0]!.notesCiphertext).toBeNull();

    // Acompanhamento: a recepção vê o que serve à agenda e à cobrança, sem anamneses nem contratos.
    await db.insert(anamneses).values({ id: anamnesisId, tenantId: main.tenantId, title: 'Anamnese sigilosa' });
    await db.insert(anamnesisVersions).values({ tenantId: main.tenantId, anamnesisId, version: 1, schema: { type: 'object', properties: {} } });
    await db.insert(anamnesisProcedures).values({ tenantId: main.tenantId, anamnesisId, procedureId });
    const followup = { body: await followupFor(main, patient.id, procedureId) };
    await db.insert(contracts).values({ id: contractId, tenantId: main.tenantId, title: 'Contrato', kind: 'standard', currentVersion: 1 });
    await db.insert(contractVersions).values({ tenantId: main.tenantId, contractId, version: 1, content: 'texto' });
    await db.insert(followupContracts).values({ tenantId: main.tenantId, followupId: followup.body.id, contractId, contractVersion: 1, titleSnapshot: 'Contrato aplicado', status: 'pending' });
    const full = await call(professional.headers, 'GET', `/api/followups/${followup.body.id}`);
    expect(full.body.anamneses).toHaveLength(1);
    expect(full.body.contracts).toHaveLength(1);
    for (const path of [`/api/followups/${followup.body.id}`, '/api/followups']) {
      const seen = await call(reception.headers, 'GET', path);
      expect(seen.status).toBe(200);
      for (const row of [seen.body].flat()) {
        expect(row.anamneses).toEqual([]);
        expect(row.contracts).toEqual([]);
        expect(row).not.toHaveProperty('cancellationReason');
        expect(row.items.length).toBeGreaterThan(0);
      }
    }
  });

  it('registra quem atende: agendamento, atendimento e lista de profissionais', async () => {
    const db = getDatabase();
    const admin = main.headers();
    const adminId = await adminUserId(main.email);
    const patient = (await call(admin, 'POST', '/api/patients', { fullName: 'Paciente da agenda' })).body;
    const procedureId = crypto.randomUUID();
    await db.insert(procedures).values({ id: procedureId, tenantId: main.tenantId, name: 'Sessão avulsa', durationMinutes: 30, priceCents: 1000, sessionSchema: { type: 'object', properties: {} } });
    const body = (professionalUserId?: string) => {
      const startsAt = new Date(Date.now() + 2 * 86400000);
      return { patientId: patient.id, startsAt: startsAt.toISOString(), endsAt: new Date(startsAt.getTime() + 1800000).toISOString(), items: [{ procedureId }], ...(professionalUserId ? { professionalUserId } : {}) };
    };

    const listed = await call(reception.headers, 'GET', '/api/professionals');
    expect(listed.status).toBe(200);
    expect(listed.body.map((row: any) => row.id).sort()).toEqual([adminId, professional.userId].sort());
    expect(Object.keys(listed.body[0]).sort()).toEqual(['id', 'name', 'photoUrl']);

    const outsider = await adminUserId(other.email);
    for (const invalidId of [reception.userId, outsider, 'ninguem']) {
      expect(await call(admin, 'POST', '/api/appointments', body(invalidId))).toMatchObject({ status: 400, body: { code: 'PROFESSIONAL_UNAVAILABLE' } });
    }

    const assigned = await call(reception.headers, 'POST', '/api/appointments', body(professional.userId));
    expect(assigned).toMatchObject({ status: 201, body: { professionalUserId: professional.userId } });
    const confirmed = await call(admin, 'POST', `/api/appointments/${assigned.body.id}/confirm`, { professionalUserId: adminId });
    expect(confirmed.status).toBe(200);
    const performer = async (appointmentId: string) => (await db.select().from(attendances).where(eq(attendances.appointmentId, appointmentId)))[0]!.performedByUserId;
    // O profissional do agendamento prevalece sobre o informado.
    expect(await performer(assigned.body.id)).toBe(professional.userId);

    const informed = await call(admin, 'POST', '/api/appointments', body());
    expect(informed.body.professionalUserId).toBeNull();
    expect((await call(admin, 'POST', `/api/appointments/${informed.body.id}/confirm`, { professionalUserId: professional.userId })).status).toBe(200);
    expect(await performer(informed.body.id)).toBe(professional.userId);

    const fallback = await call(admin, 'POST', '/api/appointments', body());
    expect((await call(admin, 'POST', `/api/appointments/${fallback.body.id}/confirm`, {})).status).toBe(200);
    expect(await performer(fallback.body.id)).toBe(adminId);

    const patched = await call(admin, 'POST', '/api/appointments', body());
    expect(await call(admin, 'PATCH', `/api/appointments/${patched.body.id}`, { professionalUserId: professional.userId })).toMatchObject({ status: 200, body: { professionalUserId: professional.userId } });
    const followup = await followupFor(main, patient.id, procedureId);
    const attendance = await call(professional.headers, 'POST', '/api/attendances', { patientId: patient.id, followupItemId: followup.items[0].id });
    expect(attendance).toMatchObject({ status: 201, body: { performedByUserId: professional.userId } });
  });

  it('isola uma clínica da outra', async () => {
    const pendingEmail = newEmail('cross');
    const pendingInvite = await invite(main, pendingEmail, 'reception');
    expect(pendingInvite.status).toBe(201);
    const id = pendingInvite.body.invitation.id;
    const team = await call(other.headers(), 'GET', '/api/team');
    expect(team.body.members.map((member: any) => member.userId)).toEqual([await adminUserId(other.email)]);
    expect(team.body.invitations).toEqual([]);
    expect((await call(other.headers(), 'DELETE', `/api/team/invitations/${id}`)).status).toBe(404);
    expect((await call(other.headers(), 'POST', `/api/team/invitations/${id}/resend`, {})).status).toBe(404);
    expect((await call(other.headers(), 'PATCH', `/api/team/members/${professional.userId}`, { active: false })).status).toBe(404);
    expect((await membership(main.tenantId, professional.userId))!.active).toBe(true);
    expect((await call(main.headers(), 'DELETE', `/api/team/invitations/${id}`)).status).toBe(200);
  });

  it('cria conta verificada só com o link do e-mail, que vale uma única vez', async () => {
    const email = newEmail('via-email');
    const created = await invite(main, email, 'professional');
    expect(created).toMatchObject({ status: 201, body: { emailSent: true, invitation: { email, role: 'professional', emailSent: true } } });
    const emailToken = emailTokenFor(email);
    const linkToken = tokenFrom(created.body.link);
    expect(linkToken).not.toBe(emailToken);

    const [row] = await getDatabase().select().from(clinicInvitations).where(eq(clinicInvitations.id, created.body.invitation.id));
    for (const secret of [emailToken, linkToken, email]) expect(JSON.stringify(row)).not.toContain(secret);
    expect(row!.expiresAt.getTime() - row!.createdAt.getTime()).toBeGreaterThan(7 * 86400000 - 60000);
    expect(row!.expiresAt.getTime() - row!.createdAt.getTime()).toBeLessThan(7 * 86400000 + 60000);

    expect(await call(null, 'GET', `/public/invitations/${emailToken}`)).toMatchObject({ status: 200, body: { email, role: 'professional', accountExists: false } });
    expect((await call(null, 'POST', `/public/invitations/${emailToken}/accept`, { name: 'P', password: PASSWORD })).status).toBe(400);
    expect((await call(null, 'POST', `/public/invitations/${emailToken}/accept`, { name: 'Pessoa', password: 'curta' })).status).toBe(400);
    const accepted = await call(null, 'POST', `/public/invitations/${emailToken}/accept`, { name: 'Pessoa do e-mail', password: PASSWORD });
    expect(accepted).toMatchObject({ status: 201, body: { emailConfirmationRequired: false } });
    expect((await signIn(email)).status).toBe(200);

    const unknown = await call(null, 'GET', `/public/invitations/${'A'.repeat(43)}`);
    expect(unknown).toMatchObject({ status: 404, body: { code: 'INVITATION_INVALID' } });
    for (const token of [emailToken, linkToken, 'curto']) {
      expect(await call(null, 'GET', `/public/invitations/${token}`)).toEqual(unknown);
      expect(await call(null, 'POST', `/public/invitations/${token}/accept`, { name: 'Outra', password: PASSWORD })).toEqual(unknown);
    }
    expect(await call(main.headers(), 'POST', '/api/team/invitations', { email, role: 'reception' })).toMatchObject({ status: 409, body: { code: 'TEAM_ALREADY_MEMBER' } });
  });

  it('pelo link copiado cria a conta, mas exige a confirmação do e-mail', async () => {
    const email = newEmail('via-link');
    const created = await invite(main, email, 'reception');
    const before = sent.length;
    const accepted = await call(null, 'POST', `/public/invitations/${tokenFrom(created.body.link)}/accept`, { name: 'Pessoa do link', password: PASSWORD });
    expect(accepted).toMatchObject({ status: 201, body: { emailConfirmationRequired: true, verificationEmailSent: true } });
    expect(sent.slice(before).map((message) => message.to)).toEqual([email]);
    const [user] = await getDatabase().select().from(authUsers).where(eq(authUsers.email, email));
    expect(user!.emailVerified).toBe(false);
    expect((await signIn(email)).status).toBe(403);
  });

  it('avisa no convite quando a clínica está sem o recurso de equipe, antes do formulário', async () => {
    const admin = await clinic('invite-plan');
    const email = newEmail('plan');
    expect((await invite(admin, email, 'reception')).status).toBe(201);
    const path = `/public/invitations/${emailTokenFor(email)}`;
    expect(await call(null, 'GET', path)).toMatchObject({ status: 200, body: { teamAvailable: true } });
    await getDatabase().update(clinicSubscriptions).set({ status: 'paused' }).where(eq(clinicSubscriptions.tenantId, admin.tenantId));
    expect(await call(null, 'GET', path)).toMatchObject({ status: 200, body: { teamAvailable: false, email } });
    expect(await call(null, 'POST', `${path}/accept`, { name: 'Pessoa', password: PASSWORD })).toMatchObject({ status: 403, body: { code: 'SAAS_CAPABILITY_REQUIRED' } });
  });

  it('com conta existente exige o login do mesmo e-mail e recusa quem é de outra clínica', async () => {
    const email = newEmail('existing');
    looseEmails.push(email);
    expect((await call(null, 'POST', '/api/auth/sign-up/email', { name: 'Conta Existente', email, password: PASSWORD })).status).toBe(200);
    await confirmIntegrationUser(email);
    expect((await invite(main, email, 'professional')).status).toBe(201);
    const token = emailTokenFor(email);
    expect((await call(null, 'GET', `/public/invitations/${token}`)).body.accountExists).toBe(true);
    expect(await call(null, 'POST', `/public/invitations/${token}/accept`, { name: 'X', password: PASSWORD })).toMatchObject({ status: 401, body: { code: 'INVITATION_LOGIN_REQUIRED' } });
    expect(await call(reception.headers, 'POST', `/public/invitations/${token}/accept`, {})).toMatchObject({ status: 403, body: { code: 'INVITATION_EMAIL_MISMATCH' } });
    const session = await signIn(email);
    expect((await call(session.headers, 'POST', `/public/invitations/${token}/accept`, {})).status).toBe(201);
    expect((await call(session.headers, 'GET', '/api/auth/me')).body.role).toBe('professional');

    const second = await invite(main, other.email, 'reception');
    expect(second.status).toBe(201);
    const refused = await call(other.headers(), 'POST', `/public/invitations/${emailTokenFor(other.email)}/accept`, {});
    expect(refused).toMatchObject({ status: 409, body: { code: 'INVITATION_ACCOUNT_HAS_CLINIC' } });
    expect((await call(main.headers(), 'DELETE', `/api/team/invitations/${second.body.invitation.id}`)).status).toBe(200);
  });

  it('trata vencido, revogado, substituído e pendente duplicado', async () => {
    const email = newEmail('lifecycle');
    const first = await invite(main, email, 'reception');
    expect(await invite(main, email, 'reception')).toMatchObject({ status: 409, body: { code: 'INVITATION_PENDING' } });
    const unknown = await call(null, 'GET', `/public/invitations/${'B'.repeat(43)}`);

    const oldEmailToken = emailTokenFor(email);
    const resent = await call(main.headers(), 'POST', `/api/team/invitations/${first.body.invitation.id}/resend`, {});
    expect(resent).toMatchObject({ status: 200, body: { emailSent: true } });
    for (const token of [oldEmailToken, tokenFrom(first.body.link)]) expect(await call(null, 'GET', `/public/invitations/${token}`)).toEqual(unknown);
    expect((await call(null, 'GET', `/public/invitations/${emailTokenFor(email)}`)).status).toBe(200);

    await getDatabase().update(clinicInvitations).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(clinicInvitations.id, first.body.invitation.id));
    const expired = emailTokenFor(email);
    expect(await call(null, 'GET', `/public/invitations/${expired}`)).toEqual(unknown);
    expect(await call(null, 'POST', `/public/invitations/${expired}/accept`, { name: 'Vencido', password: PASSWORD })).toEqual(unknown);

    const replacement = await invite(main, email, 'reception');
    expect(replacement.status).toBe(201);
    const token = emailTokenFor(email);
    expect((await call(main.headers(), 'DELETE', `/api/team/invitations/${replacement.body.invitation.id}`)).status).toBe(200);
    expect(await call(null, 'GET', `/public/invitations/${token}`)).toEqual(unknown);
    expect(await call(null, 'POST', `/public/invitations/${token}/accept`, { name: 'Revogado', password: PASSWORD })).toEqual(unknown);
    expect((await call(main.headers(), 'DELETE', `/api/team/invitations/${replacement.body.invitation.id}`)).status).toBe(404);
  });

  it('não deixa o convite enganoso quando o envio falha e limita os envios por endereço', async () => {
    const email = newEmail('delivery');
    failInvitationEmail = true;
    let created;
    try { created = await invite(main, email, 'reception'); } finally { failInvitationEmail = false; }
    expect(created).toMatchObject({ status: 201, body: { emailSent: false, invitation: { emailSent: false } } });
    expect((await call(null, 'GET', `/public/invitations/${tokenFrom(created.body.link)}`)).status).toBe(200);
    const listed = (await call(main.headers(), 'GET', '/api/team')).body.invitations.find((row: any) => row.email === email);
    expect(listed.emailSent).toBe(false);

    // A falha não consome a cota: ainda cabem três envios na hora.
    const path = `/api/team/invitations/${created.body.invitation.id}/resend`;
    for (let attempt = 0; attempt < 3; attempt += 1) expect((await call(main.headers(), 'POST', path, {})).status).toBe(200);
    expect(await call(main.headers(), 'POST', path, {})).toMatchObject({ status: 429, body: { code: 'INVITATION_RATE_LIMIT' } });
    expect((await call(main.headers(), 'DELETE', `/api/team/invitations/${created.body.invitation.id}`)).status).toBe(200);
  });

  it('aceita um convite uma única vez sob concorrência', async () => {
    const space = await clinic('race');
    const email = newEmail('race');
    const created = await invite(space, email, 'professional');
    const attempts = await Promise.all([emailTokenFor(email), tokenFrom(created.body.link)].map((token) =>
      call(null, 'POST', `/public/invitations/${token}/accept`, { name: 'Corrida', password: PASSWORD })));
    expect(attempts.map((response) => response.status).sort()).toEqual([201, 404]);
    const users = await getDatabase().select().from(authUsers).where(eq(authUsers.email, email));
    expect(users).toHaveLength(1);
    expect(await getDatabase().select().from(userTenantMemberships).where(eq(userTenantMemberships.userId, users[0]!.id))).toHaveLength(1);
  });

  it('nunca deixa a clínica sem administrador ativo, nem deixa alguém mudar o próprio acesso', async () => {
    const space = await clinic('admins');
    const firstId = await adminUserId(space.email);
    const second = await addMember(space, 'admin', 'second-admin');
    for (const change of [{ role: 'reception' }, { active: false }]) {
      expect(await call(space.headers(), 'PATCH', `/api/team/members/${firstId}`, change)).toMatchObject({ status: 403, body: { code: 'TEAM_SELF_CHANGE' } });
    }
    const results = await Promise.all([
      call(space.headers(), 'PATCH', `/api/team/members/${second.userId}`, { active: false }),
      call(second.headers, 'PATCH', `/api/team/members/${firstId}`, { role: 'reception' }),
    ]);
    expect(results.filter((response) => response.status === 200)).toHaveLength(1);
    const admins = await getDatabase().select().from(userTenantMemberships)
      .where(and(eq(userTenantMemberships.tenantId, space.tenantId), eq(userTenantMemberships.role, 'admin'), eq(userTenantMemberships.active, true)));
    expect(admins).toHaveLength(1);
  });

  it('desativar ou rebaixar encerra as sessões, cancela os convites da pessoa e não a leva ao onboarding', async () => {
    const space = await clinic('offboarding');
    const manager = await addMember(space, 'admin', 'manager');
    const staff = await addMember(space, 'professional', 'staff');
    const pendingEmail = newEmail('by-manager');
    expect((await call(manager.headers, 'POST', '/api/team/invitations', { email: pendingEmail, role: 'admin' })).status).toBe(201);
    const pendingToken = emailTokenFor(pendingEmail);

    // Promover não derruba a sessão; perder permissão derruba.
    expect((await call(space.headers(), 'PATCH', `/api/team/members/${staff.userId}`, { role: 'admin' })).status).toBe(200);
    expect(await sessionCount(staff.userId)).toBe(1);
    expect((await call(space.headers(), 'PATCH', `/api/team/members/${staff.userId}`, { role: 'reception' })).status).toBe(200);
    expect(await sessionCount(staff.userId)).toBe(0);
    expect((await call(staff.headers, 'GET', '/api/auth/me')).status).toBe(401);

    expect((await call(space.headers(), 'PATCH', `/api/team/members/${manager.userId}`, { active: false }))).toMatchObject({ status: 200, body: { active: false } });
    expect((await call(manager.headers, 'GET', '/api/auth/me')).status).toBe(401);
    expect((await call(null, 'GET', `/public/invitations/${pendingToken}`)).status).toBe(404);
    expect((await signIn(manager.email)).status).toBe(401);
    expect((await listAdministrators(space.tenantId)).map((row) => row.email).sort()).toEqual([space.email, manager.email].sort());

    // Vínculo inativo com sessão ainda viva (p. ex. alterado direto no banco) não dá acesso nem cria outra clínica.
    const stale = await signIn(staff.email);
    await getDatabase().update(userTenantMemberships).set({ active: false })
      .where(and(eq(userTenantMemberships.tenantId, space.tenantId), eq(userTenantMemberships.userId, staff.userId)));
    expect(await call(stale.headers, 'GET', '/api/account/state')).toMatchObject({ status: 200, body: { kind: 'member-inactive' } });
    expect((await call(stale.headers, 'GET', '/api/patients')).status).toBe(403);
    expect((await call(stale.headers, 'POST', '/api/clinics/onboarding', { clinicName: 'Nova', professionalName: 'Nova' })).status).toBe(409);
    expect(await getDatabase().select().from(userTenantMemberships).where(eq(userTenantMemberships.userId, staff.userId))).toHaveLength(1);
  });

  it('sem team.members só o administrador entra, sem perder vínculos, e o acesso volta sozinho', async () => {
    const db = getDatabase();
    // O Standard já inclui a equipe.
    const space = await clinic('downgrade', 'standard');
    const staff = await addMember(space, 'professional', 'kept');
    const desk = await addMember(space, 'reception', 'desk');
    const leaving = await addMember(space, 'reception', 'leaving');
    expect((await call(space.headers(), 'PATCH', `/api/team/members/${leaving.userId}`, { active: false })).status).toBe(200);
    const pendingEmail = newEmail('pending');
    const pendingInvite = await invite(space, pendingEmail, 'reception');
    const token = emailTokenFor(pendingEmail);
    const subscription = eq(clinicSubscriptions.tenantId, space.tenantId);
    const blocked = { status: 403, body: { code: 'SAAS_CAPABILITY_REQUIRED' } };

    for (const change of [{ status: 'paused' }, { status: 'inactive' }]) {
      await db.update(clinicSubscriptions).set(change).where(subscription);
      for (const member of [staff, desk]) {
        for (const path of ['/api/auth/me', '/api/patients', '/api/saas/subscription']) {
          expect(await call(member.headers, 'GET', path)).toMatchObject({ status: 403, body: { code: 'TEAM_PLAN_REQUIRED' } });
        }
      }
      expect((await call(space.headers(), 'GET', '/api/patients')).status).toBe(200);
    }
    await db.delete(clinicSubscriptions).where(subscription); // Free

    // O login funciona e a tela certa é informada, sem onboarding nem outra clínica.
    const session = await signIn(staff.email);
    expect(session.status).toBe(200);
    const state = await call(session.headers, 'GET', '/api/account/state');
    expect(state).toMatchObject({ status: 200, body: { kind: 'team-plan-required', tenant: { id: space.tenantId } } });
    expect(Object.keys(state.body.tenant).sort()).toEqual(['id', 'name']);
    expect((await call(session.headers, 'POST', '/api/clinics/onboarding', { name: 'Outra', cnpj: '11222333000181', address: 'Rua', phone: '11999999999' })).status).toBe(409);
    expect((await membership(space.tenantId, staff.userId))).toMatchObject({ role: 'professional', active: true });
    expect(await sessionCount(desk.userId)).toBe(1);

    expect(await invite(space, newEmail('blocked'), 'reception')).toMatchObject(blocked);
    expect(await call(space.headers(), 'POST', `/api/team/invitations/${pendingInvite.body.invitation.id}/resend`, {})).toMatchObject(blocked);
    expect(await call(space.headers(), 'PATCH', `/api/team/members/${staff.userId}`, { role: 'admin' })).toMatchObject(blocked);
    expect(await call(space.headers(), 'PATCH', `/api/team/members/${staff.userId}`, { role: 'reception', active: false })).toMatchObject(blocked);
    expect(await call(space.headers(), 'PATCH', `/api/team/members/${leaving.userId}`, { active: true })).toMatchObject(blocked);
    // O aceite não consome o token nem cria a conta.
    expect(await call(null, 'POST', `/public/invitations/${token}/accept`, { name: 'Tarde', password: PASSWORD })).toMatchObject(blocked);
    expect(await db.select().from(authUsers).where(eq(authUsers.email, pendingEmail))).toHaveLength(0);
    expect((await db.select().from(clinicInvitations).where(eq(clinicInvitations.id, pendingInvite.body.invitation.id)))[0]).toMatchObject({ acceptedAt: null, revokedAt: null });
    expect((await call(space.headers(), 'GET', '/api/team')).status).toBe(200);
    expect((await call(space.headers(), 'PATCH', `/api/team/members/${desk.userId}`, { active: false })).status).toBe(200);

    // O recurso volta: mesma sessão, sem reconvite, e o convite pendente ainda serve.
    await grantIntegrationPlan(space.tenantId, 'standard');
    expect(await call(staff.headers, 'GET', '/api/auth/me')).toMatchObject({ status: 200, body: { role: 'professional' } });
    expect((await call(session.headers, 'GET', '/api/account/state')).body.kind).toBe('clinic');
    expect((await call(null, 'POST', `/public/invitations/${token}/accept`, { name: 'Agora', password: PASSWORD })).status).toBe(201);
  }, 30_000);

  it('respeita as exceções da clínica: grant libera no Free e revoke bloqueia no plano pago', async () => {
    const db = getDatabase();
    const space = await clinic('overrides', 'pro');
    const staff = await addMember(space, 'professional', 'override');
    const [operator] = await db.insert(platformAdmins).values({ name: 'Operador de equipe', email: newEmail('operator'), passwordHash: 'not-a-login' }).returning({ id: platformAdmins.id });
    const override = (mode: 'grant' | 'revoke') => db.insert(clinicEntitlements)
      .values({ tenantId: space.tenantId, featureId: 'team.members', mode, reason: 'Teste de integração', createdByAdminId: operator!.id })
      .onConflictDoUpdate({ target: [clinicEntitlements.tenantId, clinicEntitlements.featureId], set: { mode } });
    try {
      await override('revoke');
      expect(await call(staff.headers, 'GET', '/api/auth/me')).toMatchObject({ status: 403, body: { code: 'TEAM_PLAN_REQUIRED' } });
      expect((await call(space.headers(), 'GET', '/api/auth/me')).status).toBe(200);
      expect((await invite(space, newEmail('revoked'), 'reception')).status).toBe(403);

      await db.delete(clinicSubscriptions).where(eq(clinicSubscriptions.tenantId, space.tenantId));
      await override('grant');
      expect((await call(staff.headers, 'GET', '/api/auth/me')).status).toBe(200);
      expect((await invite(space, newEmail('granted'), 'reception')).status).toBe(201);
    } finally {
      await db.delete(clinicEntitlements).where(eq(clinicEntitlements.tenantId, space.tenantId));
      await db.delete(platformAdmins).where(eq(platformAdmins.id, operator!.id));
    }
  });

  it('só devolve valores pagos a quem tem a permissão de pagamentos, em qualquer resposta de acompanhamento', async () => {
    const db = getDatabase();
    const attending = await addMember(main, 'professional', 'sem-caixa');
    for (const headers of [attending.headers, main.headers()]) expect((await call(headers, 'PUT', '/api/auth/professional-profile', profile)).status).toBe(200);
    const patient = await newPatient(main);
    const procedureId = await newProcedure(main.tenantId);
    const followup = await followupFor(main, patient.id, procedureId);
    expect((await call(reception.headers, 'POST', '/api/payments', { followupId: followup.id, amountCents: 400, method: 'pix' })).status).toBe(201);

    const hidden = (response: { status: number; body: any }, status = 200) => {
      expect([response.status, response.body?.error]).toEqual([status, undefined]);
      for (const row of [response.body].flat()) expect(row).not.toHaveProperty('payments');
    };
    for (const path of [`/api/followups/${followup.id}`, '/api/followups']) {
      hidden(await call(attending.headers, 'GET', path));
      for (const headers of [main.headers(), reception.headers]) {
        const seen = await call(headers, 'GET', path);
        const row = [seen.body].flat().find((entry: any) => entry.id === followup.id);
        expect(row.payments.map((payment: any) => payment.amountCents)).toEqual([400]);
        expect(row.priceCents).toBe(1000);
      }
    }

    // Geração de contrato: tentar novamente, gerar e reprocessar devolvem o acompanhamento.
    const docx = docxBytes();
    const source = { key: crypto.randomUUID(), hash: createHash('sha256').update(docx).digest('hex'), size: docx.byteLength };
    await uploadObjectBytes(source.key, docx, DOCX);
    const failed = async () => (await db.insert(followupContracts).values({
      tenantId: main.tenantId, followupId: followup.id, contractId: await publishedContract(main.tenantId, source), contractVersion: 1, titleSnapshot: 'Contrato a gerar', status: 'failed',
    }).returning())[0]!.id;
    const retried = await failed();
    hidden(await call(attending.headers, 'POST', `/api/followup-contracts/${retried}/retry`, {}));
    hidden(await call(attending.headers, 'POST', `/api/followup-contracts/${await failed()}/generate`, {}));
    hidden(await call(attending.headers, 'POST', `/api/followup-contracts/${retried}/reprocess`, {}));
    const byAdmin = await call(main.headers(), 'POST', `/api/followup-contracts/${await failed()}/generate`, {});
    expect([byAdmin.status, byAdmin.body.payments?.length]).toEqual([200, 1]);

    const eventId = await eventWith(main, await publishedContract(main.tenantId, 'pdf'));
    const event = await call(attending.headers, 'POST', '/api/followups', { patientId: patient.id, offerType: 'event', offerId: eventId });
    hidden(event, 201);
    hidden(await call(attending.headers, 'POST', `/api/followups/${event.body.id}/items/${event.body.items[0].id}/cancel`, {}));
    hidden(await call(attending.headers, 'PATCH', `/api/followups/${event.body.id}/state`, { status: 'cancelled', reason: 'Desistiu' }));
    const another = await followupFor(main, patient.id, procedureId);
    hidden(await call(attending.headers, 'POST', `/api/followups/${another.id}/cancel`, { reason: 'Desistiu' }));
    expect((await followupFor(main, patient.id, procedureId)).payments).toEqual([]);
  }, 120_000); // Conversões reais com soffice.

  it('não mostra pagamentos nem saldos ao profissional no histórico e no relacionamento', async () => {
    const patient = await newPatient(main);
    const followup = await followupFor(main, patient.id, await newProcedure(main.tenantId));
    // Pagamento em mês sem atendimento: não pode nem abrir o mês no gráfico de quem não vê pagamentos.
    const paid = { followupId: followup.id, amountCents: 700, method: 'cash', receivedAt: new Date(Date.now() - 62 * 86400000).toISOString() };
    expect((await call(main.headers(), 'POST', '/api/payments', paid)).status).toBe(201);

    const history = `/api/patients/${patient.id}/history`, relationship = `/api/patients/${patient.id}/relationship`;
    const full = await call(main.headers(), 'GET', history);
    expect(full.body.events.filter((event: any) => event.type === 'payment')).toHaveLength(1);
    const partial = await call(professional.headers, 'GET', history);
    expect(partial.status).toBe(200);
    expect(partial.body.events.map((event: any) => event.type)).toEqual(['followup']);
    expect(JSON.stringify(partial.body)).not.toContain('amountCents');

    const money = await call(main.headers(), 'GET', relationship);
    expect(money.body.totals).toMatchObject({ contractedCents: 1000, paidCents: 700, pendingCents: 300 });
    expect(money.body.monthly.length).toBeGreaterThan(0);
    const without = await call(professional.headers, 'GET', relationship);
    expect(without.status).toBe(200);
    for (const key of MONEY) expect(without.body.totals).not.toHaveProperty(key);
    expect(without.body.monthly).toEqual([]);
    expect(without.body.followups).toHaveLength(1);
    for (const key of MONEY.slice(1)) expect(without.body.followups[0]).not.toHaveProperty(key);
    expect(without.body.followups[0].priceCents).toBe(1000);
  });

  it('não altera agendamento já confirmado nem troca o profissional de um encerrado', async () => {
    const admin = main.headers();
    const patient = await newPatient(main);
    const procedureId = await newProcedure(main.tenantId);
    const book = async (offsetMs: number) => {
      const startsAt = new Date(Date.now() + offsetMs);
      const created = await call(admin, 'POST', '/api/appointments', {
        patientId: patient.id, startsAt: startsAt.toISOString(), endsAt: new Date(startsAt.getTime() + 1800000).toISOString(), items: [{ procedureId }], professionalUserId: professional.userId,
      });
      expect(created.status).toBe(201);
      return created.body;
    };
    const appointment = await book(5 * 86400000);
    const path = `/api/appointments/${appointment.id}`;
    expect((await call(admin, 'POST', `${path}/confirm`, {})).status).toBe(200);
    const stored = async () => (await getDatabase().select().from(appointments).where(eq(appointments.id, appointment.id)))[0]!;
    const before = await stored();

    const later = (value: string) => new Date(new Date(value).getTime() + 3600000).toISOString();
    const changes = [
      { status: 'planned' }, { status: 'rescheduled' }, { status: 'cancelled' }, { status: 'no_show', reason: 'x' },
      { startsAt: later(appointment.startsAt), endsAt: later(appointment.endsAt) }, { endsAt: later(appointment.endsAt) },
      { professionalUserId: await adminUserId(main.email) }, { professionalUserId: null },
      { items: [{ procedureId: await newProcedure(main.tenantId) }] }, { items: [{ procedureId, quantity: 2 }] },
    ];
    for (const headers of [admin, professional.headers, reception.headers]) {
      for (const change of changes) expect((await call(headers, 'PATCH', path, change)).status).toBe(409);
      const resent = await call(headers, 'PATCH', path, {
        status: 'confirmed', startsAt: appointment.startsAt, endsAt: appointment.endsAt, professionalUserId: professional.userId, items: [{ procedureId }],
      });
      expect(resent).toMatchObject({ status: 200, body: { status: 'confirmed', professionalUserId: professional.userId } });
    }
    expect(await stored()).toEqual(before);

    const cancelled = await book(6 * 86400000);
    expect((await call(admin, 'POST', `/api/appointments/${cancelled.id}/cancel`, {})).status).toBe(200);
    const missed = await book(-86400000);
    expect((await call(admin, 'POST', `/api/appointments/${missed.id}/no-show`, { reason: 'Não veio' })).status).toBe(200);
    for (const closed of [cancelled, missed]) {
      expect((await call(reception.headers, 'PATCH', `/api/appointments/${closed.id}`, { professionalUserId: await adminUserId(main.email) })).status).toBe(409);
      expect((await call(reception.headers, 'PATCH', `/api/appointments/${closed.id}`, { professionalUserId: professional.userId })).status).toBe(200);
    }
  });

  it('recusa antes de criar o acompanhamento quando falta o perfil profissional para gerar o contrato', async () => {
    const space = await clinic('profile');
    const staff = await addMember(space, 'professional', 'sem-perfil');
    const patient = await newPatient(space);
    // A fonte não existe no storage: a geração em segundo plano falha logo, sem converter nada.
    const eventId = await eventWith(space, await publishedContract(space.tenantId, { key: crypto.randomUUID(), hash: 'b'.repeat(64), size: 10 }));
    const body = { patientId: patient.id, offerType: 'event', offerId: eventId };
    for (const headers of [staff.headers, space.headers()]) {
      const refused = await call(headers, 'POST', '/api/followups', body);
      expect(refused).toMatchObject({ status: 409, body: { code: 'PROFESSIONAL_PROFILE_REQUIRED' } });
      expect(refused.body.error).toContain('Configurações');
    }
    expect(await getDatabase().select().from(followups).where(eq(followups.tenantId, space.tenantId))).toHaveLength(0);

    // Sem contrato a gerar, a oferta não é afetada.
    await followupFor(space, patient.id, await newProcedure(space.tenantId));
    const ready = await eventWith(space, await publishedContract(space.tenantId, 'pdf'));
    expect((await call(staff.headers, 'POST', '/api/followups', { ...body, offerId: ready })).status).toBe(201);

    expect((await call(staff.headers, 'PUT', '/api/auth/professional-profile', profile)).status).toBe(200);
    expect((await call(staff.headers, 'POST', '/api/followups', body)).status).toBe(201);
  });

  it('não entrega nem aceita o link do representante sem a permissão de assinar pela clínica', async () => {
    const eventId = await eventWith(main, await publishedContract(main.tenantId, 'pdf'));
    const phones = new Map<unknown, string>();
    const enroll = async (headers: Headers_) => {
      const patient = await newPatient(main);
      const created = await call(headers, 'POST', '/api/followups', { patientId: patient.id, offerType: 'event', offerId: eventId });
      expect(created.status).toBe(201);
      const group = Object.values(created.body.signatureTokens)[0] as any;
      phones.set(group, patient.phone);
      return group;
    };
    const byStaff = await enroll(professional.headers);
    expect(byStaff.patient.token).toBeTruthy();
    expect(byStaff).not.toHaveProperty('professional');
    const byAdmin = await enroll(main.headers());
    expect(byAdmin.professional.token).toBeTruthy();

    const participantId = byAdmin.professional.participantId as string;
    const live = async () => (await getDatabase().select().from(signatureTokens).where(eq(signatureTokens.participantId, participantId))).filter((row) => !row.revokedAt);
    const before = await live();
    const refused = await call(professional.headers, 'POST', `/api/signature-participants/${participantId}/refresh`, {});
    expect(refused).toMatchObject({ status: 403, body: { code: 'CLINIC_PERMISSION_REQUIRED' } });
    expect(refused.body).not.toHaveProperty('token');
    expect(await live()).toEqual(before);
    expect((await call(professional.headers, 'POST', `/api/signature-participants/${byStaff.patient.participantId}/refresh`, {})).body.token).toBeTruthy();

    // O link emitido para o administrador não dá a ninguém os poderes do representante por rota pública.
    const id = crypto.randomUUID();
    const base = { documentId: id, baseRevisionId: id, idempotencyKey: `rep-${id}`, signaturePng: `data:image/png;base64,${Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, ...new Array(42).fill(0)]).toString('base64')}` };
    const attempts: Array<[string, string, unknown?]> = [
      ['GET', ''], ['GET', '/pdf'], ['GET', '/history'], ['GET', `/revisions/${id}/pdf`],
      ['POST', '/verify-phone', { phoneLast4: '0000' }],
      ['POST', '/preview', base],
      ['POST', '/confirm', { evidence: { ...base, previewHash: 'c'.repeat(64), confirmed: true, acceptanceText: 'aceito' } }],
      ['POST', '/external/export', base],
      ['GET', `/external/${id}/file`],
      ['POST', '/external/import', { attemptId: id, pdfBase64: 'JVBERi0=' }],
      ['POST', '/external/confirm', { attemptId: id, idempotencyKey: base.idempotencyKey, confirmed: true, acceptanceText: 'aceito' }],
      ['POST', '/external/cancel', { attemptId: id }],
    ];
    for (const headers of [null, professional.headers]) {
      for (const [method, suffix, payload] of attempts) {
        const response = await call(headers, method, `/public/signatures/${byAdmin.professional.token}${suffix}`, payload);
        expect([suffix, response.status, response.body?.error]).toEqual([suffix, 403, 'O representante deve acessar pelo painel autenticado da clínica.']);
      }
    }
    // O paciente segue igual.
    expect(await call(null, 'POST', `/public/signatures/${byAdmin.patient.token}/verify-phone`, { phoneLast4: phones.get(byAdmin)!.slice(-4) })).toMatchObject({ status: 200, body: { verified: true } });
    expect((await call(main.headers(), 'POST', `/api/signature-participants/${participantId}/refresh`, {})).body.token).toBeTruthy();
  });

  it('a guarda não é contornada por HEAD, barra final nem caminho codificado', async () => {
    const id = crypto.randomUUID();
    const cases: Array<[Headers_, string]> = [
      [reception.headers, '/api/attendances'],
      [reception.headers, `/api/patients/${id}/history`],
      [professional.headers, `/api/followups/${id}/payments`],
    ];
    for (const [headers, path] of cases) {
      const encoded = path.replace(/[a-z]+$/, (word) => `%${word.charCodeAt(0).toString(16)}${word.slice(1)}`);
      for (const variant of [path, `${path}/`, encoded, `${encoded}/`]) {
        for (const method of ['GET', 'HEAD']) {
          expect([method, variant, (await call(headers, method, variant)).status]).toEqual([method, variant, 403]);
          expect([method, variant, (await call(null, method, variant)).status]).toEqual([method, variant, 401]);
        }
      }
    }
  });

  /** Aceite pelo link copiado: conta e vínculo criados, e-mail não confirmado. */
  async function addUnconfirmed(admin: IntegrationClinic, role: ClinicRole = 'professional') {
    const email = newEmail('unconfirmed');
    const created = await invite(admin, email, role);
    expect((await call(null, 'POST', `/public/invitations/${tokenFrom(created.body.link)}/accept`, { name: 'Sem confirmar', password: PASSWORD })).status).toBe(201);
    return { email, userId: await adminUserId(email) };
  }
  const teamMember = async (admin: IntegrationClinic, userId: string) => (await call(admin.headers(), 'GET', '/api/team')).body.members.find((row: any) => row.userId === userId);

  it('remove o vínculo de quem nunca confirmou o e-mail, sem apagar a conta, e aceita convidar de novo', async () => {
    const space = await clinic('removal');
    const db = getDatabase();
    const target = await addUnconfirmed(space);
    expect(await teamMember(space, target.userId)).toMatchObject({ emailVerified: false, removable: true, isSelf: false });
    await db.insert(authSessions).values({ id: crypto.randomUUID(), token: crypto.randomUUID(), userId: target.userId, expiresAt: new Date(Date.now() + 3600_000), createdAt: new Date(), updatedAt: new Date() });
    // Não depende do plano.
    await db.delete(clinicSubscriptions).where(eq(clinicSubscriptions.tenantId, space.tenantId));

    expect(await call(space.headers(), 'DELETE', `/api/team/members/${target.userId}`)).toEqual({ status: 200, body: { removed: true } });
    expect(await membership(space.tenantId, target.userId)).toBeUndefined();
    expect(await sessionCount(target.userId)).toBe(0);
    expect(await db.select().from(authUsers).where(eq(authUsers.id, target.userId))).toHaveLength(1);
    const [audit] = await db.select().from(clinicAuditLog).where(and(eq(clinicAuditLog.tenantId, space.tenantId), eq(clinicAuditLog.action, 'team.member.remove')));
    expect(audit).toMatchObject({ actorUserId: await adminUserId(space.email), targetId: target.userId, detail: { role: 'professional' } });
    expect((await call(space.headers(), 'DELETE', `/api/team/members/${target.userId}`)).status).toBe(404);

    await grantIntegrationPlan(space.tenantId, 'pro');
    expect((await invite(space, target.email, 'reception')).status).toBe(201);
    await confirmIntegrationUser(target.email);
    const session = await signIn(target.email);
    expect((await call(session.headers, 'POST', `/public/invitations/${emailTokenFor(target.email)}/accept`, {})).status).toBe(201);
    expect(await membership(space.tenantId, target.userId)).toMatchObject({ role: 'reception', active: true });
  });

  it('não remove quem confirmou o e-mail, quem tem histórico, a si mesmo nem quem é de outra clínica', async () => {
    const space = await clinic('kept');
    const db = getDatabase();
    const adminId = await adminUserId(space.email);
    const refused = async (userId: string, code: string) => {
      expect(await call(space.headers(), 'DELETE', `/api/team/members/${userId}`)).toMatchObject({ status: 409, body: { code } });
      expect(await membership(space.tenantId, userId)).toBeDefined();
      expect((await teamMember(space, userId)).removable).toBe(false);
    };

    const confirmed = await addMember(space, 'professional', 'confirmed');
    await refused(confirmed.userId, 'TEAM_MEMBER_EMAIL_CONFIRMED');
    await refused(adminId, 'TEAM_SELF_REMOVAL');

    const booked = await addUnconfirmed(space);
    const patient = await newPatient(space);
    const startsAt = new Date(Date.now() + 86400000);
    expect((await call(space.headers(), 'POST', '/api/appointments', {
      patientId: patient.id, startsAt: startsAt.toISOString(), endsAt: new Date(startsAt.getTime() + 1800000).toISOString(),
      items: [{ procedureId: await newProcedure(space.tenantId) }], professionalUserId: booked.userId,
    })).status).toBe(201);
    await refused(booked.userId, 'TEAM_MEMBER_HAS_HISTORY');

    const profiled = await addUnconfirmed(space);
    await db.insert(professionals).values({ tenantId: space.tenantId, userId: profiled.userId, registrationType: 'CRM', registrationNumber: '1' });
    await refused(profiled.userId, 'TEAM_MEMBER_HAS_HISTORY');

    const audited = await addUnconfirmed(space, 'admin');
    await db.insert(clinicAuditLog).values({ tenantId: space.tenantId, actorUserId: audited.userId, action: 'team.invitation.create', targetType: 'invitation' });
    await refused(audited.userId, 'TEAM_MEMBER_HAS_HISTORY');

    const foreign = await addUnconfirmed(other, 'reception');
    for (const userId of [foreign.userId, 'ninguem']) {
      expect(await call(space.headers(), 'DELETE', `/api/team/members/${userId}`)).toMatchObject({ status: 404, body: { code: 'TEAM_MEMBER_NOT_FOUND' } });
    }
    expect(await membership(other.tenantId, foreign.userId)).toBeDefined();
  }, 60_000); // Várias contas criadas pelo caminho completo do convite.

  it('confere todo vínculo que aponta para a pessoa antes de considerar a remoção', async () => {
    // Uma referência nova ao vínculo precisa entrar em `team-history.ts` e nesta lista.
    const result = await getDatabase().execute(sql`select conname from pg_constraint where contype = 'f' and confrelid = 'user_tenant_memberships'::regclass`);
    expect(result.rows.map((row: any) => row.conname).sort()).toEqual([
      'appointments_arrived_by_membership_fk', 'appointments_professional_membership_fk', 'attendance_applications_author_fk', 'attendances_performer_membership_fk', 'clinic_expenses_creator_fk', 'clinic_invitations_inviter_fk', 'clinical_notes_author_fk', 'clinical_notes_voider_fk',
      'crm_opportunities_creator_fk', 'crm_opportunity_events_actor_fk', 'followup_installments_creator_fk', 'patient_attachments_deleter_fk', 'patient_attachments_uploader_fk', 'patient_problems_author_fk', 'patient_problems_resolver_fk', 'payments_deleted_by_membership_fk', 'payments_recorded_by_membership_fk', 'professional_commissions_creator_fk', 'professional_commissions_member_fk', 'professionals_user_tenant_membership_fk',
      'quotes_creator_fk', 'quotes_discount_author_fk', 'quotes_professional_fk', 'recovery_actions_actor_fk', 'recovery_actions_undoer_fk', 'schedule_blocks_author_fk', 'schedule_blocks_professional_fk',
    ]);
  });

  it('sem team.members entra só o administrador mais antigo de e-mail confirmado, e os outros voltam com o plano', async () => {
    const db = getDatabase();
    const space = await clinic('principal', 'pro');
    const firstId = await adminUserId(space.email);
    const second = await addMember(space, 'admin', 'second-owner');
    const subscription = eq(clinicSubscriptions.tenantId, space.tenantId);
    const [operator] = await db.insert(platformAdmins).values({ name: 'Operador principal', email: newEmail('operator-principal'), passwordHash: 'not-a-login' }).returning({ id: platformAdmins.id });
    const override = (mode: 'grant' | 'revoke') => db.insert(clinicEntitlements)
      .values({ tenantId: space.tenantId, featureId: 'team.members', mode, reason: 'Teste de integração', createdByAdminId: operator!.id })
      .onConflictDoUpdate({ target: [clinicEntitlements.tenantId, clinicEntitlements.featureId], set: { mode } });
    const clearOverride = () => db.delete(clinicEntitlements).where(eq(clinicEntitlements.tenantId, space.tenantId));
    const sessions = [await sessionCount(firstId), await sessionCount(second.userId)];
    const onlyOne = async (entering: Headers_, blocked: Headers_) => {
      expect((await call(entering, 'GET', '/api/auth/me')).status).toBe(200);
      expect((await call(entering, 'GET', '/api/account/state')).body.kind).toBe('clinic');
      for (const path of ['/api/auth/me', '/api/patients', '/api/team', '/api/saas/subscription']) {
        expect(await call(blocked, 'GET', path)).toMatchObject({ status: 403, body: { code: 'TEAM_PLAN_REQUIRED' } });
      }
      expect((await call(blocked, 'GET', '/api/account/state')).body.kind).toBe('team-plan-required');
      expect((await call(blocked, 'POST', '/api/clinics/onboarding', { name: 'Outra', cnpj: '11222333000181', address: 'Rua', phone: '11999999999' })).status).toBe(409);
    };
    const blockedFlags = async (headers: Headers_) => Object.fromEntries((await call(headers, 'GET', '/api/team')).body.members.map((member: any) => [member.userId, member.planBlocked]));
    const both = async () => {
      for (const headers of [space.headers(), second.headers]) expect((await call(headers, 'GET', '/api/auth/me')).status).toBe(200);
      expect(await blockedFlags(space.headers())).toEqual({ [firstId]: false, [second.userId]: false });
    };
    try {
      await both();
      await db.delete(clinicSubscriptions).where(subscription);
      await onlyOne(space.headers(), second.headers);
      expect(await blockedFlags(space.headers())).toEqual({ [firstId]: false, [second.userId]: true });
      // Papel, vínculo e sessões ficam.
      expect(await membership(space.tenantId, second.userId)).toMatchObject({ role: 'admin', active: true });
      expect([await sessionCount(firstId), await sessionCount(second.userId)]).toEqual(sessions);
      await grantIntegrationPlan(space.tenantId, 'standard');
      await both();

      await override('revoke');
      await onlyOne(space.headers(), second.headers);
      await db.delete(clinicSubscriptions).where(subscription);
      await override('grant');
      await both();
      await clearOverride();

      // Principal desativado: vale o próximo. Só é possível desativá-lo com a equipe no plano ou pela plataforma.
      await db.update(userTenantMemberships).set({ active: false }).where(and(eq(userTenantMemberships.tenantId, space.tenantId), eq(userTenantMemberships.userId, firstId)));
      expect((await call(second.headers, 'GET', '/api/auth/me')).status).toBe(200);
      // Sem substituto, o último administrador ativo não sai.
      expect((await call(second.headers, 'PATCH', `/api/team/members/${second.userId}`, { active: false })).status).toBe(403);

      // Empate de data: decide o menor user_id.
      const createdAt = new Date('2026-01-01T00:00:00Z');
      await db.update(userTenantMemberships).set({ active: true, createdAt }).where(eq(userTenantMemberships.tenantId, space.tenantId));
      const actors = [{ userId: firstId, headers: space.headers() as Headers_ }, { userId: second.userId, headers: second.headers }];
      const ordered = await db.select({ userId: userTenantMemberships.userId }).from(userTenantMemberships)
        .where(eq(userTenantMemberships.tenantId, space.tenantId)).orderBy(userTenantMemberships.userId);
      const [winner, loser] = ordered.map((row) => actors.find((actor) => actor.userId === row.userId)!);
      await onlyOne(winner!.headers, loser!.headers);

      // Um administrador mais antigo que nunca confirmou o e-mail não tranca a clínica: vale o confirmado.
      const unverified = (userId: string, value: boolean) => db.update(authUsers).set({ emailVerified: !value }).where(eq(authUsers.id, userId));
      await db.update(userTenantMemberships).set({ createdAt: new Date('2025-01-01T00:00:00Z') }).where(and(eq(userTenantMemberships.tenantId, space.tenantId), eq(userTenantMemberships.userId, loser!.userId)));
      await onlyOne(loser!.headers, winner!.headers);
      await unverified(loser!.userId, true);
      expect((await call(winner!.headers, 'GET', '/api/auth/me')).status).toBe(200);
      expect(await blockedFlags(winner!.headers)).toEqual({ [winner!.userId]: false, [loser!.userId]: true });
      // Sem ninguém confirmado, vale o ativo mais antigo.
      await unverified(winner!.userId, true);
      expect(await principalAdminUserId(space.tenantId)).toBe(loser!.userId);
      await unverified(winner!.userId, false);
      await unverified(loser!.userId, false);
    } finally {
      await clearOverride();
      await db.delete(platformAdmins).where(eq(platformAdmins.id, operator!.id));
    }
  }, 30_000);

  it('audita cada ação sem guardar dado pessoal', async () => {
    const rows = await getDatabase().select().from(clinicAuditLog).where(inArray(clinicAuditLog.tenantId, tenantIds));
    expect([...new Set(rows.map((row) => row.action))].sort()).toEqual([
      'team.invitation.accept', 'team.invitation.create', 'team.invitation.resend', 'team.invitation.revoke', 'team.member.remove', 'team.member.update',
    ]);
    expect(rows.every((row) => row.actorUserId)).toBe(true);
    expect(JSON.stringify(rows.map((row) => row.detail))).not.toMatch(/@|Pessoa|example\.test/);
  });
});
