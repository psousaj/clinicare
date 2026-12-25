import { describe, expect, it } from 'bun:test';
import {
  CLINIC_FILE_KINDS, newObjectKey, objectKeyPrefix, type ObjectOwner, ownsObjectKey, parseObjectKey, PATIENT_FILE_KINDS,
} from './storage';

const tenantId = '11111111-1111-4111-8111-111111111111';
const otherId = '22222222-2222-4222-8222-222222222222';
const patientId = '33333333-3333-4333-8333-333333333333';
const userId = 'AbC123_-x';
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

const owners: Array<[ObjectOwner, string]> = [
  ...CLINIC_FILE_KINDS.map((kind): [ObjectOwner, string] => [{ tenantId, kind }, `clinicas/${tenantId}/clinica/${kind}/`]),
  ...PATIENT_FILE_KINDS.map((kind): [ObjectOwner, string] => [{ tenantId, patientId, kind }, `clinicas/${tenantId}/pacientes/${patientId}/${kind}/`]),
  [{ userId, kind: 'foto' }, `usuarios/${userId}/foto/`],
];

/** Nunca é chamada: só existe para o `tsc` recusar chave sem tipo, de paciente sem paciente e de clínica com paciente. */
export function invalidOwners() {
  // @ts-expect-error sem tipo
  newObjectKey({ tenantId });
  // @ts-expect-error tipo que não existe
  newObjectKey({ tenantId, kind: 'outros' });
  // @ts-expect-error arquivo de paciente sem o paciente
  newObjectKey({ tenantId, kind: 'anexos' });
  // @ts-expect-error arquivo da clínica com paciente
  newObjectKey({ tenantId, patientId, kind: 'logo' });
  // @ts-expect-error a pessoa só tem foto
  newObjectKey({ userId, kind: 'logo' });
}

describe('chaves do storage em pastas', () => {
  it('monta o caminho do dono e do tipo, só com ids, e lê de volta', () => {
    for (const [owner, folder] of owners) {
      const key = newObjectKey(owner);
      expect(key).toMatch(new RegExp(`^${folder}${UUID}$`));
      expect(newObjectKey(owner)).not.toBe(key);
      expect(ownsObjectKey(owner, key)).toBe(true);
      expect(parseObjectKey(key)).toEqual({
        id: key.slice(folder.length), kind: owner.kind,
        tenantId: 'userId' in owner && owner.userId ? null : tenantId,
        patientId: (PATIENT_FILE_KINDS as readonly string[]).includes(owner.kind) ? patientId : null,
        userId: owner.kind === 'foto' ? userId : null,
      });
    }
    // Um id escrito em maiúsculas não vira outra pasta: o bucket distingue, o banco não.
    const mixed = 'ABCDEF12-1111-4111-8111-111111111111';
    expect(objectKeyPrefix({ tenantId: mixed })).toBe(`clinicas/${mixed.toLowerCase()}/`);
  });

  it('recusa montar caminho com o que não é id', () => {
    for (const bad of ['', '..', 'a/b', 'Maria da Silva', '123.456.789-09']) {
      expect(() => newObjectKey({ tenantId: bad, kind: 'logo' })).toThrow();
      expect(() => newObjectKey({ tenantId, patientId: bad, kind: 'anexos' })).toThrow();
      expect(() => newObjectKey({ userId: bad, kind: 'foto' })).toThrow();
      expect(() => objectKeyPrefix({ tenantId: bad })).toThrow();
      expect(() => objectKeyPrefix({ userId: bad })).toThrow();
    }
  });

  it('só reconhece a chave exatamente na pasta do dono', () => {
    const draft: ObjectOwner = { tenantId, kind: 'modelos-de-contrato' };
    const key = newObjectKey(draft);
    const file = key.split('/').at(-1)!;
    const folder = `clinicas/${tenantId}/clinica/modelos-de-contrato/`;
    const refused = [
      file, '', null, undefined, 3, folder, `${folder}x`, `${key}x`, `${key}/`, `${folder}/${file}`, `${folder}../logo/${file}`,
      `${folder}..`, `clinicas/${tenantId}/clinica/outra/${file}`, `clinicas/${tenantId}/${file}`, `/${key}`, `x/${key}`, `${tenantId}_${file}`,
      newObjectKey({ tenantId: otherId, kind: 'modelos-de-contrato' }), newObjectKey({ tenantId, kind: 'logo' }),
      newObjectKey({ tenantId, patientId, kind: 'contratos' }), `clinicas/${tenantId}/pacientes/${patientId}/modelos-de-contrato/${file}`,
    ];
    for (const value of refused) expect([value, ownsObjectKey(draft, value)]).toEqual([value, false]);
    // O paciente e a pessoa também: um id que começa como o de outro não alcança as chaves dele.
    expect(ownsObjectKey({ tenantId, patientId: otherId, kind: 'anexos' }, newObjectKey({ tenantId, patientId, kind: 'anexos' }))).toBe(false);
    expect(ownsObjectKey({ userId: 'ana', kind: 'foto' }, newObjectKey({ userId: 'ana_b', kind: 'foto' }))).toBe(false);
    expect(newObjectKey({ userId: 'ana_b', kind: 'foto' }).startsWith(objectKeyPrefix({ userId: 'ana' }))).toBe(false);
  });

  it('lê a chave antiga, só com o uuid, sem dono nem tipo; o resto não é do sistema', () => {
    const legacy = crypto.randomUUID();
    expect(parseObjectKey(legacy)).toEqual({ id: legacy, kind: null, tenantId: null, patientId: null, userId: null });
    for (const value of [`${tenantId}_${legacy}`, `user_abc_${legacy}`, `clinicas/${tenantId}/${legacy}`, `clinicas/${tenantId}/clinica/anexos/${legacy}`,
      `clinicas/${tenantId}/pacientes/${patientId}/logo/${legacy}`, `usuarios/a.b/foto/${legacy}`, `usuarios/ab/logo/${legacy}`, 'backup.zip', '', null]) {
      expect([value, parseObjectKey(value)]).toEqual([value, null]);
    }
  });
});
