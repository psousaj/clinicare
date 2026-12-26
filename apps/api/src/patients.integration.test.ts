import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { and, eq, inArray } from 'drizzle-orm';
import {
  closeDatabase,
  connectPostgresDatabase,
  getDatabase,
  migrateDatabase,
  patientPendingOperations,
  patients,
  tenants,
} from '@clinicare/db';
import { app } from './app';
import { assertSafeIntegrationDatabase, cleanupIntegrationClinics, integration, provisionIntegrationClinic, type IntegrationClinic } from './integration-support';
import { requireActivePatient } from './patients';

integration('patient API with PostgreSQL', () => {
  let clinics: IntegrationClinic[];
  const tenantIds = [crypto.randomUUID(), crypto.randomUUID()];
  const clinicIds = () => clinics.map((clinic) => clinic.tenantId);
  const headers = (clinic: IntegrationClinic) => clinic.headers();
  const post = (clinic: IntegrationClinic, body: unknown) => app.request('/api/patients', { method: 'POST', headers: headers(clinic), body: JSON.stringify(body) });
  const archive = (clinic: IntegrationClinic, id: string) => app.request(`/api/patients/${id}/archive`, { method: 'POST', headers: headers(clinic) });
  const put = (clinic: IntegrationClinic, id: string, body: unknown) => app.request(`/api/patients/${id}`, { method: 'PUT', headers: headers(clinic), body: JSON.stringify(body) });

  beforeAll(async () => {
    assertSafeIntegrationDatabase();
    process.env.DATA_ENCRYPTION_KEY ??= Buffer.alloc(32, 1).toString('base64');
    process.env.SEARCH_HMAC_KEY ??= Buffer.alloc(32, 2).toString('base64');
    await migrateDatabase();
    await connectPostgresDatabase();
    clinics = [await provisionIntegrationClinic(app, 'patients-a', tenantIds[0]!), await provisionIntegrationClinic(app, 'patients-b', tenantIds[1]!)];
  });

  afterAll(async () => {
    const database = getDatabase();
    await database.delete(patientPendingOperations).where(inArray(patientPendingOperations.tenantId, clinicIds()));
    await database.delete(patients).where(inArray(patients.tenantId, clinicIds()));
    await cleanupIntegrationClinics(clinicIds());
    await closeDatabase();
  });

  it('supports CRUD/search and reveals protected fields to the authenticated clinic session', async () => {
    const [clinic] = clinics;
    const created = await post(clinic!, { fullName: 'Ana Exemplo', email: 'ANA@example.com', phone: '+55 (11) 99999-0000', cpf: '123.456.789-01', notes: 'sensível' });
    expect(created.status).toBe(201);
    const createdPatient = await created.json() as Record<string, unknown>;
    expect(createdPatient).toMatchObject({ fullName: 'Ana Exemplo', email: 'ana@example.com', phone: '5511999990000', cpf: '12345678901', notes: 'sensível' });
    expect(JSON.stringify(createdPatient)).not.toContain('Ciphertext');

    const id = createdPatient.id as string;
    const detail = await app.request(`/api/patients/${id}`, { headers: headers(clinic!) });
    expect(detail.status).toBe(200);
    expect(await detail.json()).toMatchObject({ email: 'ana@example.com', phone: '5511999990000', cpf: '12345678901', notes: 'sensível' });

    const history = await app.request(`/api/patients/${id}/history`, { headers: headers(clinic!) });
    expect(history.status).toBe(200);
    expect((await history.json()).patient).toMatchObject({ email: 'ana@example.com', phone: '5511999990000', cpf: '12345678901', notes: 'sensível' });

    const search = await app.request('/api/patients?query=ana@example.com', { headers: headers(clinic!) });
    expect(search.status).toBe(200);
    expect(await search.json()).toHaveLength(1);

    const updated = await put(clinic!, id, { fullName: 'Ana Atualizada', phone: '5511888887777' });
    expect(updated.status).toBe(200);
    expect(await updated.json()).toMatchObject({ fullName: 'Ana Atualizada', phone: '5511888887777' });
    const updatedDetail = await app.request(`/api/patients/${id}`, { headers: headers(clinic!) });
    expect(await updatedDetail.json()).toMatchObject({ fullName: 'Ana Atualizada', email: 'ana@example.com', phone: '5511888887777' });
  });

  it('rejects active duplicate email, phone, and CPF per tenant', async () => {
    const clinic = clinics[0]!;
    for (const [field, value] of [['email', 'duplicate@example.com'], ['phone', '5511999991111'], ['cpf', '987.654.321-00']] as const) {
      expect((await post(clinic, { fullName: `Base ${field}`, [field]: value })).status).toBe(201);
      const duplicate = await post(clinic, { fullName: `Duplicate ${field}`, [field]: value });
      expect(duplicate.status).toBe(409);
    }
  });

  it('returns a validation error instead of 500 for malformed CPF', async () => {
    const response = await post(clinics[0]!, { fullName: 'CPF inválido', cpf: '123' });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: 'CPF deve conter exatamente 11 dígitos.' });
  });

  it('isolates tenants, validates tenant headers, and allows reuse after archiving', async () => {
    const [clinicA, clinicB] = clinics;
    const created = await post(clinicA!, { fullName: 'Isolated', email: 'reuse@example.com', phone: '5511999992222', cpf: '111.222.333-44' });
    const id = (await created.json() as { id: string }).id;
    expect((await app.request(`/api/patients/${id}`, { headers: headers(clinicB!) })).status).toBe(404);
    expect((await app.request('/api/patients', { headers: { ...headers(clinicA!), 'x-tenant-id': 'not-a-uuid' } })).status).toBe(200);

    expect((await archive(clinicA!, id)).status).toBe(200);
    expect(await (await app.request(`/api/patients/${id}`, { headers: headers(clinicA!) })).json()).toMatchObject({ active: false });
    const edit = await put(clinicA!, id, { fullName: 'Depois de arquivar' });
    expect(edit.status).toBe(409);
    expect(await edit.json()).toMatchObject({ code: 'PATIENT_ARCHIVED' });
    expect((await put(clinicB!, id, { fullName: 'De outra clínica' })).status).toBe(404);
    expect((await post(clinicA!, { fullName: 'Reused', email: 'REUSE@example.com', phone: '5511999992222', cpf: '11122233344' })).status).toBe(201);
    expect((await post(clinicB!, { fullName: 'Other tenant', email: 'reuse@example.com' })).status).toBe(201);
  });

  it('blocks archiving when a relational pending operation exists', async () => {
    const clinic = clinics[1]!;
    const created = await post(clinic, { fullName: 'Pending', email: 'pending@example.com' });
    const id = (await created.json() as { id: string }).id;
    const [pending] = await getDatabase().insert(patientPendingOperations).values({ tenantId: clinic.tenantId, patientId: id, kind: 'followup' }).returning();
    const blocked = await archive(clinic, id);
    expect(blocked.status).toBe(409);
    await getDatabase().update(patientPendingOperations).set({ resolvedAt: new Date() }).where(and(eq(patientPendingOperations.id, pending!.id), eq(patientPendingOperations.tenantId, clinic.tenantId)));
    expect((await archive(clinic, id)).status).toBe(200);
  });

  it('requireActivePatient locks the active patient and refuses missing, foreign and archived ones', async () => {
    const [clinic, other] = clinics;
    const database = getDatabase();
    const { id } = await (await post(clinic!, { fullName: 'Paciente Travado' })).json() as { id: string };
    const check = (tenantId: string, patientId: string) => database.transaction((tx) => requireActivePatient(tx, tenantId, patientId));

    for (const [tenantId, patientId] of [[clinic!.tenantId, crypto.randomUUID()], [clinic!.tenantId, 'nao-e-uuid'], [other!.tenantId, id]] as const) {
      await expect(check(tenantId, patientId)).rejects.toMatchObject({ status: 404 });
    }

    // Outra conexão não consegue a linha enquanto a transação que a conferiu estiver aberta, e consegue depois.
    const lockNow = () => database.transaction((tx) => tx.select({ id: patients.id }).from(patients).where(eq(patients.id, id)).for('update', { noWait: true }));
    await database.transaction(async (tx) => {
      expect(await requireActivePatient(tx, clinic!.tenantId, id)).toMatchObject({ id, fullName: 'Paciente Travado' });
      await expect(lockNow()).rejects.toMatchObject({ cause: { code: '55P03' } });
    });
    expect(await lockNow()).toHaveLength(1);

    await database.update(patients).set({ deletedAt: new Date() }).where(eq(patients.id, id));
    await expect(check(clinic!.tenantId, id)).rejects.toMatchObject({ status: 409, code: 'PATIENT_ARCHIVED' });
    await expect(check(other!.tenantId, id)).rejects.toMatchObject({ status: 404 });
  });
});
