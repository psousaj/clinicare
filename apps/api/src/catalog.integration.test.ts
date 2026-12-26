import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { eq, inArray, sql } from 'drizzle-orm';
import { app } from './app';
import { clinicAuditLog, clinicSubscriptions, closeDatabase, getDatabase, migrateDatabase, tenants, procedures, procedureVersions, anamneses, anamnesisVersions, anamnesisProcedures, combos, comboItems, contracts, contractVersions, plans, planVersions, planVersionItems, planVersionContracts } from '@clinicare/db';
import { addIntegrationMember, assertSafeIntegrationDatabase, cleanupIntegrationClinics, integration, provisionIntegrationClinic, type IntegrationClinic } from './integration-support';

const tenantIds = [crypto.randomUUID(), crypto.randomUUID()];
let clinics: IntegrationClinic[];
const headers = (clinic: IntegrationClinic) => clinic.headers();
const request = (tenantId: string, path: string, method = 'GET', body?: unknown) => app.request(path, { method, headers: headers(clinics.find((clinic) => clinic.tenantId === tenantId)!), ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const schema = { type: 'object', properties: { pain: { type: 'string' } } };

integration('catalog API with PostgreSQL', () => {
  beforeAll(async () => {
    assertSafeIntegrationDatabase();
    await migrateDatabase();
    clinics = [await provisionIntegrationClinic(app, 'catalog-a', tenantIds[0]!), await provisionIntegrationClinic(app, 'catalog-b', tenantIds[1]!)];
    await getDatabase().insert(clinicSubscriptions).values(tenantIds.map((tenantId) => ({
      tenantId, planId: 'standard', status: 'active' as const, startedAt: new Date(),
    })));
  });
  afterAll(async () => {
    const db = getDatabase();
    await db.delete(clinicSubscriptions).where(inArray(clinicSubscriptions.tenantId, tenantIds));
    for (const table of [planVersionItems, planVersionContracts, planVersions, plans, contractVersions, contracts, comboItems, combos, anamnesisProcedures, anamnesisVersions, anamneses, procedureVersions, procedures]) await db.delete(table).where(inArray((table as any).tenantId, tenantIds));
    await cleanupIntegrationClinics(tenantIds);
    await closeDatabase();
  });

  it('supports procedure, anamnesis, combo, contract and procedure-only plan CRUD', async () => {
    const [a, b] = tenantIds;
    const procedureResponse = await request(a!, '/api/procedures', 'POST', { name: 'Catalog procedure', durationMinutes: 60, priceCents: 1000, sessionSchema: schema });
    expect(procedureResponse.status).toBe(201); const procedure = await procedureResponse.json() as any;
    expect(await (await request(b!, '/api/procedures')).json()).toHaveLength(0);
    const procedureUpdate = await request(a!, `/api/procedures/${procedure.id}`, 'PUT', { description: 'updated' });
    expect(procedureUpdate.status).toBe(200);
    const anamnesisResponse = await request(a!, '/api/anamneses', 'POST', { title: 'Catalog form', schema, procedureIds: [procedure.id] });
    expect(anamnesisResponse.status).toBe(201); const anamnesis = await anamnesisResponse.json() as any;
    const comboResponse = await request(a!, '/api/combos', 'POST', { name: 'Catalog combo', priceCents: 1500, items: [{ procedureId: procedure.id, sessions: 1 }] });
    expect(comboResponse.status).toBe(201);
    const contractResponse = await request(a!, '/api/contracts', 'POST', { title: 'Standard contract', kind: 'standard' });
    expect(contractResponse.status).toBe(201); const contract = await contractResponse.json() as any;
    expect(contract.versions).toHaveLength(0);
    const planResponse = await request(a!, '/api/plans', 'POST', { name: 'Catalog plan', priceCents: 2000, items: [{ offerType: 'procedure', offerId: procedure.id, sessions: 1 }], contractIds: [contract.id] });
    expect(planResponse.status).toBe(201); expect((await planResponse.json()).items[0].offerType).toBe('procedure');
    expect((await request(a!, `/api/anamneses/${anamnesis.id}/versions`, 'POST', { schema: { ...schema, properties: { age: { type: 'number' } } }, expectedVersion: 1 })).status).toBe(201);
    expect((await request(a!, `/api/anamneses/${anamnesis.id}/versions`, 'POST', { schema, expectedVersion: 1 })).status).toBe(409);
  });

  it('lets the professional write anamnesis forms, and nothing else in the catalogue, only in their own clinic', async () => {
    const [a, b] = tenantIds;
    const professional = await addIntegrationMember(app, a!, 'professional');
    const reception = await addIntegrationMember(app, a!, 'reception');
    const outsider = await addIntegrationMember(app, b!, 'professional');
    const as = (member: { headers: Record<string, string> }, path: string, method = 'GET', body?: unknown) =>
      app.request(path, { method, headers: member.headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const denied = async (response: Response) => {
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ code: 'CLINIC_PERMISSION_REQUIRED' });
    };
    const titles = async () => (await (await request(a!, '/api/anamneses')).json() as any[]).map((form) => form.title);
    const edited = { type: 'object', properties: { age: { type: 'number' } } };

    const created = await as(professional, '/api/anamneses', 'POST', { title: 'Professional form', schema, procedureIds: [] });
    expect(created.status).toBe(201);
    const form = await created.json() as any;
    const patched = await as(professional, `/api/anamneses/${form.id}`, 'PATCH', { title: 'Professional form v2', validityMonths: 6 });
    expect(patched.status).toBe(200);
    expect(await patched.json()).toMatchObject({ title: 'Professional form v2', validityMonths: 6 });
    expect((await as(professional, `/api/anamneses/${form.id}/versions`, 'POST', { schema: edited, expectedVersion: 1 })).status).toBe(201);
    const restored = await as(professional, `/api/anamneses/${form.id}/versions`, 'POST', { restoreVersion: 1 });
    expect(restored.status).toBe(201);
    expect(await restored.json()).toMatchObject({ version: 3, origin: 'restored', schema });

    await denied(await as(reception, '/api/anamneses', 'POST', { title: 'Reception form', schema }));
    await denied(await as(reception, `/api/anamneses/${form.id}`, 'PATCH', { active: false }));
    await denied(await as(reception, `/api/anamneses/${form.id}/versions`, 'POST', { schema: edited }));

    // Desativar ou reativar muda o que a clínica exige: é do administrador. Repetir o valor atual não muda nada.
    const stored = async () => (await getDatabase().select({ title: anamneses.title, active: anamneses.active }).from(anamneses).where(eq(anamneses.id, form.id)))[0];
    const patch = (body: unknown) => as(professional, `/api/anamneses/${form.id}`, 'PATCH', body);
    await denied(await patch({ title: 'Not saved', active: false }));
    expect(await stored()).toEqual({ title: 'Professional form v2', active: true });
    expect((await patch({ active: true })).status).toBe(200);
    expect((await request(a!, `/api/anamneses/${form.id}`, 'PATCH', { active: false })).status).toBe(200);
    await denied(await patch({ title: 'Not saved', active: true }));
    expect(await stored()).toEqual({ title: 'Professional form v2', active: false });
    expect((await patch({ title: 'Professional form v3', active: false })).status).toBe(200);
    expect(await stored()).toEqual({ title: 'Professional form v3', active: false });
    expect((await request(a!, `/api/anamneses/${form.id}`, 'PATCH', { active: true })).status).toBe(200);

    // Escolher quais procedimentos exigem o formulário continua com o administrador, inclusive na criação.
    const procedure = await (await request(a!, '/api/procedures', 'POST', { name: 'Permission procedure', durationMinutes: 30, priceCents: 100, sessionSchema: schema })).json() as any;
    await denied(await as(professional, '/api/anamneses', 'POST', { title: 'Linked form', schema, procedureIds: [procedure.id] }));
    await denied(await as(professional, `/api/procedures/${procedure.id}/anamneses`, 'PUT', { anamnesisIds: [form.id] }));
    await denied(await as(professional, '/api/procedures', 'POST', { name: 'No', durationMinutes: 30, priceCents: 1 }));
    await denied(await as(professional, `/api/procedures/${procedure.id}`, 'PUT', { priceCents: 1 }));
    await denied(await as(professional, '/api/combos', 'POST', {}));
    await denied(await as(professional, '/api/plans', 'POST', {}));
    await denied(await as(professional, '/api/events', 'POST', {}));
    await denied(await as(professional, '/api/contracts', 'POST', { title: 'No', kind: 'standard' }));

    // Profissional de outra clínica não enxerga nem altera o formulário.
    expect(await (await as(outsider, '/api/anamneses')).json()).toEqual([]);
    expect((await as(outsider, `/api/anamneses/${form.id}`, 'PATCH', { title: 'Taken', active: false })).status).toBe(404);
    expect((await as(outsider, `/api/anamneses/${form.id}/versions`, 'POST', { schema: edited })).status).toBe(404);

    expect(await titles()).toContain('Professional form v3');
    expect(await titles()).not.toContain('Linked form');
    expect(await titles()).not.toContain('Reception form');
  });

  it('records the history of an anamnesis form, only for what really changed and only in its clinic', async () => {
    const [a, b] = tenantIds;
    const professional = await addIntegrationMember(app, a!, 'professional', 'Paula Profissional');
    const reception = await addIntegrationMember(app, a!, 'reception');
    const as = (member: { headers: Record<string, string> }, path: string, method = 'GET', body?: unknown) =>
      app.request(path, { method, headers: member.headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const first = { type: 'object', properties: { pain: { type: 'string', title: 'Sente dor?' }, age: { type: 'number' } } };
    const second = { type: 'object', properties: { pain: { type: 'string', title: 'Toma anticoagulante?' } } };
    const created = await request(a!, '/api/anamneses', 'POST', { title: 'Histórico', description: 'Antes', schema: first });
    const form = await created.json() as any;
    const history = async () => {
      const response = await request(a!, `/api/anamneses/${form.id}/history`);
      expect(response.status).toBe(200);
      return ((await response.json()) as any).entries as Array<{ id: string; at: string; actor: string | null; action: string; changes: string[]; version: number | null }>;
    };
    /** Só o que o pedido acrescentou. */
    const adds = async (path: string, method: string, body: unknown) => {
      const before = new Set((await history()).map((entry) => entry.id));
      expect((await request(a!, path, method, body)).status).toBeLessThan(300);
      return (await history()).filter((entry) => !before.has(entry.id)).map(({ action, changes, version }) => ({ action, changes, version }));
    };
    const patch = (body: unknown) => adds(`/api/anamneses/${form.id}`, 'PATCH', body);
    const version = (body: unknown) => adds(`/api/anamneses/${form.id}/versions`, 'POST', body);

    expect(await history()).toEqual([{ id: expect.any(String), at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T.*Z$/), actor: 'Integration Administrator', action: 'created', changes: [], version: 1 }]);

    // A tela manda os três campos sempre: o que não mudou não entra.
    expect(await patch({ title: 'Histórico', description: 'Antes', validityMonths: 12 })).toEqual([]);
    expect(await patch({ title: ' Histórico ', description: 'Antes' })).toEqual([]);
    expect(await patch({ title: 'Histórico novo', description: 'Antes', validityMonths: 6 })).toEqual([{ action: 'updated', changes: ['title', 'validity'], version: null }]);
    expect(await patch({ description: '' })).toEqual([{ action: 'updated', changes: ['description'], version: null }]);

    expect(await version({ schema: second })).toEqual([{ action: 'version', changes: ['questions'], version: 2 }]);
    // Salvar as mesmas perguntas, em outra ordem de chaves, não muda nada.
    expect(await version({ schema: { properties: { pain: { title: 'Toma anticoagulante?', type: 'string' } }, type: 'object' } })).toEqual([]);
    expect(await version({ restoreVersion: 1 })).toEqual([{ action: 'restored', changes: ['questions'], version: 4 }]);
    expect(await version({ restoreVersion: 4 })).toEqual([]);

    expect(await patch({ active: false })).toEqual([{ action: 'deactivated', changes: [], version: null }]);
    expect(await patch({ active: false })).toEqual([]);
    expect(await patch({ active: true })).toEqual([{ action: 'reactivated', changes: [], version: null }]);
    expect((await patch({ title: 'Histórico final', active: false })).map((entry) => entry.action).sort()).toEqual(['deactivated', 'updated']);

    // Mais novos primeiro, e o desativado continua com histórico.
    const entries = await history();
    expect(entries.map((entry) => entry.at)).toEqual(entries.map((entry) => entry.at).sort().reverse());
    expect(entries.at(-1)!.action).toBe('created');
    // Na auditoria vão só os campos e a versão: nada do texto das perguntas nem do formulário.
    const stored = await getDatabase().select().from(clinicAuditLog).where(eq(clinicAuditLog.targetId, form.id));
    expect(stored).toHaveLength(entries.length);
    expect([...new Set(stored.map((row) => row.action))].sort()).toEqual(['anamnesis.create', 'anamnesis.deactivate', 'anamnesis.reactivate', 'anamnesis.restore', 'anamnesis.update', 'anamnesis.version']);
    expect([...new Set(stored.map((row) => row.targetType))]).toEqual(['anamnesis']);
    for (const row of stored) expect(Object.keys(row.detail as object).sort()).toEqual(['changes', 'version']);
    expect(JSON.stringify(stored.map((row) => row.detail))).not.toMatch(/anticoagulante|dor|Histórico|Antes/);

    // Quem atende escreve e lê; recepção e outra clínica, não.
    expect((await as(professional, `/api/anamneses/${form.id}`, 'PATCH', { validityMonths: 24 })).status).toBe(200);
    const seen = await as(professional, `/api/anamneses/${form.id}/history`);
    expect(seen.status).toBe(200);
    expect(((await seen.json()) as any).entries[0]).toMatchObject({ actor: 'Paula Profissional', action: 'updated', changes: ['validity'] });
    expect((await as(reception, `/api/anamneses/${form.id}/history`)).status).toBe(403);
    for (const id of [form.id, crypto.randomUUID(), 'nao-e-um-id']) expect((await request(b!, `/api/anamneses/${id}/history`)).status).toBe(404);
    expect((await request(b!, `/api/anamneses/${form.id}`, 'PATCH', { title: 'Invasão' })).status).toBe(404);
    expect((await request(b!, `/api/anamneses/${form.id}/versions`, 'POST', { schema: second })).status).toBe(404);
    expect(await getDatabase().select().from(clinicAuditLog).where(eq(clinicAuditLog.tenantId, b!))).toEqual([]);

    // No máximo 100.
    await getDatabase().insert(clinicAuditLog).values(Array.from({ length: 100 }, () => ({ tenantId: a!, actorUserId: null, action: 'anamnesis.update', targetType: 'anamnesis', targetId: form.id as string, detail: { changes: ['title'], version: null }, createdAt: new Date('2020-01-01T00:00:00Z') })));
    const capped = await history();
    expect(capped).toHaveLength(100);
    expect(capped[0]).toMatchObject({ actor: 'Paula Profissional' });
    expect(capped.at(-1)).toMatchObject({ actor: null, at: '2020-01-01T00:00:00.000Z' });
  });

  it('writes the history in the same transaction as the change', async () => {
    const [a] = tenantIds;
    const form = await (await request(a!, '/api/anamneses', 'POST', { title: 'Atômico', schema })).json() as any;
    const db = getDatabase();
    await db.execute(sql.raw(`create or replace function clinicare_test_refuse_audit() returns trigger language plpgsql as $$ begin raise exception 'sem auditoria'; end $$`));
    await db.execute(sql.raw(`create trigger clinicare_test_refuse_audit before insert on clinic_audit_log for each row when (new.tenant_id = '${a}'::uuid) execute function clinicare_test_refuse_audit()`));
    try {
      expect((await request(a!, '/api/anamneses', 'POST', { title: 'Sem registro', schema })).status).toBeGreaterThanOrEqual(400);
      expect((await request(a!, `/api/anamneses/${form.id}`, 'PATCH', { title: 'Outro', active: false })).status).toBeGreaterThanOrEqual(400);
      expect((await request(a!, `/api/anamneses/${form.id}/versions`, 'POST', { schema: { type: 'object', properties: { age: { type: 'number' } } } })).status).toBeGreaterThanOrEqual(400);
    } finally {
      await db.execute(sql.raw('drop trigger clinicare_test_refuse_audit on clinic_audit_log'));
      await db.execute(sql.raw('drop function clinicare_test_refuse_audit()'));
    }
    expect(await db.select().from(anamneses).where(eq(anamneses.title, 'Sem registro'))).toEqual([]);
    expect((await db.select().from(anamneses).where(eq(anamneses.id, form.id)))[0]).toMatchObject({ title: 'Atômico', active: true, currentVersion: 1 });
    expect(await db.select().from(anamnesisVersions).where(eq(anamnesisVersions.anamnesisId, form.id))).toHaveLength(1);
  });

  it('supports plans containing combos with combo-kind contracts', async () => {
    const [a] = tenantIds;
    const procedure = await (await request(a!, '/api/procedures', 'POST', { name: 'Plan combo procedure', durationMinutes: 45, priceCents: 800, sessionSchema: schema })).json() as any;
    const combo = await (await request(a!, '/api/combos', 'POST', { name: 'Plan combo', priceCents: 1500, items: [{ procedureId: procedure.id, sessions: 2 }] })).json() as any;
    const comboContract = await (await request(a!, '/api/contracts', 'POST', { title: 'Combo contract', kind: 'combo', comboId: combo.id })).json() as any;
    const planResponse = await request(a!, '/api/plans', 'POST', {
      name: 'Plan with combo', priceCents: 3000,
      items: [
        { offerType: 'procedure', offerId: procedure.id, sessions: 1 },
        { offerType: 'combo', offerId: combo.id },
      ],
      contractIds: [comboContract.id],
    });
    expect(planResponse.status).toBe(201);
    const plan = await planResponse.json() as any;
    expect(plan.items).toHaveLength(2);
    const comboItem = plan.items.find((item: any) => item.offerType === 'combo');
    expect(comboItem.offerId).toBe(combo.id);
    expect(comboItem.comboName).toBe('Plan combo');
    expect(comboItem.items).toHaveLength(1);
    expect(comboItem.items[0].sessions).toBe(2);
    expect((await request(a!, '/api/plans', 'POST', { name: 'Unknown combo plan', priceCents: 100, items: [{ offerType: 'combo', offerId: crypto.randomUUID() }], contractIds: [comboContract.id] })).status).toBe(400);
  });

  it('validates combo plan items: inactive, other tenant, duplicates, unrelated combo contract, base sessions, edits and legacy rows', async () => {
    const [a, b] = tenantIds;
    const standard = await (await request(a!, '/api/contracts', 'POST', { title: 'Std', kind: 'standard' })).json() as any;
    const procedure = await (await request(a!, '/api/procedures', 'POST', { name: 'Neg procedure', durationMinutes: 30, priceCents: 100, baseSessions: 3, sessionSchema: schema })).json() as any;
    const combo = await (await request(a!, '/api/combos', 'POST', { name: 'Neg combo', priceCents: 500, items: [{ procedureId: procedure.id, sessions: 3 }] })).json() as any;
    const otherCombo = await (await request(a!, '/api/combos', 'POST', { name: 'Other combo', priceCents: 500, items: [{ procedureId: procedure.id, sessions: 3 }] })).json() as any;
    const otherComboContract = await (await request(a!, '/api/contracts', 'POST', { title: 'Other combo contract', kind: 'combo', comboId: otherCombo.id })).json() as any;
    const foreignProcedure = await (await request(b!, '/api/procedures', 'POST', { name: 'Foreign procedure', durationMinutes: 30, priceCents: 100, sessionSchema: schema })).json() as any;
    const foreignCombo = await (await request(b!, '/api/combos', 'POST', { name: 'Foreign combo', priceCents: 100, items: [{ procedureId: foreignProcedure.id, sessions: 1 }] })).json() as any;
    const plan = (items: unknown[], contractIds = [standard.id]) => request(a!, '/api/plans', 'POST', { name: 'Neg plan', priceCents: 100, items, contractIds });
    expect((await plan([{ offerType: 'combo', offerId: foreignCombo.id }])).status).toBe(400);
    expect((await plan([{ offerType: 'combo', offerId: combo.id }, { offerType: 'combo', offerId: combo.id }])).status).toBe(400);
    expect((await plan([{ offerType: 'procedure', offerId: procedure.id, sessions: 3 }, { offerType: 'procedure', offerId: procedure.id, sessions: 3 }])).status).toBe(400);
    expect((await plan([{ offerType: 'procedure', offerId: procedure.id, sessions: 1 }])).status).toBe(400);
    expect((await plan([{ offerType: 'combo', offerId: combo.id }], [otherComboContract.id])).status).toBe(400);
    expect((await request(a!, `/api/combos/${combo.id}`, 'PUT', { name: 'Neg combo', priceCents: 500, active: false, items: [{ procedureId: procedure.id, sessions: 3 }] })).status).toBe(200);
    expect((await plan([{ offerType: 'combo', offerId: combo.id }])).status).toBe(400);
    expect((await request(a!, `/api/combos/${combo.id}`, 'PUT', { name: 'Neg combo', priceCents: 500, active: true, items: [{ procedureId: procedure.id, sessions: 3 }] })).status).toBe(200);
    const created = await (await plan([{ offerType: 'procedure', offerId: procedure.id, sessions: 3 }, { offerType: 'combo', offerId: combo.id, sessions: 99 }])).json() as any;
    expect(created.items.map((item: any) => item.offerType).sort()).toEqual(['combo', 'procedure']);
    expect(created.items.find((item: any) => item.offerType === 'combo').items[0].sessions).toBe(3);
    const edited = await request(a!, `/api/plans/${created.id}`, 'PUT', { priceCents: 100, items: [{ offerType: 'combo', offerId: combo.id }], contractIds: [standard.id] });
    expect(edited.status).toBe(200);
    const editedBody = await edited.json() as any;
    expect(editedBody.items).toHaveLength(1);
    expect(editedBody.versions[0].version).toBe(2);
  });

  it('rejects invalid combo validity ranges before creation', async () => {
    const [a] = tenantIds;
    const procedure = await (await request(a!, '/api/procedures', 'POST', { name: 'Validity procedure', durationMinutes: 30, priceCents: 100, sessionSchema: schema })).json() as any;
    const response = await request(a!, '/api/combos', 'POST', { name: 'Invalid validity combo', priceCents: 100, validFrom: '2026-02-01T00:00:00.000Z', validUntil: '2026-01-01T00:00:00.000Z', items: [{ procedureId: procedure.id, sessions: 1 }] });
    expect(response.status).toBe(400);
  });

  it('keeps versions immutable, supports restore, isolates tenants, and rejects invalid tenant', async () => {
    const [a, b] = tenantIds;
    const p = await (await request(a!, '/api/procedures', 'POST', { name: 'Immutable procedure', durationMinutes: 30, priceCents: 100, sessionSchema: schema })).json() as any;
    await request(a!, `/api/procedures/${p.id}`, 'PUT', { sessionSchema: { ...schema, properties: { x: { type: 'boolean' } } }, expectedVersion: 1 });
    const stale = await request(a!, `/api/procedures/${p.id}`, 'PUT', { sessionSchema: schema, expectedVersion: 1 }); expect(stale.status).toBe(409);
    expect((await request(b!, `/api/procedures/${p.id}`, 'PUT', { sessionSchema: schema, expectedVersion: 2 })).status).toBe(404);
    // Não existe GET por id: caminho sem permissão declarada é negado (ADR 0011).
    expect((await request(a!, `/api/procedures/${p.id}`)).status).toBe(403);
    expect((await app.request('/api/procedures', { headers: { 'x-tenant-id': '00000000-0000-0000-0000-000000000099' } })).status).toBe(401);
    const c = await (await request(a!, '/api/contracts', 'POST', { title: 'Restore contract', kind: 'standard' })).json() as any;
    expect(c.versions).toHaveLength(0);
    const patch = await request(a!, `/api/contracts/${c.id}`, 'PATCH', { title: 'Restore contract renomeado' });
    expect(patch.status).toBe(200); expect((await patch.json()).title).toBe('Restore contract renomeado');
    expect((await request(a!, `/api/contracts/${c.id}/versions`, 'POST', { content: 'two' })).status).toBe(410);
    expect((await request(a!, `/api/contracts/${c.id}`, 'PATCH', { content: 'two' })).status).toBe(410);
  });

  it('enforces tenant composite links and plan contract requirement', async () => {
    const [a, b] = tenantIds;
    const p = await (await request(a!, '/api/procedures', 'POST', { name: 'Constraint procedure', durationMinutes: 30, priceCents: 100, sessionSchema: schema })).json() as any;
    const other = await (await request(b!, '/api/procedures', 'POST', { name: 'Other procedure', durationMinutes: 30, priceCents: 100, sessionSchema: schema })).json() as any;
    expect((await request(a!, '/api/anamneses', 'POST', { title: 'Cross tenant form', schema, procedureIds: [other.id] })).status).toBe(400);
    expect((await request(a!, '/api/plans', 'POST', { name: 'No contract', priceCents: 100, items: [{ offerType: 'procedure', offerId: p.id, sessions: 1 }], contractIds: [] })).status).toBe(400);
  });
});
