import { afterAll, beforeAll, expect, it } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { and, asc, eq, inArray } from 'drizzle-orm';
import {
  attendances, clinicalNotes, clinicSubscriptions, closeDatabase, getDatabase, migrateDatabase, patientProblems, patients, procedures,
} from '@clinicare/db';
import { app } from './app';
import { civilDateOf, civilDayStart, nextCivilDate } from './civil-date';
import { CLINICAL_TEXT_LIMIT } from './clinical-notes';
import {
  addIntegrationMember, assertSafeIntegrationDatabase, cleanupIntegrationClinics, grantIntegrationPlan, integration,
  provisionIntegrationClinic, type IntegrationClinic,
} from './integration-support';
import { membersWithHistory } from './team-history';

type Headers_ = Record<string, string>;
type Member = Awaited<ReturnType<typeof addIntegrationMember>>;

const tenantIds: string[] = [];
const db = () => getDatabase();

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
  const created = await provisionIntegrationClinic(app, `notes-${label}`);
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

const notesPath = (patientId: string) => `/api/patients/${patientId}/clinical-notes`;
const problemsPath = (patientId: string) => `/api/patients/${patientId}/problems`;
const voidPath = (noteId: string) => `/api/clinical-notes/${noteId}/void`;
const resolvePath = (problemId: string) => `/api/patient-problems/${problemId}/resolve`;
const note = (content: string, extra: Record<string, unknown> = {}) => ({ content, occurredAt: '2026-05-10T13:00:00.000Z', ...extra });
const storedNotes = (patientId: string) => db().select().from(clinicalNotes).where(eq(clinicalNotes.patientId, patientId)).orderBy(asc(clinicalNotes.createdAt));
const storedProblems = (patientId: string) => db().select().from(patientProblems).where(eq(patientProblems.patientId, patientId)).orderBy(asc(patientProblems.createdAt));
const meOf = async (headers: Headers_) => (await ok(headers, 'GET', '/api/auth/me')).user as { id: string; name: string };

integration('Evolução clínica e problemas com PostgreSQL', () => {
  let admin: IntegrationClinic, other: IntegrationClinic;
  let professional: Member, colleague: Member, reception: Member;

  beforeAll(async () => {
    assertSafeIntegrationDatabase();
    await migrateDatabase();
    admin = await clinic('a');
    other = await clinic('b');
    professional = await addIntegrationMember(app, admin.tenantId, 'professional', 'Autora da Evolução');
    colleague = await addIntegrationMember(app, admin.tenantId, 'professional', 'Colega da Clínica');
    reception = await addIntegrationMember(app, admin.tenantId, 'reception', 'Recepção da Clínica');
    await ok(professional.headers, 'PUT', '/api/auth/professional-profile', { registrationType: 'CREFITO', registrationNumber: '12345', registrationState: 'CE' }, 200);
  }, 60_000);

  afterAll(async () => {
    if (tenantIds.length) {
      for (const table of [clinicalNotes, patientProblems, attendances, procedures, patients]) {
        await db().delete(table).where(inArray(table.tenantId, tenantIds));
      }
      await cleanupIntegrationClinics(tenantIds);
    }
    await closeDatabase();
  }, 60_000);

  it('grava cifrado, devolve autor com registro e lista em ordem cronológica', async () => {
    const patient = await newPatient(admin, 'Cora Cronologia');
    const attendanceId = await newAttendance(admin.tenantId, patient);
    const later = await ok(professional.headers, 'POST', notesPath(patient), note('  Retorno sem queixas.\nSegunda linha <b>pura</b>  ', { occurredAt: '2026-05-12T10:00:00-03:00', attendanceId }));
    const earlier = await ok(admin.headers(), 'POST', notesPath(patient), note('Primeira avaliação.', { occurredAt: '2026-04-01T13:00:00Z' }));

    expect(later).toEqual({
      id: expect.any(String), patientId: patient, attendanceId, occurredAt: '2026-05-12T13:00:00.000Z',
      content: 'Retorno sem queixas.\nSegunda linha <b>pura</b>',
      author: { id: professional.userId, name: 'Autora da Evolução', registration: 'CREFITO 12345/CE' },
      createdAt: expect.any(String), replacesId: null, replacedById: null, voided: null,
    });
    expect(earlier.author).toMatchObject({ registration: null });
    const listed = await call(professional.headers, 'GET', notesPath(patient));
    expect(listed.body).toEqual([earlier, later]);
    expect(listed.cache).toBe('no-store');

    const rows = await storedNotes(patient);
    expect(JSON.stringify(rows)).not.toContain('Retorno');
    expect(JSON.stringify(rows)).not.toContain('Primeira');
    for (const row of rows) expect(row).toMatchObject({ contentCiphertext: expect.any(String), contentNonce: expect.any(String), contentKeyVersion: 1 });
  });

  it('recusa texto, data, atendimento e tipo inválidos sem gravar', async () => {
    const patient = await newPatient(admin, 'Vera Validação');
    const stranger = await newPatient(admin, 'Outra Pessoa');
    const strangerAttendance = await newAttendance(admin.tenantId, stranger);
    const tomorrow = civilDayStart(nextCivilDate(civilDateOf(new Date()))).toISOString();
    for (const body of [
      null, {}, note('   '), note('a'.repeat(CLINICAL_TEXT_LIMIT + 1)), { content: 'sem data' },
      note('x', { occurredAt: '2026-05-10' }), note('x', { occurredAt: '2026-02-30T10:00:00Z' }), note('x', { occurredAt: '2026-05-10T10:00:00' }),
      note('x', { occurredAt: tomorrow }), note('x', { attendanceId: 'nao-e-uuid' }), note('x', { attendanceId: randomUUID() }),
      note('x', { attendanceId: strangerAttendance }), note('x', { replacesId: 'nao-e-uuid' }),
    ]) {
      expect({ sent: body, ...await call(professional.headers, 'POST', notesPath(patient), body) }).toMatchObject({ sent: body, status: 400, body: { code: 'CLINICAL_NOTE_INVALID' } });
    }
    expect(await call(professional.headers, 'POST', notesPath(patient), note('x', { replacesId: randomUUID() }))).toMatchObject({ status: 404 });
    for (const body of [null, {}, { kind: 'alergia', content: 'x' }, { kind: 'allergy', content: ' ' }, { kind: 'allergy', content: 'a'.repeat(CLINICAL_TEXT_LIMIT + 1) }]) {
      expect(await call(professional.headers, 'POST', problemsPath(patient), body)).toMatchObject({ status: 400, body: { code: 'PATIENT_PROBLEM_INVALID' } });
    }
    expect(await storedNotes(patient)).toEqual([]);
    expect(await storedProblems(patient)).toEqual([]);
    // O limite em si e o instante de agora passam.
    await ok(professional.headers, 'POST', notesPath(patient), note('a'.repeat(CLINICAL_TEXT_LIMIT), { occurredAt: new Date().toISOString() }));
  });

  it('retifica e anula sem tocar no texto gravado, só o autor ou o admin', async () => {
    const patient = await newPatient(admin, 'Rita Retificação');
    const stranger = await newPatient(admin, 'Sem Relação');
    const original = await ok(professional.headers, 'POST', notesPath(patient), note('Aplicado no lado esquerdo.'));
    const [before] = await storedNotes(patient);

    expect(await call(colleague.headers, 'POST', notesPath(patient), note('Outra.', { replacesId: original.id })))
      .toMatchObject({ status: 403, body: { code: 'NOTE_AUTHOR_REQUIRED' } });
    expect(await call(colleague.headers, 'POST', voidPath(original.id), { reason: 'não é minha' }))
      .toMatchObject({ status: 403, body: { code: 'NOTE_AUTHOR_REQUIRED' } });
    // A retificação não muda de paciente.
    expect((await call(professional.headers, 'POST', notesPath(stranger), note('x', { replacesId: original.id }))).status).toBe(404);

    const fixed = await ok(professional.headers, 'POST', notesPath(patient), note('Aplicado no lado direito.', { replacesId: original.id }));
    expect(fixed).toMatchObject({ replacesId: original.id, replacedById: null, content: 'Aplicado no lado direito.' });
    expect(await call(professional.headers, 'POST', notesPath(patient), note('De novo.', { replacesId: original.id })))
      .toMatchObject({ status: 409, body: { code: 'NOTE_ALREADY_REPLACED' } });

    for (const body of [null, {}, { reason: '  ' }]) {
      expect(await call(professional.headers, 'POST', voidPath(fixed.id), body)).toMatchObject({ status: 400, body: { code: 'CLINICAL_NOTE_INVALID' } });
    }
    // O admin anula a de outra pessoa.
    const adminUser = await meOf(admin.headers());
    const annulled = await ok(admin.headers(), 'POST', voidPath(fixed.id), { reason: ' Paciente errado. ' }, 200);
    expect(annulled).toMatchObject({ id: fixed.id, content: 'Aplicado no lado direito.', voided: { at: expect.any(String), by: { id: adminUser.id, name: adminUser.name }, reason: 'Paciente errado.' } });
    expect(await call(professional.headers, 'POST', voidPath(fixed.id), { reason: 'outro motivo' })).toMatchObject({ status: 409, body: { code: 'NOTE_VOIDED' } });
    expect(await call(professional.headers, 'POST', notesPath(patient), note('x', { replacesId: fixed.id })))
      .toMatchObject({ status: 409, body: { code: 'NOTE_VOIDED' } });

    const listed = await ok(professional.headers, 'GET', notesPath(patient));
    expect(listed).toEqual([{ ...original, replacedById: fixed.id }, annulled]);
    const rows = await storedNotes(patient);
    expect(rows[0]).toEqual(before!);
    expect(JSON.stringify(rows)).not.toContain('Paciente errado');
    // Não há rota que altere uma evolução.
    for (const method of ['PUT', 'PATCH', 'DELETE']) {
      for (const path of [`/api/clinical-notes/${original.id}`, `${notesPath(patient)}/${original.id}`, notesPath(patient)]) {
        expect({ method, path, status: (await call(admin.headers(), method, path, note('alterado'))).status }).toEqual({ method, path, status: 403 });
      }
    }
    expect(await storedNotes(patient)).toEqual(rows);
    expect(await membersWithHistory(db(), admin.tenantId, [professional.userId, colleague.userId, adminUser.id]))
      .toEqual(new Set([professional.userId, adminUser.id]));
  });

  it('de duas retificações simultâneas, só uma vale', async () => {
    const patient = await newPatient(admin, 'Simone Simultânea');
    for (let round = 0; round < 5; round++) {
      const original = await ok(professional.headers, 'POST', notesPath(patient), note(`Original ${round}`));
      const results = await Promise.all([
        call(professional.headers, 'POST', notesPath(patient), note('Versão A', { replacesId: original.id })),
        call(admin.headers(), 'POST', notesPath(patient), note('Versão B', { replacesId: original.id })),
      ]);
      expect(results.map((result) => result.status).sort()).toEqual([201, 409]);
      expect(results.find((result) => result.status === 409)!.body.code).toBe('NOTE_ALREADY_REPLACED');
      expect(await db().select().from(clinicalNotes).where(eq(clinicalNotes.replacesId, original.id))).toHaveLength(1);
    }
  });

  it('cria e resolve problemas, cifrados e sem edição', async () => {
    const patient = await newPatient(admin, 'Alice Alergia');
    const allergy = await ok(professional.headers, 'POST', problemsPath(patient), { kind: 'allergy', content: ' Lidocaína ' });
    expect(allergy).toEqual({
      id: expect.any(String), patientId: patient, kind: 'allergy', content: 'Lidocaína',
      author: { id: professional.userId, name: 'Autora da Evolução', registration: 'CREFITO 12345/CE' },
      createdAt: expect.any(String), resolvedAt: null, resolvedBy: null,
    });
    for (const kind of ['problem', 'medication', 'observation']) await ok(professional.headers, 'POST', problemsPath(patient), { kind, content: `Registro ${kind}` });
    expect(JSON.stringify(await storedProblems(patient))).not.toContain('Lidoca');

    // Qualquer pessoa com dado clínico resolve, e repetir não troca quem resolveu.
    const resolved = await ok(colleague.headers, 'POST', resolvePath(allergy.id), undefined, 200);
    expect(resolved).toMatchObject({ id: allergy.id, content: 'Lidocaína', resolvedAt: expect.any(String), resolvedBy: { id: colleague.userId, name: 'Colega da Clínica' } });
    expect(await ok(admin.headers(), 'POST', resolvePath(allergy.id), undefined, 200)).toEqual(resolved);
    const listed = await ok(admin.headers(), 'GET', problemsPath(patient));
    expect(listed.map((row: any) => [row.kind, !!row.resolvedAt])).toEqual([['allergy', true], ['problem', false], ['medication', false], ['observation', false]]);
    for (const method of ['PUT', 'PATCH', 'DELETE']) expect((await call(admin.headers(), method, `/api/patient-problems/${allergy.id}`)).status).toBe(403);
    expect(await membersWithHistory(db(), admin.tenantId, [colleague.userId])).toEqual(new Set([colleague.userId]));
  });

  it('a recepção não alcança nada, nem pelas respostas que consome; outra clínica recebe 404', async () => {
    const patient = await newPatient(admin, 'Nina Negada');
    const created = await ok(professional.headers, 'POST', notesPath(patient), note('Texto reservado.'));
    const problem = await ok(professional.headers, 'POST', problemsPath(patient), { kind: 'allergy', content: 'Alerta reservado' });
    const routes: Array<[string, string, unknown?]> = [
      ['GET', notesPath(patient)], ['POST', notesPath(patient), note('x')], ['POST', voidPath(created.id), { reason: 'x' }],
      ['GET', problemsPath(patient)], ['POST', problemsPath(patient), { kind: 'allergy', content: 'x' }], ['POST', resolvePath(problem.id)],
    ];
    for (const [method, path, body] of routes) {
      expect({ path, ...await call(reception.headers, method, path, body) }).toMatchObject({ path, status: 403, body: { code: 'CLINIC_PERMISSION_REQUIRED' } });
      expect({ path, status: (await call(other.headers(), method, path, body)).status }).toEqual({ path, status: 404 });
    }
    for (const path of ['/api/patients', `/api/patients/${patient}`, '/api/appointments', '/api/followups', '/api/dashboard/today']) {
      const response = await call(reception.headers, 'GET', path);
      expect(response.status).toBe(200);
      expect(response.text).not.toContain('reservado');
    }
    expect((await call(other.headers(), 'POST', notesPath(await newPatient(other, 'Da Outra')), note('x', { replacesId: created.id }))).status).toBe(404);
    for (const id of [randomUUID(), 'nao-e-uuid']) {
      expect((await call(admin.headers(), 'GET', notesPath(id))).status).toBe(404);
      expect((await call(admin.headers(), 'GET', problemsPath(id))).status).toBe(404);
      expect((await call(admin.headers(), 'POST', voidPath(id), { reason: 'x' })).status).toBe(404);
      expect((await call(admin.headers(), 'POST', resolvePath(id))).status).toBe(404);
    }
    expect(await storedNotes(patient)).toHaveLength(1);
    expect(await storedProblems(patient)).toMatchObject([{ resolvedAt: null }]);
  });

  it('paciente arquivado não recebe escrita, e a leitura continua', async () => {
    const patient = await newPatient(admin, 'Aurora Arquivada');
    const created = await ok(professional.headers, 'POST', notesPath(patient), note('Antes de arquivar.'));
    const problem = await ok(professional.headers, 'POST', problemsPath(patient), { kind: 'problem', content: 'Melasma' });
    await db().update(patients).set({ deletedAt: new Date() }).where(eq(patients.id, patient));
    const stored = [await storedNotes(patient), await storedProblems(patient)];
    for (const [path, body] of [
      [notesPath(patient), note('x')], [notesPath(patient), note('x', { replacesId: created.id })], [voidPath(created.id), { reason: 'x' }],
      [problemsPath(patient), { kind: 'allergy', content: 'x' }], [resolvePath(problem.id), undefined],
    ] as const) {
      expect({ path, ...await call(admin.headers(), 'POST', path, body) }).toMatchObject({ path, status: 409, body: { code: 'PATIENT_ARCHIVED' } });
    }
    expect([await storedNotes(patient), await storedProblems(patient)]).toEqual(stored);
    expect(await ok(admin.headers(), 'GET', notesPath(patient))).toEqual([created]);
    expect(await ok(admin.headers(), 'GET', problemsPath(patient))).toEqual([problem]);
  });

  it('sem a funcionalidade no plano, lê o que existe e não grava', async () => {
    const own = await clinic('plan');
    const headers = own.headers();
    const patient = await newPatient(own, 'Paula Plano');
    const created = await ok(headers, 'POST', notesPath(patient), note('Feito no plano pago.'));
    const problem = await ok(headers, 'POST', problemsPath(patient), { kind: 'medication', content: 'Isotretinoína' });
    await db().delete(clinicSubscriptions).where(and(eq(clinicSubscriptions.tenantId, own.tenantId)));

    expect(await ok(headers, 'GET', notesPath(patient))).toEqual([created]);
    expect(await ok(headers, 'GET', problemsPath(patient))).toEqual([problem]);
    for (const [path, body] of [
      [notesPath(patient), note('x')], [voidPath(created.id), { reason: 'x' }], [problemsPath(patient), { kind: 'allergy', content: 'x' }], [resolvePath(problem.id), undefined],
    ] as const) {
      expect({ path, ...await call(headers, 'POST', path, body) }).toMatchObject({ path, status: 403, body: { code: 'SAAS_CAPABILITY_REQUIRED' } });
    }
    expect(await storedNotes(patient)).toHaveLength(1);
    expect(await storedProblems(patient)).toMatchObject([{ resolvedAt: null }]);
  });
});
