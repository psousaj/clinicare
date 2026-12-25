/**
 * `manage storage list` (ADR 0027). O bucket é o dos testes, com objetos de outras execuções: cada asserção olha só as
 * chaves criadas aqui.
 */
import { afterAll, beforeAll, expect, it, spyOn } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { authUsers, closeDatabase, getDatabase, migrateDatabase, platformAdmins } from '@clinicare/db';
import { closedClinic, keysUnder, newOperator, removeSeededClinics, store } from './clinic-fixtures';
import { readClinicSchema } from './clinic-data-map';
import { assertSafeIntegrationDatabase, integration } from './integration-support';
import { runManage } from './manage';
import * as storageModule from './storage';
import { formatStorageRow, LISTED_COLUMNS, listStorage, type StorageRow } from './storage-list';

let operator: Awaited<ReturnType<typeof newOperator>>;
let clinic: Awaited<ReturnType<typeof closedClinic>>;
const created: string[] = [];
const bytes = new TextEncoder().encode('listagem');

async function put(owner?: storageModule.ObjectOwner) {
  const key = await store(bytes, undefined, owner);
  created.push(key);
  return key;
}
const byKey = (rows: StorageRow[]) => new Map(rows.map((row) => [row.key, row]));

integration('listagem do storage', () => {
  beforeAll(async () => {
    assertSafeIntegrationDatabase();
    await migrateDatabase();
    operator = await newOperator();
    clinic = await closedClinic('lista', operator, { export: false });
  }, 120_000);

  afterAll(async () => {
    for (const key of created) await storageModule.deleteObject(key);
    await removeSeededClinics([clinic.tenantId]);
    await getDatabase().delete(platformAdmins).where(eq(platformAdmins.id, operator.id));
    await closeDatabase();
  }, 60_000);

  it('toda coluna de chave do banco tem um tipo no mapa, e sem isso a listagem não roda', async () => {
    const columns = (await readClinicSchema()).objectKeyColumns.map(({ table, column }) => `${table}.${column}`);
    expect(Object.keys(LISTED_COLUMNS).sort()).toEqual(columns.sort());

    // A última do mapa: recolocada, a precedência continua a mesma.
    const last = Object.keys(LISTED_COLUMNS).at(-1)!;
    const query = LISTED_COLUMNS[last]!;
    delete LISTED_COLUMNS[last];
    try {
      await expect(listStorage()).rejects.toThrow(last);
    } finally {
      LISTED_COLUMNS[last] = query;
    }
  });

  it('o tipo e o dono vêm da coluna que cita, também na chave antiga, e cada objeto aparece uma vez', async () => {
    const { tenantId, seeded, level } = clinic;
    const result = await listStorage(tenantId);
    const rows = byKey(result.rows);
    expect(rows.size).toBe(result.rows.length);
    const patient = 'Titular lista';
    const expected: Array<[string, string | null, string | null, StorageRow['cited']]> = [
      [level.logoKey, 'logo', null, 'yes'],
      [level.sitePhotoKey, 'site', null, 'yes'],
      [level.draftKey, 'modelos-de-contrato', null, 'yes'],
      // Citada também pelo plano: continua sendo o modelo.
      [level.sourceKey, 'modelos-de-contrato', null, 'yes'],
      // Antiga, só o uuid.
      [level.renderedKey, 'modelos-de-contrato', null, 'yes'],
      // O original é citado pelo documento, pela revisão e pelo envio ao GOV.BR.
      [seeded.originalKey, 'contratos', patient, 'yes'],
      [seeded.signedKey, 'contratos-assinados', patient, 'yes'],
      [seeded.photoKeys.before, 'fotos-de-atendimento', patient, 'yes'],
      [seeded.photoKeys.after, 'fotos-de-atendimento', patient, 'yes'],
      [level.queued, null, null, 'queued'],
    ];
    for (const [key, kind, owner, cited] of expected) {
      expect(rows.get(key)).toMatchObject({ key, kind, patient: owner, cited, clinic: clinic.name, tenantId, user: null });
    }
    expect(new Set(result.rows.map((row) => row.kind))).toEqual(new Set([null, 'logo', 'site', 'modelos-de-contrato', 'contratos', 'contratos-assinados', 'assinaturas', 'fotos-de-atendimento', 'anexos']));
    expect(result.rows.every((row) => row.tenantId === tenantId)).toBe(true);
    // Nada da pasta da clínica fica de fora.
    for (const key of await keysUnder(`clinicas/${tenantId}/`)) expect(rows.has(key)).toBe(true);
    expect(rows.get(level.logoKey)!.size).toBe(level.logo.byteLength);
  }, 60_000);

  it('sem citação, o que se sabe é o caminho; a chave antiga solta só aparece sem --tenant', async () => {
    const { tenantId, patientId, professionalId } = clinic;
    const attachment = await put({ tenantId, patientId, kind: 'anexos' });
    const unknownPatient = randomUUID();
    const gone = await put({ tenantId, patientId: unknownPatient, kind: 'assinaturas' });
    const photo = await put({ userId: professionalId, kind: 'foto' });
    const loose = await put();
    await getDatabase().update(authUsers).set({ photoObjectKey: photo }).where(eq(authUsers.id, professionalId));

    const scoped = byKey((await listStorage(tenantId)).rows);
    expect(scoped.get(attachment)).toMatchObject({ kind: 'anexos', clinic: clinic.name, patient: 'Titular lista', cited: 'no' });
    // Quem já não tem cadastro aparece pelo id.
    expect(scoped.get(gone)).toMatchObject({ kind: 'assinaturas', patient: unknownPatient, cited: 'no' });
    expect([scoped.has(photo), scoped.has(loose)]).toEqual([false, false]);

    const all = byKey((await listStorage()).rows);
    expect(all.get(photo)).toMatchObject({ kind: 'foto', clinic: null, patient: null, user: 'Profissional lista', cited: 'yes' });
    expect(all.get(loose)).toMatchObject({ kind: null, clinic: null, patient: null, user: null, cited: 'no' });
    expect(formatStorageRow(all.get(loose)!)).toMatch(new RegExp(`^desconhecido \\| - \\| - \\| \\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d UTC \\| 8 B \\| ${loose} \\| não citado$`));
  }, 60_000);

  it('manage storage list: só lê e não baixa nada', async () => {
    const before = await keysUnder(`clinicas/${clinic.tenantId}/`);
    const writes = [spyOn(storageModule, 'deleteObject'), spyOn(storageModule, 'uploadObjectBytes'), spyOn(storageModule, 'downloadObjectBytes')];
    const output = spyOn(console, 'log').mockImplementation(() => {});
    try {
      const summary = await runManage(['storage', 'list', '--tenant', clinic.tenantId]);
      expect(summary).toMatchObject({ objects: output.mock.calls.length });
      const lines = output.mock.calls.map(([line]) => String(line));
      expect(lines.find((line) => line.includes(clinic.seeded.signedKey))).toContain(`contratos-assinados | ${clinic.name} | paciente: Titular lista | `);
      for (const spy of writes) expect(spy).not.toHaveBeenCalled();
    } finally {
      output.mockRestore();
      for (const spy of writes) spy.mockRestore();
    }
    expect(await keysUnder(`clinicas/${clinic.tenantId}/`)).toEqual(before);
  }, 60_000);

  it('manage storage list: o que não for um id em --tenant é recusado, e nunca vira a listagem de todas as clínicas', async () => {
    const { tenantId } = clinic;
    const refused: Array<[string, string[]]> = [
      ['Informe o id da clínica', ['--tenant']],
      ['Informe o id da clínica', ['--tenant-id']],
      ['Informe o id da clínica', ['--tenant', '']],
      ['Informe o id da clínica', ['--tenant-id', '']],
      ['Opção inválida', [`--tenant=${tenantId}`]],
      ['Opção inválida', ['--tenant=']],
      ['Opção inválida', [`--tenant-id=${tenantId}`]],
      ['Opção inválida', ['--clinica', tenantId]],
      ['Opção inválida', ['--delete']],
      ['Opção inválida', ['--tenant', tenantId, '--outro']],
      ['Opção inválida', [tenantId]],
    ];
    const output = spyOn(console, 'log').mockImplementation(() => {});
    try {
      for (const [message, argv] of refused) {
        const outcome = await runManage(['storage', 'list', ...argv]).then(() => 'listou', (error: Error) => error.message);
        expect([argv, outcome]).toEqual([argv, expect.stringContaining(message)]);
      }
      await expect(runManage(['storage', 'list', '--tenant', 'abc'])).rejects.toThrow();
      expect(output).not.toHaveBeenCalled();
    } finally {
      output.mockRestore();
    }
  }, 60_000);
});
