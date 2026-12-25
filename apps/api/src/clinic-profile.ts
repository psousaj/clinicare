/** Dados da clínica (nome, CNPJ, endereço e telefone): a mesma validação no cadastro e nas configurações. */
import { eq } from 'drizzle-orm';
import { getDatabase, tenants } from '@clinicare/db';
import type { ClinicSession } from './auth-routes';
import { recordClinicAudit } from './clinic-audit';

export type ClinicProfileInput = { name: unknown; cnpj: unknown; address: unknown; phone: unknown };

function required(value: unknown, label: string) {
  if (typeof value !== 'string' || !value.trim()) throw Object.assign(new Error(`${label} é obrigatório.`), { status: 400 });
  return value.trim();
}

function validCnpj(value: string) {
  if (!/^\d{14}$/.test(value) || /^(\d)\1{13}$/.test(value)) return false;
  const digit = (base: string, weights: number[]) => {
    const sum = [...base].reduce((total, character, index) => total + Number(character) * weights[index]!, 0);
    const remainder = sum % 11;
    return remainder < 2 ? 0 : 11 - remainder;
  };
  const first = digit(value.slice(0, 12), [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
  const second = digit(value.slice(0, 12) + first, [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
  return value.endsWith(`${first}${second}`);
}

export function validateClinicProfile(input: ClinicProfileInput) {
  const name = required(input.name, 'Nome da clínica');
  const cnpj = input.cnpj && typeof input.cnpj === 'string' ? input.cnpj.replace(/\D/g, '') : '';
  if (!validCnpj(cnpj)) throw Object.assign(new Error('Informe um CNPJ válido.'), { status: 400 });
  const address = required(input.address, 'Endereço');
  const phone = input.phone && typeof input.phone === 'string' ? input.phone.replace(/\D/g, '') : '';
  if (phone.length < 10 || phone.length > 11) throw Object.assign(new Error('Telefone deve conter 10 ou 11 dígitos.'), { status: 400 });
  return { name, cnpj, address, phone };
}

const profile = { name: tenants.name, cnpj: tenants.cnpj, address: tenants.address, phone: tenants.phone };

export async function getClinicProfile(tenantId: string) {
  const [clinic] = await getDatabase().select(profile).from(tenants).where(eq(tenants.id, tenantId));
  return clinic!;
}

export async function updateClinicProfile(actor: ClinicSession, body: unknown) {
  const values = validateClinicProfile((body ?? {}) as ClinicProfileInput);
  return getDatabase().transaction(async (tx) => {
    const [current] = await tx.select(profile).from(tenants).where(eq(tenants.id, actor.tenantId)).for('update');
    const fields = (['name', 'cnpj', 'address', 'phone'] as const).filter((field) => current![field] !== values[field]);
    if (fields.length) {
      await tx.update(tenants).set({ ...values, updatedAt: new Date() }).where(eq(tenants.id, actor.tenantId));
      await recordClinicAudit(tx, { tenantId: actor.tenantId, actorUserId: actor.userId, action: 'clinic.profile.update', targetType: 'clinic', targetId: actor.tenantId, detail: { fields } });
    }
    return values;
  });
}
