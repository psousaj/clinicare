/**
 * Pix estático da clínica (ADR 0012): sem provedor e sem baixa automática. A cobrança não grava nada; o
 * recebimento é registrado por quem conferiu no banco, pelo registro de pagamento de sempre.
 */
import { eq } from 'drizzle-orm';
import { buildPixPayload, normalizePixKey, PixError, pixMerchantCity, pixMerchantName, type PixKeyType } from '@clinicare/config/pix';
import { buildProtectedAad, clinicPixSettings, decryptValue, encryptValue, followups, getDatabase } from '@clinicare/db';
import type { ClinicSession } from './auth-routes';
import { recordClinicAudit } from './clinic-audit';
import { requireActiveOwner } from './patients';
import { assertPaymentAllowed, lockFollowup } from './payments';

const KEY_TYPES: readonly PixKeyType[] = ['cpf', 'cnpj', 'email', 'phone', 'random'];
const MERCHANT_INPUT_MAX_LENGTH = 100;

const failure = (message: string, status: 400 | 409, code: string) => Object.assign(new Error(message), { status, code });
const keyAad = (tenantId: string, keyVersion?: number) => buildProtectedAad(tenantId, 'clinic_pix_settings', tenantId, 'key', keyVersion);

/** Erro de validação do gerador vira 400 com o mesmo código. */
function validating<T>(build: () => T): T {
  try {
    return build();
  } catch (error) {
    if (error instanceof PixError) throw failure(error.message, 400, error.code);
    throw error;
  }
}

async function readSettings(tenantId: string) {
  const [row] = await getDatabase().select().from(clinicPixSettings).where(eq(clinicPixSettings.tenantId, tenantId));
  if (!row) return null;
  const key = decryptValue({ ciphertext: row.keyCiphertext, nonce: row.keyNonce, keyVersion: row.keyKeyVersion }, keyAad(tenantId, row.keyKeyVersion));
  return { keyType: row.keyType as PixKeyType, key, merchantName: row.merchantName, merchantCity: row.merchantCity, updatedAt: row.updatedAt };
}

/** A chave só vai para quem gerencia a clínica; para quem apenas cobra, basta saber se há configuração. */
export async function getPixSettings(tenantId: string, canManage: boolean) {
  const settings = await readSettings(tenantId);
  if (!settings) return { configured: false as const };
  if (!canManage) return { configured: true as const };
  return {
    configured: true as const,
    ...settings,
    qrMerchantName: pixMerchantName(settings.merchantName),
    qrMerchantCity: pixMerchantCity(settings.merchantCity),
    // Sem valor: serve para conferir o nome do recebedor no app do banco.
    testPayload: buildPixPayload(settings),
  };
}

export async function savePixSettings(actor: ClinicSession, body: unknown) {
  const input = (body ?? {}) as Record<string, unknown>;
  const keyType = KEY_TYPES.find((type) => type === input.keyType);
  if (!keyType) throw failure(`Tipo de chave inválido. Use ${KEY_TYPES.join(', ')}.`, 400, 'PIX_KEY_TYPE_INVALID');
  const text = (value: unknown) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, MERCHANT_INPUT_MAX_LENGTH) : '');
  const merchantName = text(input.merchantName), merchantCity = text(input.merchantCity);
  const key = validating(() => {
    const normalized = normalizePixKey(keyType, typeof input.key === 'string' ? input.key : '');
    // Valida nome e cidade como sairão no código.
    buildPixPayload({ key: normalized, merchantName, merchantCity });
    return normalized;
  });
  const encrypted = encryptValue(key, keyAad(actor.tenantId));
  const values = {
    keyType, keyCiphertext: encrypted.ciphertext, keyNonce: encrypted.nonce, keyKeyVersion: encrypted.keyVersion,
    merchantName, merchantCity, updatedAt: new Date(),
  };
  await getDatabase().transaction(async (tx) => {
    await tx.insert(clinicPixSettings).values({ tenantId: actor.tenantId, ...values })
      .onConflictDoUpdate({ target: clinicPixSettings.tenantId, set: values });
    await recordClinicAudit(tx, { tenantId: actor.tenantId, actorUserId: actor.userId, action: 'clinic.pix.update', targetType: 'clinic', targetId: actor.tenantId, detail: { keyType } });
  });
  return getPixSettings(actor.tenantId, true);
}

export async function removePixSettings(actor: ClinicSession) {
  await getDatabase().transaction(async (tx) => {
    const [removed] = await tx.delete(clinicPixSettings).where(eq(clinicPixSettings.tenantId, actor.tenantId)).returning({ keyType: clinicPixSettings.keyType });
    if (removed) await recordClinicAudit(tx, { tenantId: actor.tenantId, actorUserId: actor.userId, action: 'clinic.pix.remove', targetType: 'clinic', targetId: actor.tenantId, detail: { keyType: removed.keyType } });
  });
  return { configured: false as const };
}

/** BR Code da chave da clínica para um valor, sem gravar nada; `null` sem chave configurada. */
export async function buildClinicPix(tenantId: string, amountCents: number, txid: string) {
  const settings = await readSettings(tenantId);
  return settings && { payload: buildPixPayload({ ...settings, amountCents, txid }), amountCents, merchantName: pixMerchantName(settings.merchantName) };
}

/** BR Code do valor pedido, conferido contra o saldo. O código não leva nome do paciente nem descrição. */
export async function createPixCharge(tenantId: string, followupId: string, amountCents: number) {
  const settings = await readSettings(tenantId);
  await getDatabase().transaction(async (tx) => {
    await requireActiveOwner(tx, tenantId, followups, followupId);
    const followup = await lockFollowup(tx, tenantId, followupId);
    await assertPaymentAllowed(tx, tenantId, followup, amountCents);
  });
  if (!settings) throw failure('A clínica ainda não configurou a chave Pix.', 409, 'PIX_NOT_CONFIGURED');
  return {
    payload: validating(() => buildPixPayload({ ...settings, amountCents })),
    amountCents,
    merchantName: pixMerchantName(settings.merchantName),
  };
}
