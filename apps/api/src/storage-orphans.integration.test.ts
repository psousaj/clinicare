/**
 * Limpeza de órfãos do bucket (ADR 0027). Cada teste restringe a varredura, por `only`, aos objetos que ele mesmo
 * criou: assim nada de outro teste é apagado.
 */
import { afterAll, beforeAll, expect, it, spyOn } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { closeDatabase, followups, followupSnapshots, getDatabase, migrateDatabase, platformAdmins, tenants } from '@clinicare/db';
import { closedClinic, keysUnder, newClinic, newOperator, newPatient, removeSeededClinics, seedFull } from './clinic-fixtures';
import { assertSafeIntegrationDatabase, integration } from './integration-support';
import { runManage } from './manage';
import { addAttendancePhoto, presignAttendancePhoto } from './scheduling';
import * as storageModule from './storage';
import { storageOrphans } from './storage-orphans';

let operator: Awaited<ReturnType<typeof newOperator>>;
let clinic: Awaited<ReturnType<typeof closedClinic>>;
const created: string[] = [];
const later = () => new Date(Date.now() + 25 * 3_600_000);

async function put(key: string = randomUUID()) {
  await storageModule.uploadObjectBytes(key, new TextEncoder().encode(key));
  created.push(key);
  return key;
}
const exists = async (keys: string[]) => {
  const all = new Set(await keysUnder());
  return keys.map((key) => all.has(key));
};
const only = (keys: string[]) => (key: string) => keys.includes(key);
const bucketName = async () => storageModule.bucket!;

integration('órfãos do storage: o que não apaga', () => {
  beforeAll(async () => {
    assertSafeIntegrationDatabase();
    await migrateDatabase();
    operator = await newOperator();
    clinic = await closedClinic('orfaos', operator, { export: false });
  }, 120_000);

  afterAll(async () => {
    for (const key of created) await storageModule.deleteObject(key);
    await removeSeededClinics([clinic.tenantId]);
    await getDatabase().delete(platformAdmins).where(eq(platformAdmins.id, operator.id));
    await closeDatabase();
  }, 60_000);

  it('sem --delete, só lista', async () => {
    const orphan = await put();
    const result = await storageOrphans({ now: later(), only: only([orphan]) });
    expect(result).toMatchObject({ orphans: 1, keys: [orphan], deleted: 0 });
    expect(await exists([orphan])).toEqual([true]);
  });

  it('não apaga o que o banco cita, em coluna ou dentro de JSON, nem o que tem menos de 24 horas ou formato desconhecido', async () => {
    const column = await put(), inJson = await put(storageModule.newObjectKey({ tenantId: clinic.tenantId, kind: 'site' }));
    const unknown = await put(`relatorio-${randomUUID()}.pdf`), orphan = await put();
    await getDatabase().update(tenants).set({ logoObjectKey: column }).where(eq(tenants.id, clinic.tenantId));
    await getDatabase().insert(followupSnapshots).values({ tenantId: clinic.tenantId, followupId: clinic.seeded.ids.cancelledFollowup, kind: 'plan', sourceVersion: 1, payload: { contracts: [{ sourceObjectKey: inJson }] } });
    const keys = [column, inJson, unknown, orphan, clinic.seeded.originalKey, clinic.level.queued, clinic.level.sourceKey];
    const confirm = bucketName;

    // Tudo foi criado agora: nada tem 24 horas.
    expect(await storageOrphans({ remove: true, confirm, only: only(keys) })).toMatchObject({ orphans: 0, deleted: 0 });
    expect(await exists(keys)).toEqual(keys.map(() => true));

    const result = await storageOrphans({ remove: true, confirm, now: later(), only: only(keys) });
    expect(result).toMatchObject({ orphans: 1, deleted: 1, unrecognized: 1 });
    expect(await exists(keys)).toEqual(keys.map((key) => key !== orphan));
  }, 60_000);

  it('nas chaves em pastas, só o uuid final diz se o arquivo é citado: os ids do caminho não contam', async () => {
    const { tenantId } = clinic;
    const [{ patientId }] = await getDatabase().select({ patientId: followups.patientId }).from(followups).where(eq(followups.tenantId, tenantId)).limit(1) as [{ patientId: string }];
    // Clínica, paciente e pessoa que o banco cita, com um arquivo que ele não cita: órfão.
    const loose = [
      await put(storageModule.newObjectKey({ tenantId, kind: 'logo' })),
      await put(storageModule.newObjectKey({ tenantId, patientId, kind: 'anexos' })),
      await put(storageModule.newObjectKey({ userId: clinic.actor.userId, kind: 'foto' })),
    ];
    // Ids de caminho que o banco nunca viu, com um arquivo que ele cita: fica.
    const cited = await put(storageModule.newObjectKey({ tenantId: randomUUID(), patientId: randomUUID(), kind: 'contratos' }));
    await getDatabase().update(tenants).set({ logoObjectKey: cited }).where(eq(tenants.id, tenantId));
    // Formatos que o sistema não gera nunca são apagados, mesmo parecidos.
    const unknown = [
      await put(`${tenantId}_${randomUUID()}`), await put(`user_${clinic.actor.userId}_${randomUUID()}`),
      await put(`clinicas/${tenantId}/outra/${randomUUID()}`), await put(`clinicas/${tenantId}/pacientes/${patientId}/logo/${randomUUID()}`),
    ];
    const result = await storageOrphans({ now: later(), only: only([...loose, cited, ...unknown]) });
    expect(result).toMatchObject({ orphans: 3, referenced: 1, unrecognized: 4 });
    expect(result.keys.sort()).toEqual([...loose].sort());
  });

  it('não apaga sem o nome do bucket', async () => {
    const orphan = await put();
    for (const typed of ['', 'APAGAR', `${storageModule.bucket}-outro`]) {
      await expect(storageOrphans({ remove: true, confirm: async () => typed, now: later(), only: only([orphan, clinic.seeded.originalKey]) })).rejects.toMatchObject({ code: 'CONFIRMATION_MISMATCH' });
    }
    expect(await exists([orphan])).toEqual([true]);
  });

  it('relê as referências antes de apagar', async () => {
    const adopted = await put(), orphan = await put();
    const result = await storageOrphans({
      remove: true, now: later(), only: only([adopted, orphan, clinic.seeded.originalKey]),
      // Entre a listagem e o lote, o objeto passa a ser citado.
      confirm: async () => {
        await getDatabase().update(tenants).set({ logoObjectKey: adopted }).where(eq(tenants.id, clinic.tenantId));
        return storageModule.bucket!;
      },
    });
    expect(result).toMatchObject({ deleted: 1 });
    expect(await exists([adopted, orphan])).toEqual([true, false]);
  }, 60_000);

  it('não apaga quando o banco não cita nada do bucket: provavelmente é o banco errado', async () => {
    const orphans = [await put(), await put()];
    let asked = 0;
    const confirm = async () => { asked += 1; return storageModule.bucket!; };
    await expect(storageOrphans({ remove: true, confirm, now: later(), only: only(orphans) })).rejects.toMatchObject({ code: 'NO_REFERENCED_OBJECTS' });
    expect(asked).toBe(0);
    expect(await exists(orphans)).toEqual([true, true]);
    // Só listar continua valendo, para ver o que há.
    expect(await storageOrphans({ now: later(), only: only(orphans) })).toMatchObject({ referenced: 0, orphans: 2 });
  });

  it('a foto de atendimento enviada há mais de um dia, ou que já não está no storage, não é salva', async () => {
    const own = await newClinic('foto-velha');
    try {
      const patient = await newPatient(own.tenantId, 'Titular Foto');
      const data = await seedFull(own.tenantId, patient, own.actor.userId, 'foto-velha');
      const save = async (send: boolean) => {
        const intent = await presignAttendancePhoto(own.tenantId, data.ids.attendance, 'image/png', null);
        if (send) await put(intent.objectKey);
        return addAttendancePhoto(own.tenantId, data.ids.attendance, { objectKey: intent.objectKey, uploadToken: intent.uploadToken, phase: 'before' });
      };
      const resend = expect.stringContaining('Envie de novo');
      await expect(save(false)).rejects.toMatchObject({ status: 400, message: resend });
      const real = storageModule.headObject;
      const spy = spyOn(storageModule, 'headObject').mockImplementation(async (key) => ({ ...(await real(key)), LastModified: new Date(Date.now() - 25 * 3_600_000) }));
      try {
        await expect(save(true)).rejects.toMatchObject({ status: 400, message: resend });
      } finally {
        spy.mockRestore();
      }
      expect(await save(true)).toMatchObject({ phase: 'before' });
    } finally {
      await removeSeededClinics([own.tenantId]);
    }
  }, 60_000);

  it('pela CLI sem terminal, --delete é recusado', async () => {
    await expect(runManage(['storage', 'orphans', '--delete'])).rejects.toMatchObject({ code: 'INTERACTIVE_REQUIRED' });
  });
});
