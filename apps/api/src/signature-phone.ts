/**
 * O código pedido na página de assinatura são os 4 últimos dígitos do telefone gravado no processo (ADR 0029). Quando o
 * telefone muda no cadastro, os links que ainda esperam assinatura são revogados na hora e, se ninguém usou o código,
 * os dígitos passam a ser os do número novo. Se o código já foi usado, o que está gravado não muda.
 */
import { createHash } from 'node:crypto';
import { and, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import { normalizeWhatsappPhone } from '@clinicare/config/whatsapp';
import { followupContracts, followups, getDatabase, signatureEvents, signatureParticipants, signatureProcesses, signatureTokens } from '@clinicare/db';

type Transaction = Parameters<Parameters<ReturnType<typeof getDatabase>['transaction']>[0]>[0];
type Channel = 'whatsapp' | 'link' | 'cadastro';

export const phoneChanged = () => Object.assign(
  new Error('O telefone do paciente mudou depois que o documento foi aberto para assinar. Gere o documento de novo antes de enviar.'),
  { status: 409 as const, code: 'CONTRACT_PHONE_CHANGED' },
);

/**
 * Alguém já passou pelo código gravado, ou há registro de assinatura feito depois dele. Os nomes vão por extenso: numa
 * consulta de uma tabela só, o drizzle escreveria a coluna sem a tabela, e ela casaria com a da subconsulta.
 */
export const signingStarted = sql<boolean>`(
  exists (select 1 from signature_tokens x where x.tenant_id = signature_participants.tenant_id and x.participant_id = signature_participants.id and x.phone_verified_at is not null)
  or exists (select 1 from signature_operations x where x.tenant_id = signature_participants.tenant_id and x.participant_id = signature_participants.id)
  or exists (select 1 from signature_preview_candidates x where x.tenant_id = signature_participants.tenant_id and x.participant_id = signature_participants.id)
  or exists (select 1 from signature_external_attempts x where x.tenant_id = signature_participants.tenant_id and x.participant_id = signature_participants.id)
)`;

const codeHash = (phone: string) => createHash('sha256').update(phone.slice(-4)).digest('hex');
/** A página ainda pede os dígitos do telefone de hoje? `phone`: só dígitos. */
export const codeMatches = (identity: unknown, phone: string) => (identity as { phoneLast4Hash?: unknown } | null)?.phoneLast4Hash === codeHash(phone);

/** O número como o WhatsApp o entende; o celular escrito sem o nono dígito é o mesmo que com ele. */
const recipientOf = (phone: string | null) => {
  if (!phone) return null;
  const withNinthDigit = /^\+(?!55)/.test(phone) ? phone : phone.replace(/\D/g, '').replace(/^((?:55|0)?\d{2})([6-9]\d{7})$/, '$19$2');
  return normalizeWhatsappPhone(phone) ?? normalizeWhatsappPhone(withNinthDigit) ?? phone.replace(/\D/g, '');
};
export const sameRecipient = (one: string | null, other: string | null) => recipientOf(one) === recipientOf(other);

async function storeCode(tx: Transaction, { tenantId, participantId, identity, followupContractId, phone, channel, userId }: {
  tenantId: string; participantId: string; identity: unknown; followupContractId: string; phone: string; channel: Channel; userId?: string;
}) {
  await tx.update(signatureParticipants).set({ identitySnapshot: { ...(identity as object), phoneLast4Hash: codeHash(phone) }, updatedAt: new Date() })
    .where(and(eq(signatureParticipants.tenantId, tenantId), eq(signatureParticipants.id, participantId)));
  // O registro não leva telefone.
  await tx.insert(signatureEvents).values({
    tenantId, participantId, type: 'phone_updated',
    metadata: { followupContractId, channel, actor: { role: 'clinic' }, ...(userId ? { userId } : {}) },
  });
}

const revokeTokens = (tx: Transaction, tenantId: string, participantIds: string[]) => tx.update(signatureTokens).set({ revokedAt: new Date() })
  .where(and(eq(signatureTokens.tenantId, tenantId), inArray(signatureTokens.participantId, participantIds), isNull(signatureTokens.revokedAt)))
  .returning({ participantId: signatureTokens.participantId, expiresAt: signatureTokens.expiresAt });

/**
 * Toda mudança de telefone de um paciente passa por aqui, na transação que a grava, com o paciente já travado. Devolve
 * quantos contratos à espera da assinatura tiveram um link revogado. Nada é enviado por causa disso. `previous` e
 * `next`: só dígitos, ou `null` sem telefone.
 */
export async function applyPatientPhoneChange(tx: Transaction, { tenantId, patientId, previous, next, userId }: {
  tenantId: string; patientId: string; previous: string | null; next: string | null; userId?: string;
}) {
  if (sameRecipient(previous, next)) return 0;
  // A mesma ordem da assinatura, o acompanhamento primeiro: quem está assinando termina antes, ou espera e é recusado.
  await tx.execute(sql`select id from followups where tenant_id = ${tenantId} and patient_id = ${patientId} order by id for update`);
  const unsigned = await tx.select({
    participantId: signatureParticipants.id, identity: signatureParticipants.identitySnapshot, started: signingStarted, contractId: followupContracts.id,
    waiting: sql<boolean>`${signatureParticipants.status} = 'pending' and ${signatureProcesses.status} = 'pending' and ${followups.status} not in ('cancelled', 'completed')`,
  }).from(signatureParticipants)
    .innerJoin(signatureProcesses, and(eq(signatureProcesses.tenantId, signatureParticipants.tenantId), eq(signatureProcesses.id, signatureParticipants.processId)))
    .innerJoin(followupContracts, and(eq(followupContracts.tenantId, signatureProcesses.tenantId), eq(followupContracts.id, signatureProcesses.followupContractId)))
    .innerJoin(followups, and(eq(followups.tenantId, followupContracts.tenantId), eq(followups.id, followupContracts.followupId)))
    .where(and(eq(signatureParticipants.tenantId, tenantId), eq(followups.patientId, patientId), eq(signatureParticipants.role, 'patient'), ne(signatureParticipants.status, 'signed')));
  if (!unsigned.length) return 0;
  const revoked = await revokeTokens(tx, tenantId, unsigned.map((row) => row.participantId));
  const lostLink = new Set(revoked.filter((token) => token.expiresAt > new Date()).map((token) => token.participantId));
  const affected = new Set<string>();
  for (const row of unsigned) {
    if (!row.waiting) continue;
    if (lostLink.has(row.participantId)) affected.add(row.contractId);
    if (next && !row.started) {
      await storeCode(tx, { tenantId, participantId: row.participantId, identity: row.identity, followupContractId: row.contractId, phone: next, channel: 'cadastro', userId });
    }
  }
  return affected.size;
}

/**
 * Faz o código do participante valer para o telefone de hoje, antes de gerar um link para ele. Cobre o telefone que mudou
 * antes da 2.6, quando o cadastro não mexia nos links. Quem chama já travou o acompanhamento, na mesma ordem da
 * assinatura, para ninguém abrir o documento no meio.
 */
export async function alignPhoneCode(tx: Transaction, { tenantId, participantId, followupContractId, phone, channel, userId }: {
  tenantId: string; participantId: string; followupContractId: string; phone: string; channel: 'whatsapp' | 'link'; userId?: string;
}) {
  const [found] = await tx.select({ identity: signatureParticipants.identitySnapshot, started: signingStarted }).from(signatureParticipants)
    .where(and(eq(signatureParticipants.tenantId, tenantId), eq(signatureParticipants.id, participantId)));
  if (!found || codeMatches(found.identity, phone)) return;
  if (found.started) throw phoneChanged();
  await revokeTokens(tx, tenantId, [participantId]);
  await storeCode(tx, { tenantId, participantId, identity: found.identity, followupContractId, phone, channel, userId });
}
