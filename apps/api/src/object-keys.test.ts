import { describe, expect, it } from 'bun:test';
import { newObjectKey, ownsObjectKey } from './storage';

const tenantId = '11111111-1111-4111-8111-111111111111';
const otherTenantId = '22222222-2222-4222-8222-222222222222';
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

describe('chaves do storage com dono', () => {
  it('começa pela clínica ou pela pessoa e passa no formato opaco que o banco exige', () => {
    const clinic = newObjectKey({ tenantId });
    expect(clinic).toMatch(new RegExp(`^${tenantId}_${UUID}$`));
    const user = newObjectKey({ userId: 'AbC123' });
    expect(user).toMatch(new RegExp(`^user_AbC123_${UUID}$`));
    for (const key of [clinic, user]) {
      expect(key).not.toMatch(/[/:]/);
      // É o mesmo formato que o envio de foto do atendimento aceita.
      expect(key).toMatch(/^[\w-]{20,}$/);
    }
    expect(newObjectKey({ tenantId })).not.toBe(clinic);
  });

  it('só reconhece a chave do próprio dono; a antiga, sem dono, não é de ninguém', () => {
    const key = newObjectKey({ tenantId });
    expect(ownsObjectKey({ tenantId }, key)).toBe(true);
    expect(ownsObjectKey({ tenantId: otherTenantId }, key)).toBe(false);
    expect(ownsObjectKey({ userId: tenantId }, key)).toBe(false);
    for (const value of [crypto.randomUUID(), `${tenantId}_`, `${tenantId}_../x`, `${key}x`, '', null, undefined, 3]) {
      expect(ownsObjectKey({ tenantId }, value)).toBe(false);
    }
    // Uma pessoa cujo id começa igual ao de outra não herda as chaves dela.
    expect(ownsObjectKey({ userId: 'ana' }, newObjectKey({ userId: 'ana_b' }))).toBe(false);
  });
});
