/**
 * O código pedido na página de assinatura são os 4 últimos dígitos do telefone gravado no processo (ADR 0029). Quando o
 * telefone muda no cadastro, quem ainda não terminou de assinar recomeça pelo número novo: os links param, o que ficou
 * pela metade não pode mais ser concluído e os dígitos passam a ser os novos. O que já aconteceu continua registrado, e
 * assinatura concluída não muda.
 */
import { createHash } from 'node:crypto';
import { and, eq, gt, inArray, isNull, ne, notInArray, sql } from 'drizzle-orm';
import { normalizeWhatsappPhone } from '@clinicare/config/whatsapp';
import { followupContracts, followups, getDatabase, signatureEvents, signatureExternalAttempts, signatureOperations, signatureParticipants, signaturePreviewCandidates, signatureProcesses, signatureTokens, whatsappContractDeliveries } from '@clinicare/db';
import { UNCONFIRMED_ERRORS } from './whatsapp';

type Transaction = Parameters<Parameters<ReturnType<typeof getDatabase>['transaction']>[0]>[0];
type Channel = 'whatsapp' | 'link' | 'cadastro';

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

/**
 * Encerra os links de quem ainda não assinou. Além de revogados, vencem na hora: um link revogado em que os dígitos
 * foram conferidos voltaria a servir o documento depois da assinatura, e este pode ter ido para o número errado.
 */
async function endLinks(tx: Transaction, tenantId: string, participantIds: string[]) {
  const own = and(eq(signatureTokens.tenantId, tenantId), inArray(signatureTokens.participantId, participantIds));
  const revoked = await tx.update(signatureTokens).set({ revokedAt: sql`now()` }).where(and(own, isNull(signatureTokens.revokedAt)))
    .returning({ participantId: signatureTokens.participantId, expiresAt: signatureTokens.expiresAt, verifiedAt: signatureTokens.phoneVerifiedAt });
  await tx.update(signatureTokens).set({ expiresAt: sql`now()` }).where(and(own, gt(signatureTokens.expiresAt, sql`now()`)));
  return revoked;
}

/**
 * O que o participante começou e não terminou deixa de poder ser concluído: a assinatura preparada é recusada, a prévia
 * vence e a tentativa pelo GOV.BR é cancelada. Devolve se havia algo.
 */
async function dropUnfinished(tx: Transaction, tenantId: string, participantId: string) {
  const reason = 'PHONE_CHANGED', actor = { role: 'clinic' };
  const operations = await tx.update(signatureOperations).set({ status: 'rejected', staleReason: reason })
    .where(and(eq(signatureOperations.tenantId, tenantId), eq(signatureOperations.participantId, participantId), eq(signatureOperations.status, 'prepared')))
    .returning({ id: signatureOperations.id });
  const previews = await tx.update(signaturePreviewCandidates).set({ expiresAt: sql`now()` })
    .where(and(eq(signaturePreviewCandidates.tenantId, tenantId), eq(signaturePreviewCandidates.participantId, participantId), isNull(signaturePreviewCandidates.consumedAt), gt(signaturePreviewCandidates.expiresAt, sql`now()`)))
    .returning({ id: signaturePreviewCandidates.id });
  const attempts = await tx.update(signatureExternalAttempts).set({ lifecycleStatus: 'cancelled', cancelledAt: sql`now()` })
    .where(and(eq(signatureExternalAttempts.tenantId, tenantId), eq(signatureExternalAttempts.participantId, participantId), inArray(signatureExternalAttempts.lifecycleStatus, ['reserved', 'return_received'])))
    .returning({ id: signatureExternalAttempts.id });
  const events = [
    ...operations.map((row: { id: string }) => ({ tenantId, participantId, type: 'rejected', metadata: { operationId: row.id, reason, actor } })),
    ...attempts.map((row: { id: string }) => ({ tenantId, participantId, type: 'external_cancelled', metadata: { attemptId: row.id, reason, actor } })),
  ];
  if (events.length) await tx.insert(signatureEvents).values(events);
  return operations.length + previews.length + attempts.length > 0;
}

/** `codeUsed`: os dígitos anteriores já tinham sido conferidos, ou a assinatura tinha começado com eles. */
async function storeCode(tx: Transaction, { tenantId, participantId, identity, followupContractId, phone, channel, codeUsed, userId }: {
  tenantId: string; participantId: string; identity: unknown; followupContractId: string; phone: string; channel: Channel; codeUsed: boolean; userId?: string;
}) {
  await tx.update(signatureParticipants).set({ identitySnapshot: { ...(identity as object), phoneLast4Hash: codeHash(phone) }, updatedAt: new Date() })
    .where(and(eq(signatureParticipants.tenantId, tenantId), eq(signatureParticipants.id, participantId)));
  // O registro não leva telefone.
  await tx.insert(signatureEvents).values({
    tenantId, participantId, type: 'phone_updated',
    metadata: { followupContractId, channel, actor: { role: 'clinic' }, ...(codeUsed ? { previousCodeUsed: true } : {}), ...(userId ? { userId } : {}) },
  });
}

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
    participantId: signatureParticipants.id, identity: signatureParticipants.identitySnapshot, contractId: followupContracts.id,
    waiting: sql<boolean>`${signatureParticipants.status} = 'pending' and ${signatureProcesses.status} = 'pending' and ${followups.status} not in ('cancelled', 'completed')`,
  }).from(signatureParticipants)
    .innerJoin(signatureProcesses, and(eq(signatureProcesses.tenantId, signatureParticipants.tenantId), eq(signatureProcesses.id, signatureParticipants.processId)))
    .innerJoin(followupContracts, and(eq(followupContracts.tenantId, signatureProcesses.tenantId), eq(followupContracts.id, signatureProcesses.followupContractId)))
    .innerJoin(followups, and(eq(followups.tenantId, followupContracts.tenantId), eq(followups.id, followupContracts.followupId)))
    .where(and(eq(signatureParticipants.tenantId, tenantId), eq(followups.patientId, patientId), eq(signatureParticipants.role, 'patient'), ne(signatureParticipants.status, 'signed')));
  if (!unsigned.length) return 0;
  const revoked = await endLinks(tx, tenantId, unsigned.map((row) => row.participantId));
  const lostLink = new Set(revoked.filter((token) => token.expiresAt > new Date()).map((token) => token.participantId));
  const affected = new Set<string>();
  const waiting = unsigned.filter((row) => row.waiting);
  // Envio que com certeza não saiu não chegou a ninguém: o registro sai, e o envio automático vale para o número novo.
  if (waiting.length) {
    await tx.delete(whatsappContractDeliveries).where(and(
      eq(whatsappContractDeliveries.tenantId, tenantId), inArray(whatsappContractDeliveries.followupContractId, waiting.map((row) => row.contractId)),
      eq(whatsappContractDeliveries.status, 'failed'), isNull(whatsappContractDeliveries.sentAt), notInArray(whatsappContractDeliveries.errorCode, UNCONFIRMED_ERRORS),
    ));
  }
  for (const row of waiting) {
    if (lostLink.has(row.participantId)) affected.add(row.contractId);
    const dropped = await dropUnfinished(tx, tenantId, row.participantId);
    const codeUsed = dropped || revoked.some((token) => token.participantId === row.participantId && token.verifiedAt);
    // Sem telefone não há dígitos novos: ficam os antigos até haver um.
    if (next) await storeCode(tx, { tenantId, participantId: row.participantId, identity: row.identity, followupContractId: row.contractId, phone: next, channel: 'cadastro', codeUsed, userId });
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
  const [found] = await tx.select({ identity: signatureParticipants.identitySnapshot }).from(signatureParticipants)
    .where(and(eq(signatureParticipants.tenantId, tenantId), eq(signatureParticipants.id, participantId)));
  if (!found || codeMatches(found.identity, phone)) return;
  const revoked = await endLinks(tx, tenantId, [participantId]);
  const dropped = await dropUnfinished(tx, tenantId, participantId);
  const codeUsed = dropped || revoked.some((token) => token.verifiedAt);
  await storeCode(tx, { tenantId, participantId, identity: found.identity, followupContractId, phone, channel, codeUsed, userId });
}
