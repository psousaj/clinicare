/**
 * O código pedido na página de assinatura são os 4 últimos dígitos do telefone gravado no processo (ADR 0029). Quem vai
 * gerar um link confere com o cadastro de hoje: se os dígitos mudaram e nada foi feito com o código antigo, grava o novo
 * e revoga os links anteriores, que podem ter ido para o número errado. Se o código já foi usado, não mexe em nada.
 */
import { createHash } from 'node:crypto';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { getDatabase, signatureEvents, signatureParticipants, signatureTokens } from '@clinicare/db';

type Transaction = Parameters<Parameters<ReturnType<typeof getDatabase>['transaction']>[0]>[0];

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

/**
 * Faz o código do participante valer para o telefone de hoje, antes de gerar um link para ele. Quem chama já travou o
 * acompanhamento, na mesma ordem da assinatura, para ninguém abrir o documento no meio.
 */
export async function alignPhoneCode(tx: Transaction, { tenantId, participantId, followupContractId, phone, channel, userId }: {
  tenantId: string; participantId: string; followupContractId: string; phone: string; channel: 'whatsapp' | 'link'; userId?: string;
}) {
  const participant = and(eq(signatureParticipants.tenantId, tenantId), eq(signatureParticipants.id, participantId));
  const [found] = await tx.select({ identity: signatureParticipants.identitySnapshot, started: signingStarted }).from(signatureParticipants).where(participant);
  if (!found || codeMatches(found.identity, phone)) return;
  if (found.started) throw phoneChanged();
  await tx.update(signatureParticipants).set({ identitySnapshot: { ...(found.identity as object), phoneLast4Hash: codeHash(phone) }, updatedAt: new Date() }).where(participant);
  await tx.update(signatureTokens).set({ revokedAt: new Date() })
    .where(and(eq(signatureTokens.tenantId, tenantId), eq(signatureTokens.participantId, participantId), isNull(signatureTokens.revokedAt)));
  // O registro não leva telefone.
  await tx.insert(signatureEvents).values({
    tenantId, participantId, type: 'phone_updated',
    metadata: { followupContractId, channel, actor: { role: 'clinic' }, ...(userId ? { userId } : {}) },
  });
}
