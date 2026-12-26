import { afterAll, beforeAll, expect, it, spyOn } from 'bun:test';
import { ownsObjectKey } from './storage';
import { createHash, randomUUID } from 'node:crypto';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import {
  attendances, clinicSubscriptions, closeDatabase, documentCleanupJobs, getDatabase, migrateDatabase, patientAttachments, patients, procedures,
} from '@clinicare/db';
import { app } from './app';
import { retryDocumentCleanupJobs } from './clinical';
import {
  addIntegrationMember, assertSafeIntegrationDatabase, cleanupIntegrationClinics, grantIntegrationPlan, integration,
  provisionIntegrationClinic, type IntegrationClinic,
} from './integration-support';
import { ATTACHMENT_MAX_BYTES } from './patient-attachments';
import * as storageModule from './storage';
import { membersWithHistory } from './team-history';

type Headers_ = Record<string, string>;
type Member = Awaited<ReturnType<typeof addIntegrationMember>>;

const tenantIds: string[] = [];
const db = () => getDatabase();

const bytesOf = (...parts: Array<string | number[]>) => new Uint8Array(parts.flatMap((part) => (typeof part === 'string' ? [...new TextEncoder().encode(part)] : part)));
const FILES = {
  'application/pdf': bytesOf('%PDF-1.7\n% exame de sangue\n'),
  'image/jpeg': bytesOf([0xff, 0xd8, 0xff, 0xe0], 'foto do laudo', [0xff, 0xd9]),
  'image/png': bytesOf([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 'imagem'),
  'image/webp': bytesOf('RIFF', [4, 0, 0, 0], 'WEBPVP8 '),
} as const;
const HTML = bytesOf('<!doctype html><script>alert(1)</script>');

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

async function clinic(label: string) {
  const created = await provisionIntegrationClinic(app, `attach-${label}`);
  tenantIds.push(created.tenantId);
  await grantIntegrationPlan(created.tenantId, 'pro');
  return created;
}

const newPatient = async (own: IntegrationClinic, fullName: string) => (await ok(own.headers(), 'POST', '/api/patients', { fullName })).id as string;

async function newAttendance(tenantId: string, patientId: string) {
  const procedureId = randomUUID();
  await db().insert(procedures).values({ id: procedureId, tenantId, name: `Procedimento ${procedureId.slice(0, 8)}`, durationMinutes: 30, priceCents: 1000, sessionSchema: { type: 'object', properties: {} } });
  const [row] = await db().insert(attendances).values({ tenantId, patientId, procedureId, procedureName: 'Aplicação', schemaSnapshot: {} }).returning({ id: attendances.id });
  return row!.id;
}

const listPath = (patientId: string) => `/api/patients/${patientId}/attachments`;
const presignPath = (patientId: string) => `${listPath(patientId)}/presign`;
const filePath = (id: string) => `/api/patient-attachments/${id}/file`;
const itemPath = (id: string) => `/api/patient-attachments/${id}`;
const meta = (uploadToken: string, extra: Record<string, unknown> = {}) => ({ uploadToken, title: 'Hemograma completo', category: 'exam', ...extra });
const storedRows = (patientId: string) => db().select().from(patientAttachments).where(eq(patientAttachments.patientId, patientId)).orderBy(asc(patientAttachments.createdAt));
const jobsOf = (tenantId: string) => db().select().from(documentCleanupJobs).where(eq(documentCleanupJobs.tenantId, tenantId));
const jobsFor = async (tenantId: string, objectKey: string) => (await jobsOf(tenantId)).filter((job) => (job.objectKeys as string[]).includes(objectKey));
/** A chave inteira da URL assinada: o primeiro segmento é o bucket. */
const keyOf = (url: string) => decodeURIComponent(new URL(url).pathname).split('/').slice(2).join('/');
const exists = (key: string) => storageModule.headObject(key).then(() => true, () => false);
const put = async (url: string, bytes: Uint8Array, contentType: string) => {
  const response = await fetch(url, { method: 'PUT', headers: { 'content-type': contentType }, body: bytes as Uint8Array<ArrayBuffer> });
  expect(response.status).toBe(200);
};

/** Presign e envio direto; falta finalizar. `sent` é o que de fato chega ao storage. */
async function upload(headers: Headers_, patientId: string, contentType: keyof typeof FILES = 'application/pdf', sent: Uint8Array = FILES[contentType], size = sent.byteLength) {
  const presigned = await ok(headers, 'POST', presignPath(patientId), { contentType, size }, 200);
  await put(presigned.uploadUrl, sent, contentType);
  return { token: presigned.uploadToken as string, url: presigned.uploadUrl as string, key: keyOf(presigned.uploadUrl) };
}

async function attach(headers: Headers_, patientId: string, extra: Record<string, unknown> = {}, contentType: keyof typeof FILES = 'application/pdf') {
  const sent = await upload(headers, patientId, contentType);
  return ok(headers, 'POST', listPath(patientId), meta(sent.token, extra));
}

integration('Anexos e exames com PostgreSQL e storage', () => {
  let admin: IntegrationClinic, other: IntegrationClinic;
  let professional: Member, reception: Member;

  beforeAll(async () => {
    assertSafeIntegrationDatabase();
    await migrateDatabase();
    admin = await clinic('a');
    other = await clinic('b');
    professional = await addIntegrationMember(app, admin.tenantId, 'professional', 'Autora do Anexo');
    reception = await addIntegrationMember(app, admin.tenantId, 'reception', 'Recepção da Clínica');
  }, 60_000);

  afterAll(async () => {
    if (tenantIds.length) {
      const rows = await db().select().from(patientAttachments).where(inArray(patientAttachments.tenantId, tenantIds));
      for (const row of rows) await storageModule.deleteObject(row.objectKey).catch(() => undefined);
      for (const table of [patientAttachments, attendances, procedures, patients]) await db().delete(table).where(inArray(table.tenantId, tenantIds));
      await cleanupIntegrationClinics(tenantIds);
    }
    await closeDatabase();
  }, 60_000);

  it('envia, confere, grava cifrado e devolve uma URL curta com nome neutro', async () => {
    const patient = await newPatient(admin, 'Ana Anexo');
    const attendanceId = await newAttendance(admin.tenantId, patient);
    const sent = await upload(professional.headers, patient);
    const created = await ok(professional.headers, 'POST', listPath(patient), meta(sent.token, {
      title: '  Hemograma da Ana  ', documentDate: '2026-05-10', attendanceId, fileName: 'C:\\exames\\hemograma ana.pdf',
    }));

    expect(created).toEqual({
      id: expect.any(String), patientId: patient, attendanceId, title: 'Hemograma da Ana', fileName: 'hemograma ana.pdf', category: 'exam',
      documentDate: '2026-05-10', contentType: 'application/pdf', size: FILES['application/pdf'].byteLength,
      uploadedBy: { id: professional.userId, name: 'Autora do Anexo' }, createdAt: expect.any(String), deleted: null,
    });
    const listed = await call(professional.headers, 'GET', listPath(patient));
    expect(listed.body).toEqual([created]);
    expect(listed.cache).toBe('no-store');

    const [row] = await storedRows(patient);
    expect(JSON.stringify(row)).not.toContain('Hemograma');
    expect(JSON.stringify(row)).not.toContain('hemograma');
    expect(row!.contentHash).toBe(createHash('sha256').update(FILES['application/pdf']).digest('hex'));
    // O objeto guardado não é o do envio: a URL de envio, ainda válida, não troca o que foi conferido.
    expect(row!.objectKey).not.toBe(sent.key);
    for (const key of [sent.key, row!.objectKey]) expect(ownsObjectKey({ tenantId: row!.tenantId, patientId: patient, kind: 'anexos' }, key)).toBe(true);
    expect(await exists(sent.key)).toBe(false);
    await put(sent.url, HTML, 'application/pdf');
    await storageModule.deleteObject(sent.key);

    const file = await ok(professional.headers, 'GET', filePath(created.id));
    expect(file).toEqual({ url: expect.any(String), expiresInSeconds: 300 });
    const url = new URL(file.url);
    expect(url.searchParams.get('X-Amz-Expires')).toBe('300');
    expect(file.url.toLowerCase()).not.toContain('hemograma');
    const download = await fetch(file.url);
    expect(download.status).toBe(200);
    expect(download.headers.get('content-type')).toBe('application/pdf');
    expect(download.headers.get('content-disposition')).toBe('inline; filename="exame-2026-05-10.pdf"');
    expect(new Uint8Array(await download.arrayBuffer())).toEqual(FILES['application/pdf']);
    // Na fila só fica o envio provisório, já apagado; a reserva do definitivo saiu.
    expect(await jobsFor(admin.tenantId, row!.objectKey)).toEqual([]);
    expect(await jobsFor(admin.tenantId, sent.key)).toMatchObject([{ status: 'completed' }]);
  });

  it('aceita os quatro tipos e lista do mais novo para o mais antigo', async () => {
    const patient = await newPatient(admin, 'Tina Tipos');
    const ids: string[] = [];
    for (const contentType of Object.keys(FILES) as Array<keyof typeof FILES>) {
      const created = await attach(professional.headers, patient, { category: 'other' }, contentType);
      expect(created).toMatchObject({ contentType, fileName: null, documentDate: null, attendanceId: null });
      ids.unshift(created.id);
    }
    expect((await ok(professional.headers, 'GET', listPath(patient))).map((row: any) => row.id)).toEqual(ids);
  });

  it('recusa e apaga o arquivo que não é o declarado', async () => {
    const patient = await newPatient(admin, 'Hilda Html');
    const png = FILES['image/png'];
    const cases: Array<[string, keyof typeof FILES, Uint8Array, number]> = [
      ['HTML renomeado para .pdf', 'application/pdf', HTML, HTML.byteLength],
      ['PNG declarado como JPEG', 'image/jpeg', png, png.byteLength],
      ['maior que o informado', 'application/pdf', FILES['application/pdf'], FILES['application/pdf'].byteLength - 1],
      ['menor que o informado', 'application/pdf', FILES['application/pdf'], FILES['application/pdf'].byteLength + 1],
      ['acima do teto', 'application/pdf', new Uint8Array(ATTACHMENT_MAX_BYTES + 1), 100],
    ];
    for (const [label, contentType, sent, size] of cases) {
      const file = await upload(professional.headers, patient, contentType, sent, size);
      const refused = await call(professional.headers, 'POST', listPath(patient), meta(file.token, { fileName: 'exame.pdf' }));
      expect({ label, status: refused.status, code: refused.body.code }).toEqual({ label, status: 400, code: 'ATTACHMENT_INVALID' });
      expect({ label, kept: await exists(file.key) }).toEqual({ label, kept: false });
      // O token morre com o arquivo: mesmo mandando outro pela mesma URL, é preciso um envio novo.
      await put(file.url, FILES['application/pdf'], contentType);
      expect((await call(professional.headers, 'POST', listPath(patient), meta(file.token))).status).toBe(400);
      await storageModule.deleteObject(file.key);
    }
    expect(await storedRows(patient)).toEqual([]);

    for (const body of [null, {}, { contentType: 'text/html', size: 10 }, { contentType: 'application/pdf', size: 0 }, { contentType: 'application/pdf', size: 1.5 }, { contentType: 'application/pdf', size: ATTACHMENT_MAX_BYTES + 1 }, { contentType: 'toString', size: 10 }]) {
      expect(await call(professional.headers, 'POST', presignPath(patient), body)).toMatchObject({ status: 400, body: { code: 'ATTACHMENT_INVALID' } });
    }
  }, 60_000);

  it('valida os campos sem perder o envio, e não aceita token alheio', async () => {
    const patient = await newPatient(admin, 'Vilma Validação');
    const stranger = await newPatient(admin, 'Outra Pessoa');
    const strangerAttendance = await newAttendance(admin.tenantId, stranger);
    const presigned = await ok(professional.headers, 'POST', presignPath(patient), { contentType: 'application/pdf', size: FILES['application/pdf'].byteLength }, 200);
    const token = presigned.uploadToken as string;

    // Finalizar antes de o arquivo chegar não queima o envio.
    expect(await call(professional.headers, 'POST', listPath(patient), meta(token))).toMatchObject({ status: 400, body: { code: 'ATTACHMENT_INVALID' } });
    await put(presigned.uploadUrl, FILES['application/pdf'], 'application/pdf');

    const forged = `${Buffer.from(JSON.stringify({ tenantId: admin.tenantId, patientId: patient })).toString('base64url')}.${token.split('.')[1]}`;
    for (const body of [
      meta(token, { title: '  ' }), meta(token, { title: 'a'.repeat(201) }), meta(token, { category: 'exame' }), meta(token, { documentDate: '2026-02-30' }),
      meta(token, { documentDate: '10/05/2026' }), meta(token, { attendanceId: 'nao-e-uuid' }), meta(token, { attendanceId: randomUUID() }),
      meta(token, { attendanceId: strangerAttendance }), meta(token, { fileName: 7 }), meta(forged), meta(`${token}x`), meta('nada'), { title: 'x', category: 'exam' },
    ]) {
      expect({ sent: body, ...await call(professional.headers, 'POST', listPath(patient), body) }).toMatchObject({ status: 400 });
    }
    expect(await call(professional.headers, 'POST', listPath(stranger), meta(token))).toMatchObject({ status: 400, body: { code: 'ATTACHMENT_INVALID' } });
    await ok(professional.headers, 'POST', listPath(patient), meta(token));
  });

  it('o mesmo envio grava um anexo só', async () => {
    const patient = await newPatient(admin, 'Rosa Repetida');
    const first = await upload(professional.headers, patient);
    await ok(professional.headers, 'POST', listPath(patient), meta(first.token));
    expect(await call(professional.headers, 'POST', listPath(patient), meta(first.token))).toMatchObject({ status: 409, body: { code: 'ATTACHMENT_UPLOAD_USED' } });

    for (let round = 0; round < 3; round++) {
      const sent = await upload(professional.headers, patient);
      const results = await Promise.all([1, 2].map(() => call(professional.headers, 'POST', listPath(patient), meta(sent.token))));
      expect(results.map((result) => result.status).sort()).toEqual([201, 409]);
    }
    const rows = await storedRows(patient);
    expect(rows).toHaveLength(4);
    for (const row of rows) expect(await exists(row.objectKey)).toBe(true);
  });

  it('a finalização que perde a corrida não deixa objeto para trás', async () => {
    const own = await clinic('race');
    const patient = await newPatient(own, 'Corrida Limpa');
    const sent = await upload(own.headers(), patient);
    await Promise.all([1, 2].map(() => call(own.headers(), 'POST', listPath(patient), meta(sent.token))));
    const [row] = await storedRows(patient);
    const jobs = await jobsOf(own.tenantId);
    expect(jobs.filter((job) => job.status !== 'completed')).toEqual([]);
    for (const key of jobs.flatMap((job) => job.objectKeys as string[])) expect(await exists(key)).toBe(false);
    expect(await exists(row!.objectKey)).toBe(true);
  });

  it('o envio abandonado é apagado pela fila quando a reserva vence', async () => {
    const own = await clinic('abandoned');
    const patient = await newPatient(own, 'Abandonada');
    const sent = await upload(own.headers(), patient);
    expect(await jobsFor(own.tenantId, sent.key)).toMatchObject([{ status: 'reserved' }]);
    await retryDocumentCleanupJobs(own.tenantId);
    expect(await exists(sent.key)).toBe(true);
    await db().update(documentCleanupJobs).set({ reservationExpiresAt: new Date(Date.now() - 1_000) }).where(eq(documentCleanupJobs.tenantId, own.tenantId));
    await retryDocumentCleanupJobs(own.tenantId);
    expect(await exists(sent.key)).toBe(false);
    expect(await call(own.headers(), 'POST', listPath(patient), meta(sent.token))).toMatchObject({ status: 400, body: { code: 'ATTACHMENT_INVALID' } });
  });

  it('reserva do objeto perdida para a fila: o anexo não é gravado', async () => {
    const patient = await newPatient(admin, 'Reserva Perdida');
    const sent = await upload(professional.headers, patient);
    const send = storageModule.uploadObjectBytes;
    let objectKey = '';
    const spy = spyOn(storageModule, 'uploadObjectBytes').mockImplementationOnce(async (...args) => {
      objectKey = args[0];
      await send(...args);
      await db().update(documentCleanupJobs).set({ status: 'pending', reservationExpiresAt: null })
        .where(and(eq(documentCleanupJobs.tenantId, admin.tenantId), sql`${documentCleanupJobs.objectKeys} ? ${objectKey}`));
    });
    try {
      expect((await call(professional.headers, 'POST', listPath(patient), meta(sent.token))).status).toBe(400);
    } finally {
      spy.mockRestore();
    }
    expect(await storedRows(patient)).toEqual([]);
    expect(await exists(objectKey)).toBe(false);
  });

  it('excluir pede motivo, mantém o registro e apaga o objeto pela fila', async () => {
    const patient = await newPatient(admin, 'Elisa Exclusão');
    const created = await attach(professional.headers, patient);
    const [before] = await storedRows(patient);
    for (const body of [null, {}, { reason: '  ' }, { reason: 'a'.repeat(2001) }]) {
      expect(await call(professional.headers, 'DELETE', itemPath(created.id), body)).toMatchObject({ status: 400, body: { code: 'ATTACHMENT_INVALID' } });
    }
    const deleted = await ok(professional.headers, 'DELETE', itemPath(created.id), { reason: ' Paciente errado. ' });
    expect(deleted).toEqual({ ...created, deleted: { at: expect.any(String), by: { id: professional.userId, name: 'Autora do Anexo' }, reason: 'Paciente errado.' } });
    expect(await ok(professional.headers, 'GET', listPath(patient))).toEqual([deleted]);
    const [row] = await storedRows(patient);
    expect(row).toMatchObject({ objectKey: before!.objectKey, deletedByUserId: professional.userId });
    expect(JSON.stringify(row)).not.toContain('Paciente errado');
    expect(await jobsFor(admin.tenantId, row!.objectKey)).toMatchObject([{ status: 'completed' }]);
    expect(await exists(row!.objectKey)).toBe(false);
    expect((await call(professional.headers, 'GET', filePath(created.id))).status).toBe(404);
    expect(await call(admin.headers(), 'DELETE', itemPath(created.id), { reason: 'de novo' })).toMatchObject({ status: 409, body: { code: 'ATTACHMENT_DELETED' } });
    expect(await membersWithHistory(db(), admin.tenantId, [professional.userId])).toEqual(new Set([professional.userId]));
  });

  it('com o storage fora, a exclusão vale e a fila tenta de novo', async () => {
    const patient = await newPatient(admin, 'Fila Falha');
    const created = await attach(professional.headers, patient);
    const [row] = await storedRows(patient);
    const failing = spyOn(storageModule, 'deleteObject').mockRejectedValueOnce(new Error('storage fora'));
    try {
      await ok(professional.headers, 'DELETE', itemPath(created.id), { reason: 'duplicado' });
    } finally {
      failing.mockRestore();
    }
    expect(await jobsFor(admin.tenantId, row!.objectKey)).toMatchObject([{ status: 'failed' }]);
    expect(await exists(row!.objectKey)).toBe(true);
    await retryDocumentCleanupJobs(admin.tenantId);
    expect(await jobsFor(admin.tenantId, row!.objectKey)).toMatchObject([{ status: 'completed' }]);
    expect(await exists(row!.objectKey)).toBe(false);
  });

  it('a recepção recebe 403 e outra clínica 404', async () => {
    const patient = await newPatient(admin, 'Nina Negada');
    const created = await attach(professional.headers, patient);
    const pending = await upload(professional.headers, patient);
    const routes: Array<[string, string, unknown?]> = [
      ['GET', listPath(patient)], ['POST', presignPath(patient), { contentType: 'application/pdf', size: 10 }], ['POST', listPath(patient), meta(pending.token)],
      ['GET', filePath(created.id)], ['DELETE', itemPath(created.id), { reason: 'x' }],
    ];
    for (const [method, path, body] of routes) {
      expect({ path, ...await call(reception.headers, method, path, body) }).toMatchObject({ path, status: 403, body: { code: 'CLINIC_PERMISSION_REQUIRED' } });
      expect({ method, path, status: (await call(other.headers(), method, path, body)).status }).toEqual({ method, path, status: 404 });
    }
    // O envio de uma clínica não serve no paciente de outra.
    expect((await call(other.headers(), 'POST', listPath(await newPatient(other, 'Da Outra')), meta(pending.token))).status).toBe(400);
    for (const id of [randomUUID(), 'nao-e-uuid']) {
      expect((await call(admin.headers(), 'GET', listPath(id))).status).toBe(404);
      expect((await call(admin.headers(), 'GET', filePath(id))).status).toBe(404);
      expect((await call(admin.headers(), 'DELETE', itemPath(id), { reason: 'x' })).status).toBe(404);
    }
    expect(await storedRows(patient)).toMatchObject([{ deletedAt: null }]);
  });

  it('paciente arquivado não recebe escrita, e leitura e download continuam', async () => {
    const patient = await newPatient(admin, 'Aurora Arquivada');
    const created = await attach(professional.headers, patient);
    const pending = await upload(professional.headers, patient);
    await db().update(patients).set({ deletedAt: new Date() }).where(eq(patients.id, patient));
    const stored = await storedRows(patient);
    for (const [method, path, body] of [
      ['POST', presignPath(patient), { contentType: 'application/pdf', size: 10 }], ['POST', listPath(patient), meta(pending.token)], ['DELETE', itemPath(created.id), { reason: 'x' }],
    ] as const) {
      expect({ path, ...await call(admin.headers(), method, path, body) }).toMatchObject({ path, status: 409, body: { code: 'PATIENT_ARCHIVED' } });
    }
    expect(await storedRows(patient)).toEqual(stored);
    expect(await ok(admin.headers(), 'GET', listPath(patient))).toEqual([created]);
    await ok(admin.headers(), 'GET', filePath(created.id));
  });

  it('sem a funcionalidade no plano, lê, baixa e exclui o que existe, mas não envia', async () => {
    const own = await clinic('plan');
    const headers = own.headers();
    const patient = await newPatient(own, 'Paula Plano');
    const created = await attach(headers, patient);
    const pending = await upload(headers, patient);
    await db().delete(clinicSubscriptions).where(and(eq(clinicSubscriptions.tenantId, own.tenantId)));

    expect(await ok(headers, 'GET', listPath(patient))).toEqual([created]);
    const file = await ok(headers, 'GET', filePath(created.id));
    expect((await fetch(file.url)).status).toBe(200);
    for (const [method, path, body] of [
      ['POST', presignPath(patient), { contentType: 'application/pdf', size: 10 }], ['POST', listPath(patient), meta(pending.token)],
    ] as const) {
      expect({ path, ...await call(headers, method, path, body) }).toMatchObject({ path, status: 403, body: { code: 'SAAS_CAPABILITY_REQUIRED' } });
    }
    expect(await storedRows(patient)).toMatchObject([{ deletedAt: null }]);
    expect((await ok(headers, 'DELETE', itemPath(created.id), { reason: 'enviado por engano' })).deleted).toMatchObject({ reason: 'enviado por engano' });
    await storageModule.deleteObject(pending.key);
  });
});
