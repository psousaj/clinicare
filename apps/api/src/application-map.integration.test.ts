import { afterAll, beforeAll, expect, it } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import PizZip from 'pizzip';
import {
  applicationProducts, appointments, attendanceApplications, attendances, clinicAuditLog, clinicEntitlements, clinicSubscriptions, closeDatabase, combos,
  followupItems, followups, getDatabase, migrateDatabase, patients, platformAdmins, procedures,
} from '@clinicare/db';
import { app } from './app';
import {
  addIntegrationMember, assertSafeIntegrationDatabase, cleanupIntegrationClinics, grantIntegrationPlan, integration,
  provisionIntegrationClinic, type IntegrationClinic,
} from './integration-support';
import { membersWithHistory } from './team-history';

type Headers_ = Record<string, string>;
type Member = Awaited<ReturnType<typeof addIntegrationMember>>;

const tenantIds: string[] = [];

async function call(headers: Headers_, method: string, path: string, body?: unknown) {
  const response = await app.request(path, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await response.text();
  return { status: response.status, body: text.startsWith('{') || text.startsWith('[') ? JSON.parse(text) : null, text, cache: response.headers.get('cache-control') };
}

/** Como `call`, mas falha com a resposta à vista se o status não for o esperado. */
async function ok(headers: Headers_, method: string, path: string, body?: unknown, status = method === 'POST' ? 201 : 200) {
  const response = await call(headers, method, path, body);
  expect({ path, status: response.status, body: response.status === status ? undefined : response.body }).toEqual({ path, status, body: undefined });
  return response.body;
}

const mapPath = (attendanceId: string) => `/api/attendances/${attendanceId}/applications`;
const read = (headers: Headers_, attendanceId: string) => ok(headers, 'GET', mapPath(attendanceId));
const save = (headers: Headers_, attendanceId: string, version: number, points: unknown[]) => call(headers, 'PUT', mapPath(attendanceId), { version, points });
const saved = (headers: Headers_, attendanceId: string, version: number, points: unknown[]) => ok(headers, 'PUT', mapPath(attendanceId), { version, points });

const point = (change: Record<string, unknown> = {}) => ({ id: randomUUID(), view: 'face_front', x: 3000, y: 4000, product: 'Toxina Alfa', quantity: '4', unit: 'U', ...change });

async function clinic(label: string) {
  const created = await provisionIntegrationClinic(app, `map-${label}`);
  tenantIds.push(created.tenantId);
  await grantIntegrationPlan(created.tenantId, 'pro');
  return created;
}

const setPlan = (tenantId: string, planId: 'standard' | 'pro') => getDatabase().update(clinicSubscriptions).set({ planId }).where(eq(clinicSubscriptions.tenantId, tenantId));

const newPatient = async (admin: IntegrationClinic, fullName: string) => (await ok(admin.headers(), 'POST', '/api/patients', { fullName })).id as string;

async function newProcedure(tenantId: string) {
  const id = randomUUID();
  await getDatabase().insert(procedures).values({ id, tenantId, name: `Procedimento ${id.slice(0, 8)}`, durationMinutes: 30, priceCents: 1000, sessionSchema: { type: 'object', properties: {} } });
  return id;
}

async function newAttendance(tenantId: string, patientId: string, performedAt = '2026-05-10T13:00:00Z', extra: Partial<typeof attendances.$inferInsert> = {}) {
  const [row] = await getDatabase().insert(attendances)
    .values({ tenantId, patientId, procedureId: await newProcedure(tenantId), procedureName: 'Aplicação', performedAt: new Date(performedAt), schemaSnapshot: {}, ...extra })
    .returning({ id: attendances.id });
  return row!.id;
}

const storedRows = (attendanceId: string) => getDatabase().select().from(attendanceApplications)
  .where(eq(attendanceApplications.attendanceId, attendanceId)).orderBy(attendanceApplications.position);
const audits = (attendanceId: string) => getDatabase().select().from(clinicAuditLog)
  .where(and(eq(clinicAuditLog.targetId, attendanceId), eq(clinicAuditLog.action, 'attendance.application_map.save'))).orderBy(clinicAuditLog.createdAt);
const historyAttendance = async (headers: Headers_, patientId: string, attendanceId: string) =>
  (await ok(headers, 'GET', `/api/patients/${patientId}/history`)).events.find((event: any) => event.type === 'attendance' && event.details.id === attendanceId).details;

integration('Mapa de aplicações com PostgreSQL', () => {
  let admin: IntegrationClinic, other: IntegrationClinic;
  let professional: Member, reception: Member;
  let platformAdminId = '';

  beforeAll(async () => {
    assertSafeIntegrationDatabase();
    await migrateDatabase();
    admin = await clinic('a');
    other = await clinic('b');
    professional = await addIntegrationMember(app, admin.tenantId, 'professional', 'Profissional do Mapa');
    reception = await addIntegrationMember(app, admin.tenantId, 'reception', 'Recepção do Mapa');
    const [created] = await getDatabase().insert(platformAdmins).values({ name: 'Operação', email: `map-${randomUUID()}@example.test`, passwordHash: 'x' }).returning();
    platformAdminId = created!.id;
  }, 60_000);

  afterAll(async () => {
    const db = getDatabase();
    if (tenantIds.length) {
      await db.delete(clinicEntitlements).where(inArray(clinicEntitlements.tenantId, tenantIds));
      await db.delete(attendanceApplications).where(inArray(attendanceApplications.tenantId, tenantIds));
      await db.delete(attendances).where(inArray(attendances.tenantId, tenantIds));
      await db.delete(appointments).where(inArray(appointments.tenantId, tenantIds));
      await db.delete(followupItems).where(inArray(followupItems.tenantId, tenantIds));
      await db.delete(followups).where(inArray(followups.tenantId, tenantIds));
      await db.delete(combos).where(inArray(combos.tenantId, tenantIds));
      await db.delete(procedures).where(inArray(procedures.tenantId, tenantIds));
      await db.delete(patients).where(inArray(patients.tenantId, tenantIds));
    }
    await cleanupIntegrationClinics(tenantIds);
    if (platformAdminId) await db.delete(platformAdmins).where(eq(platformAdmins.id, platformAdminId));
    await closeDatabase();
  }, 60_000);

  it('grava e devolve o mapa em ordem, cifrado no banco, com totais exatos e auditoria só de contagens', async () => {
    const patientId = await newPatient(admin, 'Paciente Do Mapa');
    const attendanceId = await newAttendance(admin.tenantId, patientId);
    expect(await read(professional.headers, attendanceId)).toEqual({ attendanceId, version: 0, points: [], totals: [], canEdit: true, readOnlyReason: null });

    const points = [
      point({ product: '  Ácido Secreto ', quantity: '0.1', unit: 'ml', lot: ' LOTE-9 ', note: 'Observação reservada' }),
      point({ view: 'body_back', x: 0, y: 10000, product: 'acido secreto', quantity: '0.2', unit: 'ml', lot: '   ', note: null }),
      point({ product: 'Ácido Secreto', quantity: '2.50', unit: 'mg' }),
    ];
    const response = await save(professional.headers, attendanceId, 0, points);
    expect(response.status).toBe(200);
    expect(response.cache).toBe('no-store');
    expect(response.body.version).toBe(1);
    expect(response.body.points).toEqual([
      { id: points[0]!.id, view: 'face_front', x: 3000, y: 4000, product: 'Ácido Secreto', quantity: '0.1', unit: 'ml', lot: 'LOTE-9', note: 'Observação reservada' },
      { id: points[1]!.id, view: 'body_back', x: 0, y: 10000, product: 'acido secreto', quantity: '0.2', unit: 'ml' },
      { id: points[2]!.id, view: 'face_front', x: 3000, y: 4000, product: 'Ácido Secreto', quantity: '2.5', unit: 'mg' },
    ]);
    expect(response.body.totals).toEqual([
      { product: 'Ácido Secreto', unit: 'ml', quantity: '0.3', points: 2 }, { product: 'Ácido Secreto', unit: 'mg', quantity: '2.5', points: 1 },
    ]);
    expect(response.text).not.toMatch(/ciphertext|nonce|keyVersion|createdByUserId|tenantId/i);
    expect(await read(admin.headers(), attendanceId)).toEqual(response.body);

    const rows = await storedRows(attendanceId);
    expect(rows.map((row) => [row.id, row.position, row.createdByUserId])).toEqual(points.map((item, index) => [item.id, index, professional.userId]));
    expect(JSON.stringify(rows)).not.toMatch(/Secreto|LOTE-9|reservada|face_front|body_back|"0\.1"/);

    const [audit, ...rest] = await audits(attendanceId);
    expect(rest).toEqual([]);
    expect(audit).toMatchObject({ actorUserId: professional.userId, targetType: 'attendance', detail: { points: 3, added: 3, changed: 0, removed: 0, version: 1 } });
    expect(JSON.stringify(audit)).not.toMatch(/Secreto|LOTE-9|reservada/i);

    const details = await historyAttendance(professional.headers, patientId, attendanceId);
    expect(details.applicationMap).toEqual({ points: 3, totals: response.body.totals });
    expect(JSON.stringify(details.applicationMap)).not.toContain('LOTE-9');
  }, 60_000);

  it('conserva autor e data do ponto mantido, e conta só o que mudou', async () => {
    const attendanceId = await newAttendance(admin.tenantId, await newPatient(admin, 'Paciente Da Autoria'));
    const [first, second, third] = [point({ quantity: '1' }), point({ quantity: '2' }), point({ quantity: '3' })];
    await saved(professional.headers, attendanceId, 0, [first, second, third]);
    const before = new Map((await storedRows(attendanceId)).map((row) => [row.id, row]));
    const adminId = (await ok(admin.headers(), 'GET', '/api/auth/me')).user.id;

    const added = point({ quantity: '9' });
    const map = await saved(admin.headers(), attendanceId, 1, [second, first, { ...third, quantity: '7' }, added]);
    expect(map.points.map((item: any) => [item.id, item.quantity])).toEqual([[second.id, '2'], [first.id, '1'], [third.id, '7'], [added.id, '9']]);
    const after = await storedRows(attendanceId);
    expect(after.map((row) => [row.id, row.createdByUserId])).toEqual([
      [second.id, professional.userId], [first.id, professional.userId], [third.id, professional.userId], [added.id, adminId],
    ]);
    for (const row of after.slice(0, 3)) expect(row.createdAt).toEqual(before.get(row.id)!.createdAt);
    // Só quem mudou de conteúdo é cifrado de novo.
    expect(after[0]!.contentCiphertext).toBe(before.get(second.id)!.contentCiphertext);
    expect(after[2]!.contentCiphertext).not.toBe(before.get(third.id)!.contentCiphertext);
    expect((await audits(attendanceId))[1]!.detail).toEqual({ points: 4, added: 1, changed: 3, removed: 0, version: 2 });
  }, 60_000);

  it('recusa a versão antiga, não grava o que não mudou e não deixa duas abas se sobrescreverem', async () => {
    const attendanceId = await newAttendance(admin.tenantId, await newPatient(admin, 'Paciente Da Versão'));
    const first = point();
    await saved(admin.headers(), attendanceId, 0, [first]);
    expect((await saved(admin.headers(), attendanceId, 1, [first])).version).toBe(1);
    expect(await audits(attendanceId)).toHaveLength(1);

    const stale = await save(professional.headers, attendanceId, 0, [point()]);
    expect([stale.status, stale.body.code, stale.body.currentVersion]).toEqual([409, 'APPLICATION_MAP_VERSION_CONFLICT', 1]);
    expect((await read(admin.headers(), attendanceId)).points.map((item: any) => item.id)).toEqual([first.id]);

    const both = await Promise.all([save(admin.headers(), attendanceId, 1, [point()]), save(professional.headers, attendanceId, 1, [point()])]);
    expect(both.map((item) => item.status).sort()).toEqual([200, 409]);
    expect(await storedRows(attendanceId)).toHaveLength(1);

    // Esvaziar também sobe a versão: uma aba antiga não traz os pontos de volta.
    expect(await saved(admin.headers(), attendanceId, 2, [])).toMatchObject({ version: 3, points: [], totals: [] });
    expect((await save(admin.headers(), attendanceId, 2, [first])).status).toBe(409);
    expect(await historyAttendance(admin.headers(), (await getDatabase().select().from(attendances).where(eq(attendances.id, attendanceId)))[0]!.patientId, attendanceId))
      .not.toHaveProperty('applicationMap');
  }, 60_000);

  it('confere os limites no servidor e não grava nada quando um ponto não vale', async () => {
    const attendanceId = await newAttendance(admin.tenantId, await newPatient(admin, 'Paciente Dos Limites'));
    const invalid: Array<Record<string, unknown>> = [
      { quantity: '0' }, { quantity: '0.000' }, { quantity: '-1' }, { quantity: '1.2345' }, { quantity: '1,5' }, { quantity: '1000000' }, { quantity: '1e3' }, { quantity: 4 }, { quantity: undefined },
      { x: -1 }, { x: 10001 }, { y: 1.5 }, { y: '10' }, { view: 'face_back' }, { unit: 'UI' }, { product: '   ' }, { product: 'p'.repeat(121) }, { lot: 'l'.repeat(61) },
      { note: 'n'.repeat(501) }, { note: 7 }, { id: 'ponto-1' }, { id: undefined },
    ];
    for (const change of invalid) {
      const response = await save(admin.headers(), attendanceId, 0, [point(), point(change)]);
      expect([change, response.status, response.body.code]).toEqual([change, 400, 'APPLICATION_MAP_INVALID']);
      expect(response.body.error).toStartWith('Ponto 2');
    }
    const repeated = randomUUID();
    for (const body of [
      { version: 0, points: [point({ id: repeated }), point({ id: repeated.toUpperCase() })] }, { version: 0, points: Array.from({ length: 201 }, () => point()) },
      { version: 0 }, { points: [] }, { version: -1, points: [] }, { version: '0', points: [] }, { version: 0, points: [null] }, null,
    ]) {
      expect((await call(admin.headers(), 'PUT', mapPath(attendanceId), body)).status).toBe(400);
    }
    expect((await call(admin.headers(), 'PUT', mapPath(attendanceId), { version: 0, points: [], lixo: 'x'.repeat(1_100_000) })).status).toBe(413);
    expect(await storedRows(attendanceId)).toEqual([]);
    expect(await audits(attendanceId)).toEqual([]);

    const largest = Array.from({ length: 200 }, () => point({ product: 'p'.repeat(120), lot: 'l'.repeat(60), note: 'ç'.repeat(500), quantity: '999999.999', x: 0, y: 10000 }));
    const map = await saved(admin.headers(), attendanceId, 0, largest);
    expect(map.points).toHaveLength(200);
    expect(map.totals).toEqual([{ product: 'p'.repeat(120), unit: 'U', quantity: '199999999.8', points: 200 }]);
  }, 60_000);

  it('não mostra nada à recepção, nem que o mapa existe', async () => {
    const patientId = await newPatient(admin, 'Paciente Da Recepção');
    const attendanceId = await newAttendance(admin.tenantId, patientId);
    await saved(admin.headers(), attendanceId, 0, [point({ product: 'Produto Invisível' })]);
    const product = await ok(admin.headers(), 'POST', '/api/application-products', { name: 'Produto da Recepção', unit: 'U' });
    for (const [method, path, body] of [
      ['GET', mapPath(attendanceId)], ['PUT', mapPath(attendanceId), { version: 1, points: [] }], ['GET', `${mapPath(attendanceId)}/previous`],
      ['GET', '/api/application-products'], ['POST', '/api/application-products', { name: 'Outro', unit: 'U' }], ['PATCH', `/api/application-products/${product.id}`, { active: false }],
      ['GET', `/api/patients/${patientId}/history`], ['GET', `/api/patients/${patientId}/export`], ['GET', `/api/attendances/${attendanceId}`],
    ] as Array<[string, string, unknown?]>) {
      const response = await call(reception.headers, method, path, body);
      expect([method, path, response.status, response.body.code]).toEqual([method, path, 403, 'CLINIC_PERMISSION_REQUIRED']);
      expect(response.text).not.toContain('Invisível');
    }
    for (const path of ['/api/patients', `/api/patients/${patientId}`, '/api/followups', '/api/appointments']) {
      expect((await call(reception.headers, 'GET', path)).text).not.toMatch(/applicationMap|Invisível/);
    }
    expect(await storedRows(attendanceId)).toHaveLength(1);
  }, 60_000);

  it('isola as clínicas e não aceita o id de um ponto já usado em outro mapa', async () => {
    const attendanceId = await newAttendance(admin.tenantId, await newPatient(admin, 'Paciente Da Clínica A'));
    const mine = point({ product: 'Só da clínica A' });
    await saved(admin.headers(), attendanceId, 0, [mine]);
    const product = await ok(admin.headers(), 'POST', '/api/application-products', { name: 'Exclusivo A', unit: 'ml' });

    for (const [method, path, body] of [['GET', mapPath(attendanceId)], ['PUT', mapPath(attendanceId), { version: 1, points: [] }], ['GET', `${mapPath(attendanceId)}/previous`], ['PATCH', `/api/application-products/${product.id}`, { name: 'Tomado' }]] as Array<[string, string, unknown?]>) {
      expect([path, (await call(other.headers(), method, path, body)).status]).toEqual([path, 404]);
    }
    expect((await call(admin.headers(), 'GET', mapPath('nao-e-um-id'))).status).toBe(404);
    expect((await ok(other.headers(), 'GET', '/api/application-products?includeInactive=true')).map((item: any) => item.name)).not.toContain('Exclusivo A');
    await ok(other.headers(), 'POST', '/api/application-products', { name: 'Exclusivo A', unit: 'ml' });

    const foreign = await newAttendance(other.tenantId, await newPatient(other, 'Paciente Da Clínica B'));
    const sameClinic = await newAttendance(admin.tenantId, await newPatient(admin, 'Outro Paciente Da Clínica A'));
    for (const [headers, target] of [[other.headers(), foreign], [admin.headers(), sameClinic]] as const) {
      const response = await save(headers, target, 0, [point(), { ...mine, product: 'Copiado' }]);
      expect([response.status, response.body.code]).toEqual([409, 'APPLICATION_POINT_ID_IN_USE']);
      expect(await storedRows(target)).toEqual([]);
      expect((await read(headers, target)).version).toBe(0);
    }
    expect((await read(admin.headers(), attendanceId)).points).toEqual([expect.objectContaining({ id: mine.id, product: 'Só da clínica A' })]);
  }, 60_000);

  it('sem o recurso no plano mostra o que já foi feito e não grava', async () => {
    const patientId = await newPatient(admin, 'Paciente Do Plano');
    const first = await newAttendance(admin.tenantId, patientId, '2026-01-10T13:00:00Z');
    const attendanceId = await newAttendance(admin.tenantId, patientId);
    await saved(admin.headers(), first, 0, [point()]);
    const map = await saved(admin.headers(), attendanceId, 0, [point()]);
    const product = await ok(admin.headers(), 'POST', '/api/application-products', { name: 'Produto do Plano', unit: 'U' });
    await setPlan(admin.tenantId, 'standard');
    try {
      const view = await read(professional.headers, attendanceId);
      expect(view).toMatchObject({ points: map.points, totals: map.totals, canEdit: false, readOnlyReason: { code: 'SAAS_CAPABILITY_REQUIRED' } });
      for (const [method, path, body] of [['PUT', mapPath(attendanceId), { version: 1, points: [] }], ['POST', '/api/application-products', { name: 'Novo', unit: 'U' }], ['PATCH', `/api/application-products/${product.id}`, { active: false }]] as Array<[string, string, unknown]>) {
        const response = await call(admin.headers(), method, path, body);
        expect([path, response.status, response.body.code]).toEqual([path, 403, 'SAAS_CAPABILITY_REQUIRED']);
      }
      expect((await ok(admin.headers(), 'GET', `${mapPath(attendanceId)}/previous`)).previous.attendanceId).toBe(first);
      expect((await ok(admin.headers(), 'GET', '/api/application-products')).map((item: any) => item.id)).toContain(product.id);
      expect((await historyAttendance(admin.headers(), patientId, attendanceId)).applicationMap.points).toBe(1);
      expect(await storedRows(attendanceId)).toHaveLength(1);
    } finally {
      await setPlan(admin.tenantId, 'pro');
    }
  }, 60_000);

  it('segue a edição e o cancelamento do atendimento', async () => {
    const patientId = await newPatient(admin, 'Paciente Das Regras');
    const attendanceId = await newAttendance(admin.tenantId, patientId);
    const map = await saved(admin.headers(), attendanceId, 0, [point()]);
    await ok(admin.headers(), 'PATCH', `/api/attendances/${attendanceId}/cancel`, { reason: 'Lançado por engano' });
    expect(await read(admin.headers(), attendanceId)).toEqual({
      ...map, canEdit: false, readOnlyReason: { code: 'ATTENDANCE_CANCELLED', message: 'Atendimentos cancelados não podem ser alterados.' },
    });
    const edit = await call(admin.headers(), 'PATCH', `/api/attendances/${attendanceId}`, { durationMinutes: 10 });
    const write = await save(admin.headers(), attendanceId, 1, []);
    expect([write.status, write.body.code, write.body.error]).toEqual([409, 'ATTENDANCE_CANCELLED', edit.body.error]);
    expect(await storedRows(attendanceId)).toHaveLength(1);
    expect((await historyAttendance(admin.headers(), patientId, attendanceId)).applicationMap.points).toBe(1);

    // Atendimento de acompanhamento: a mesma exigência de plano que a edição dele faz.
    const followupId = randomUUID(), itemId = randomUUID(), comboId = randomUUID(), procedureId = await newProcedure(admin.tenantId);
    await getDatabase().insert(combos).values({ id: comboId, tenantId: admin.tenantId, name: 'Oferta', priceCents: 100 });
    await getDatabase().insert(followups).values({ id: followupId, tenantId: admin.tenantId, patientId, offerType: 'combo', offerId: comboId, comboId, offerNameSnapshot: 'Oferta', priceCents: 100 });
    await getDatabase().insert(followupItems).values({ id: itemId, tenantId: admin.tenantId, followupId, procedureId, procedureName: 'Aplicação', sessionsTotal: 2, sessionsPerformed: 1, durationMinutes: 30, priceCents: 100, sessionSchema: {} });
    const linked = await newAttendance(admin.tenantId, patientId, '2026-05-11T13:00:00Z', { followupId, followupItemId: itemId, procedureId });
    await getDatabase().insert(clinicEntitlements).values({ tenantId: admin.tenantId, featureId: 'appointments.followup_sessions', mode: 'revoke', reason: 'Teste de integração', createdByAdminId: platformAdminId });
    try {
      expect(await read(admin.headers(), linked)).toMatchObject({ canEdit: false, readOnlyReason: { code: 'SAAS_CAPABILITY_REQUIRED' } });
      expect((await call(admin.headers(), 'PATCH', `/api/attendances/${linked}`, { durationMinutes: 10 })).status).toBe(403);
      expect((await save(admin.headers(), linked, 0, [point()])).status).toBe(403);
    } finally {
      await getDatabase().delete(clinicEntitlements).where(eq(clinicEntitlements.tenantId, admin.tenantId));
    }
    expect((await save(professional.headers, linked, 0, [point()])).status).toBe(200);
  }, 60_000);

  it('traz da sessão anterior o último mapa de atendimento realizado antes deste', async () => {
    const patientId = await newPatient(admin, 'Paciente Das Sessões');
    const at = (date: string) => newAttendance(admin.tenantId, patientId, `${date}T13:00:00Z`);
    const [oldest, older, withoutMap, cancelled, current, later] = [await at('2026-01-05'), await at('2026-02-05'), await at('2026-03-05'), await at('2026-04-05'), await at('2026-05-05'), await at('2026-06-05')];
    await saved(admin.headers(), oldest, 0, [point({ product: 'Mais antigo' })]);
    const expected = await saved(admin.headers(), older, 0, [point({ product: 'Anterior', lot: 'L1' }), point({ view: 'body_front' })]);
    await saved(admin.headers(), cancelled, 0, [point({ product: 'Cancelado' })]);
    await saved(admin.headers(), later, 0, [point({ product: 'Posterior' })]);
    await ok(admin.headers(), 'PATCH', `/api/attendances/${cancelled}/cancel`, { reason: 'Engano' });
    // Atendimento de outro paciente, mais recente que o esperado, não conta.
    await saved(admin.headers(), await newAttendance(admin.tenantId, await newPatient(admin, 'Vizinho'), '2026-04-20T13:00:00Z'), 0, [point()]);

    expect(await ok(professional.headers, 'GET', `${mapPath(current)}/previous`)).toEqual({
      previous: { attendanceId: older, date: '2026-02-05T13:00:00.000Z', procedureName: 'Aplicação', points: expected.points },
    });
    expect((await ok(admin.headers(), 'GET', `${mapPath(withoutMap)}/previous`)).previous.attendanceId).toBe(older);
    expect(await ok(admin.headers(), 'GET', `${mapPath(oldest)}/previous`)).toEqual({ previous: null });
    // Outro procedimento do mesmo agendamento é a mesma visita, não a sessão anterior.
    const [visit] = await getDatabase().insert(appointments).values({ tenantId: admin.tenantId, patientId, startsAt: new Date('2026-05-05T12:00:00Z'), endsAt: new Date('2026-05-05T14:00:00Z') }).returning({ id: appointments.id });
    const sameVisit = await newAttendance(admin.tenantId, patientId, '2026-05-05T12:30:00Z', { appointmentId: visit!.id });
    await saved(admin.headers(), sameVisit, 0, [point({ product: 'Mesma visita' })]);
    await getDatabase().update(attendances).set({ appointmentId: visit!.id }).where(eq(attendances.id, current));
    expect((await ok(admin.headers(), 'GET', `${mapPath(current)}/previous`)).previous.attendanceId).toBe(older);
    // Mapa esvaziado deixa de ser o anterior.
    await saved(admin.headers(), older, 1, []);
    expect((await ok(admin.headers(), 'GET', `${mapPath(current)}/previous`)).previous.attendanceId).toBe(oldest);
  }, 60_000);

  it('mantém a lista de produtos da clínica sem repetir nome, e o ponto guarda o nome que tinha', async () => {
    const attendanceId = await newAttendance(admin.tenantId, await newPatient(admin, 'Paciente Dos Produtos'));
    const product = await ok(admin.headers(), 'POST', '/api/application-products', { name: '  Ácido Hialurônico  ', unit: 'ml' });
    expect(product).toEqual({ id: product.id, name: 'Ácido Hialurônico', unit: 'ml', active: true });
    for (const name of ['acido hialuronico', 'ÁCIDO  HIALURÔNICO', 'ÁcidoHialurônico']) {
      const response = await call(professional.headers, 'POST', '/api/application-products', { name, unit: 'U' });
      expect([name, response.status, response.body.code]).toEqual([name, 409, 'APPLICATION_PRODUCT_NAME_TAKEN']);
    }
    for (const body of [{ name: '', unit: 'U' }, { name: 'x'.repeat(121), unit: 'U' }, { name: 'Sem unidade' }, { name: 'Ruim', unit: 'gota' }, null]) {
      expect((await call(admin.headers(), 'POST', '/api/application-products', body)).status).toBe(400);
    }
    await saved(admin.headers(), attendanceId, 0, [point({ product: product.name, unit: 'ml' })]);

    const botox = await ok(professional.headers, 'POST', '/api/application-products', { name: 'Toxina', unit: 'U' });
    expect((await call(admin.headers(), 'PATCH', `/api/application-products/${botox.id}`, { name: 'acido hialuronico' })).status).toBe(409);
    expect((await call(admin.headers(), 'PATCH', `/api/application-products/${botox.id}`, { active: 'nao' })).status).toBe(400);
    expect(await ok(admin.headers(), 'PATCH', `/api/application-products/${product.id}`, { name: 'Nome novo', active: false })).toEqual({ ...product, name: 'Nome novo', active: false });
    const active = (await ok(admin.headers(), 'GET', '/api/application-products')).map((item: any) => item.id);
    expect([active.includes(product.id), active.includes(botox.id)]).toEqual([false, true]);
    expect((await ok(admin.headers(), 'GET', '/api/application-products?includeInactive=true')).map((item: any) => item.id)).toContain(product.id);
    expect((await read(admin.headers(), attendanceId)).points[0].product).toBe('Ácido Hialurônico');
    expect((await getDatabase().select().from(applicationProducts).where(eq(applicationProducts.id, product.id)))[0]!.nameKey).toBe('nomenovo');
  }, 60_000);

  it('exporta o mapa dentro do atendimento, por extenso e em tabela', async () => {
    const patientId = await newPatient(admin, 'Paciente Da Exportação');
    const without = await newAttendance(admin.tenantId, patientId, '2026-01-10T13:00:00Z');
    const withMap = await newAttendance(admin.tenantId, patientId);
    await saved(professional.headers, withMap, 0, [
      point({ product: 'Toxina <Beta>', quantity: '0.1', unit: 'ml', x: 2000, y: 3000, lot: 'LX-1', note: '<script>alert(1)</script>' }),
      point({ view: 'body_back', product: 'toxina <beta>', quantity: '0.2', unit: 'ml', x: 2000, y: 5000 }),
    ]);

    const response = await app.request(`/api/patients/${patientId}/export`, { headers: admin.headers() });
    expect(response.status).toBe(200);
    const archive = new PizZip(new Uint8Array(await response.arrayBuffer()), { checkCRC32: true });
    const text = archive.files['dados.json']!.asText();
    const visits = JSON.parse(text).atendimentos;
    expect(visits).toHaveLength(2);
    expect(visits[0]).not.toHaveProperty('mapaDeAplicações');
    expect(visits[1].mapaDeAplicações).toEqual({
      totaisDeAplicação: [{ produto: 'Toxina <Beta>', quantidade: '0,3 ml', pontos: 2 }],
      pontosDeAplicação: [
        { ponto: 1, vista: 'Rosto de frente', lado: 'lado direito do paciente', posição: '20% da largura, 30% da altura', produto: 'Toxina <Beta>', quantidade: '0,1 ml', lote: 'LX-1', observação: '<script>alert(1)</script>' },
        { ponto: 2, vista: 'Corpo de costas', lado: 'lado esquerdo do paciente', posição: '20% da largura, 50% da altura', produto: 'toxina <beta>', quantidade: '0,2 ml', lote: null, observação: null },
      ],
    });
    expect(text).not.toMatch(/ciphertext|keyVersion|createdByUserId/i);
    expect(text).not.toContain(without);
    const html = archive.files['resumo.html']!.asText();
    expect(html.match(/<table>/g)).toHaveLength(2);
    expect(html).toContain('<th scope="col">Lote</th>');
    expect(html).toContain('<td><span class="texto">Toxina &lt;Beta&gt;</span></td>');
    expect(html).not.toContain('<script>');
  }, 60_000);

  it('conta o ponto registrado como histórico de quem o registrou', async () => {
    const author = await addIntegrationMember(app, admin.tenantId, 'professional', 'Autora do Ponto');
    const attendanceId = await newAttendance(admin.tenantId, await newPatient(admin, 'Paciente Do Histórico'));
    await saved(author.headers, attendanceId, 0, [point()]);
    // Sem a auditoria, sobra só o ponto como referência à pessoa.
    await getDatabase().delete(clinicAuditLog).where(eq(clinicAuditLog.actorUserId, author.userId));
    expect([...await membersWithHistory(getDatabase(), admin.tenantId, [author.userId])]).toEqual([author.userId]);
  }, 60_000);
});
