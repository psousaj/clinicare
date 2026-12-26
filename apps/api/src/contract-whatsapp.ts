/**
 * Link de assinatura do contrato pelo WhatsApp da clínica (ADR 0029): o que espera o paciente, a reserva do envio e o
 * envio pelo botão. O envio automático, com o ritmo dele, é o da rodada (`whatsapp-round.ts`).
 *
 * Do link só o resumo é guardado, então não há como repetir o anterior: cada envio gera mais um, sem revogar os que já
 * existem. O que a equipe copiou à mão continua abrindo.
 *
 * O código pedido na página são os 4 últimos dígitos do telefone gravado no processo. Se o cadastro mudou e nada foi
 * feito com o código antigo, o envio grava o novo; se já abriram o documento com ele, não envia.
 */
import { createHash, randomBytes } from 'node:crypto';
import { and, asc, eq, inArray, isNull, sql, type SQL } from 'drizzle-orm';
import { contractLinks, fillMessageTemplate, normalizeWhatsappPhone } from '@clinicare/config/whatsapp';
import {
  appliedDocuments, buildPatientAad, decryptValue, followupContracts, followups, getDatabase, patients, signatureParticipants,
  signatureEvents, signatureProcesses, signatureTokens, tenants, whatsappContractDeliveries,
} from '@clinicare/db';
import { appUrl } from './email-delivery';
import { hasEntitlement, requireEntitlement } from './entitlements';
import { listMessageTemplates } from './message-templates';
import { isUuid } from './patients';
import { createRateLimiter } from './public-rate-limit';
import { readSession, readWhatsapp, recordSession, SEND_BUSY, trySend, WHATSAPP_FEATURE, whatsappToken, withSendTurn } from './whatsapp';
import { findRecipient, wuzapiConfig, WuzapiError } from './wuzapi';

export const SIGNATURE_FEATURE = 'contracts.patient_signatures' as const;
/** Sem o recurso da oferta, a página de assinatura recusa a confirmação: o link não serviria. */
const OFFER_FEATURES = { combo: 'catalog.combos', plan: 'catalog.clinical_plans', event: 'events' } as const;
const LINK_MS = 7 * 86_400_000;
/** Cliques repetidos dentro deste intervalo recebem a resposta do primeiro. */
export const REPEAT_GUARD_MS = 30_000;
const manualLimit = createRateLimiter({ limit: 20, windowMs: 10 * 60_000 });

type Database = ReturnType<typeof getDatabase>;
type Executor = Pick<Database, 'select'>;

const failure = (message: string, status: 404 | 409 | 429 | 503, code: string) => Object.assign(new Error(message), { status, code });
const notFound = () => failure('Contrato aplicado não encontrado.', 404, 'CONTRACT_NOT_FOUND');
const notPending = () => failure('Este contrato não está aguardando a assinatura do paciente.', 409, 'CONTRACT_NOT_PENDING');
const notConnected = () => failure('O WhatsApp da clínica não está conectado.', 409, 'WHATSAPP_NOT_CONNECTED');
const unavailable = (message = 'O serviço do WhatsApp não respondeu. Tente de novo em instantes.') => failure(message, 503, 'WHATSAPP_UNAVAILABLE');
const unconfirmed = () => unavailable('O WhatsApp não confirmou o envio. Confira no celular da clínica antes de enviar de novo.');
const phoneChanged = () => failure('O telefone do paciente mudou depois que o documento foi aberto para assinar. Gere o documento de novo antes de enviar.', 409, 'CONTRACT_PHONE_CHANGED');
/** Falhas em que a mensagem pode ter saído. */
const DOUBT = ['timeout', 'unconfirmed', 'error'];
const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

/** Alguém já passou pelo código gravado, ou há registro de assinatura feito depois dele. */
const signingStarted = sql<boolean>`(
  exists (select 1 from signature_tokens x where x.tenant_id = ${signatureParticipants.tenantId} and x.participant_id = ${signatureParticipants.id} and x.phone_verified_at is not null)
  or exists (select 1 from signature_operations x where x.tenant_id = ${signatureParticipants.tenantId} and x.participant_id = ${signatureParticipants.id})
  or exists (select 1 from signature_preview_candidates x where x.tenant_id = ${signatureParticipants.tenantId} and x.participant_id = ${signatureParticipants.id})
  or exists (select 1 from signature_external_attempts x where x.tenant_id = ${signatureParticipants.tenantId} and x.participant_id = ${signatureParticipants.id})
)`;

/**
 * Contratos com documento gerado, esperando o paciente assinar, de acompanhamento aberto, paciente não arquivado e
 * clínica ativa.
 */
async function pendingContracts(executor: Executor, tenantId: string, ...conditions: SQL[]) {
  return executor.select({
    id: followupContracts.id, followupId: followupContracts.followupId, title: followupContracts.titleSnapshot,
    offerType: followups.offerType, participantId: signatureParticipants.id, patient: patients,
    identity: signatureParticipants.identitySnapshot, started: signingStarted,
  }).from(followupContracts)
    .innerJoin(followups, and(eq(followups.tenantId, followupContracts.tenantId), eq(followups.id, followupContracts.followupId)))
    .innerJoin(patients, and(eq(patients.tenantId, followups.tenantId), eq(patients.id, followups.patientId), isNull(patients.deletedAt)))
    .innerJoin(tenants, and(eq(tenants.id, followupContracts.tenantId), eq(tenants.active, true)))
    .innerJoin(signatureProcesses, and(eq(signatureProcesses.tenantId, followupContracts.tenantId), eq(signatureProcesses.followupContractId, followupContracts.id), eq(signatureProcesses.status, 'pending')))
    .innerJoin(signatureParticipants, and(eq(signatureParticipants.tenantId, signatureProcesses.tenantId), eq(signatureParticipants.processId, signatureProcesses.id), eq(signatureParticipants.role, 'patient'), eq(signatureParticipants.status, 'pending')))
    .innerJoin(appliedDocuments, and(eq(appliedDocuments.tenantId, followupContracts.tenantId), eq(appliedDocuments.followupContractId, followupContracts.id), eq(appliedDocuments.legacyUnsupported, false), sql`${appliedDocuments.currentRevisionId} is not null`))
    .where(and(
      eq(followupContracts.tenantId, tenantId), inArray(followupContracts.status, ['ready', 'pending']), isNull(followupContracts.patientSignedAt),
      sql`${followups.status} not in ('cancelled', 'completed')`, ...conditions,
    ))
    .orderBy(asc(followups.createdAt), asc(followupContracts.createdAt), asc(followupContracts.titleSnapshot), asc(followupContracts.id));
}

/**
 * O que o envio automático manda, com a opção ligada: o que ficou pronto para assinar depois de ela ser ligada, ou o
 * documento regerado de um que já tinha ido pelo WhatsApp (o link dele morreu). "O mesmo contrato" é o mesmo modelo no
 * mesmo acompanhamento: regerar troca a linha, e o que já esperava antes de ligar continua sem ir. Também exige nunca
 * ter enviado este documento e nenhum contrato do acompanhamento em geração (assim vai uma mensagem só).
 */
const automatic: SQL[] = [
  sql`exists (select 1 from clinic_whatsapp w where w.tenant_id = ${followupContracts.tenantId} and w.auto_contract and (
    exists (
      select 1 from followup_contracts earlier
      join whatsapp_contract_deliveries d on d.tenant_id = earlier.tenant_id and d.followup_contract_id = earlier.id
      where earlier.tenant_id = ${followupContracts.tenantId} and earlier.followup_id = ${followupContracts.followupId} and earlier.contract_id = ${followupContracts.contractId}
        -- Na dúvida o link pode estar com o paciente.
        and (d.sent_at is not null or d.status = 'sending' or d.error_code in ('timeout', 'unconfirmed', 'error', 'interrupted'))
    ) or (
      -- Pronto para assinar é ter o processo e o documento; o PDF antigo não tem documento, e \`greatest\` ignora o nulo.
      select min(greatest(sp.created_at, ad.created_at)) from followup_contracts version
      join signature_processes sp on sp.tenant_id = version.tenant_id and sp.followup_contract_id = version.id
      left join applied_documents ad on ad.tenant_id = version.tenant_id and ad.followup_contract_id = version.id and not ad.legacy_unsupported
      where version.tenant_id = ${followupContracts.tenantId} and version.followup_id = ${followupContracts.followupId} and version.contract_id = ${followupContracts.contractId}
    ) >= w.auto_contract_since
  ))`,
  sql`not exists (select 1 from whatsapp_contract_deliveries d where d.tenant_id = ${followupContracts.tenantId} and d.followup_contract_id = ${followupContracts.id})`,
  sql`not exists (select 1 from followup_contracts other where other.tenant_id = ${followupContracts.tenantId}
    and other.followup_id = ${followupContracts.followupId} and other.status in ('generating', 'failed'))`,
];

const phoneOf = (tenantId: string, patient: typeof patients.$inferSelect) => patient.phoneCiphertext
  ? normalizeWhatsappPhone(decryptValue({ ciphertext: patient.phoneCiphertext, nonce: patient.phoneNonce!, keyVersion: patient.phoneKeyVersion! }, buildPatientAad(tenantId, patient.id, 'phone', patient.phoneKeyVersion!)))
  : null;

type Pending = Awaited<ReturnType<typeof pendingContracts>>[number];
const codeHash = (phone: string) => hashToken(phone.slice(-4));
/** A página ainda pede os dígitos do telefone de hoje? */
const codeMatches = (contract: Pending, phone: string) => (contract.identity as { phoneLast4Hash?: unknown } | null)?.phoneLast4Hash === codeHash(phone);
/** O telefone mudou e o código antigo já foi usado: trocar mexeria no que ficou registrado. */
const stuck = (contract: Pending, phone: string) => contract.started && !codeMatches(contract, phone);

/** Os acompanhamentos com contrato a enviar sozinho, um por mensagem. Sem telefone utilizável ficam de fora. */
export async function listAutomaticContracts(tenantId: string) {
  const rows = await pendingContracts(getDatabase(), tenantId, ...automatic);
  const allowed = new Map<string, boolean>();
  const found = new Map<string, { followupId: string; phone: string }>();
  for (const row of rows) {
    const feature = OFFER_FEATURES[row.offerType as keyof typeof OFFER_FEATURES];
    if (feature && !allowed.has(feature)) allowed.set(feature, await hasEntitlement(tenantId, feature));
    if (feature && !allowed.get(feature)) continue;
    const phone = phoneOf(tenantId, row.patient);
    if (phone && !stuck(row, phone)) found.set(row.followupId, { followupId: row.followupId, phone });
  }
  return [...found.values()];
}

export const contractTemplate = async (tenantId: string) => (await listMessageTemplates(tenantId)).templates.find((entry) => entry.kind === 'contract')!.body;

type Claim = {
  followupId: string;
  /** Só no envio pelo botão: um contrato, mesmo já enviado. Sem ele, vão todos os que a rodada ainda não mandou. */
  contractId?: string;
  /** Quem apertou o botão. */
  actorUserId?: string;
  phone: string;
  /** `null`: o número não tem WhatsApp. Fica registrado como falho, sem link. */
  recipient: string | null;
  clinicName: string;
  template: string;
  now: Date;
};

/**
 * Confere de novo, reserva o envio e gera os links na mesma transação, com o acompanhamento travado. `null` se não há
 * mais o que enviar.
 */
export async function claimContracts(tenantId: string, { followupId, contractId, actorUserId, phone, recipient, clinicName, template, now }: Claim) {
  return getDatabase().transaction(async (tx) => {
    // A mesma ordem da assinatura: acompanhamento, depois contratos.
    await tx.execute(sql`select id from followups where tenant_id = ${tenantId} and id = ${followupId} for update`);
    await tx.execute(sql`select id from followup_contracts where tenant_id = ${tenantId} and followup_id = ${followupId} order by id for update`);
    const pending = await pendingContracts(tx, tenantId, eq(followupContracts.followupId, followupId),
      ...(contractId ? [eq(followupContracts.id, contractId)] : automatic));
    // O telefone mudou depois da consulta: a próxima tentativa consulta o novo.
    if (!pending.length || phoneOf(tenantId, pending[0]!.patient) !== phone) return null;
    // Abriram com o código antigo enquanto o número era consultado.
    if (contractId && stuck(pending[0]!, phone)) throw phoneChanged();
    const sendable = pending.filter((contract) => !stuck(contract, phone));
    if (!sendable.length) return null;
    const state = recipient ? { status: 'sending', errorCode: null } : { status: 'failed', errorCode: 'no_whatsapp' };
    const insert = tx.insert(whatsappContractDeliveries)
      .values(sendable.map((contract) => ({ tenantId, followupContractId: contract.id, ...state, createdAt: now, updatedAt: now })));
    const reserved = await (contractId
      ? insert.onConflictDoUpdate({ target: [whatsappContractDeliveries.tenantId, whatsappContractDeliveries.followupContractId], set: { ...state, updatedAt: now } })
      : insert.onConflictDoNothing()).returning({ id: whatsappContractDeliveries.followupContractId });
    const claimed = sendable.filter((contract) => reserved.some((row) => row.id === contract.id));
    if (!claimed.length || !recipient) return null;
    const links = [];
    for (const contract of claimed) {
      if (!codeMatches(contract, phone)) {
        // Nada foi feito com o código antigo: passa a valer o do número para onde o link vai. O registro não leva telefone.
        await tx.update(signatureParticipants).set({ identitySnapshot: { ...(contract.identity as object), phoneLast4Hash: codeHash(phone) }, updatedAt: new Date() })
          .where(and(eq(signatureParticipants.tenantId, tenantId), eq(signatureParticipants.id, contract.participantId), eq(signatureParticipants.status, 'pending')));
        await tx.insert(signatureEvents).values({
          tenantId, participantId: contract.participantId, type: 'phone_updated',
          metadata: { followupContractId: contract.id, channel: 'whatsapp', actor: { role: 'clinic' }, ...(actorUserId ? { userId: actorUserId } : {}) },
        });
      }
      const token = randomBytes(32).toString('base64url');
      const tokenHash = hashToken(token);
      await tx.insert(signatureTokens).values({ tenantId, participantId: contract.participantId, tokenHash, expiresAt: new Date(Date.now() + LINK_MS) });
      links.push({ title: contract.title, url: appUrl(`/assinatura/${token}`).toString(), tokenHash });
    }
    return {
      recipient,
      contractIds: claimed.map((contract) => contract.id),
      tokenHashes: links.map((link) => link.tokenHash),
      text: fillMessageTemplate(template, {
        paciente: claimed[0]!.patient.fullName.trim().split(/\s+/)[0],
        clinica: clinicName,
        link: contractLinks(links),
      }),
    };
  });
}

export type ContractMessage = NonNullable<Awaited<ReturnType<typeof claimContracts>>>;

/**
 * Grava como o envio terminou. Na falha certa os links gerados para ele são revogados: não chegaram a ninguém. Na
 * dúvida ficam, porque o paciente pode tê-los recebido.
 */
export async function finishContracts(tenantId: string, message: ContractMessage, result: Awaited<ReturnType<typeof trySend>>, now: Date) {
  const database = getDatabase();
  if (!result.sent && result.definite) {
    await database.update(signatureTokens).set({ revokedAt: new Date() })
      .where(and(eq(signatureTokens.tenantId, tenantId), inArray(signatureTokens.tokenHash, message.tokenHashes), isNull(signatureTokens.revokedAt)));
  }
  await database.update(whatsappContractDeliveries)
    .set({ status: result.sent ? 'sent' : 'failed', errorCode: result.sent ? null : result.errorCode, updatedAt: now, ...(result.sent ? { sentAt: now } : {}) })
    .where(and(eq(whatsappContractDeliveries.tenantId, tenantId), inArray(whatsappContractDeliveries.followupContractId, message.contractIds)));
}

/** Envia agora o link de um contrato, a pedido da equipe: a qualquer hora e mesmo que já tenha sido enviado. */
export async function sendContractByWhatsapp(tenantId: string, contractId: string, actorUserId: string) {
  const [contract] = isUuid(contractId)
    ? await getDatabase().select({ followupId: followupContracts.followupId }).from(followupContracts)
      .where(and(eq(followupContracts.tenantId, tenantId), eq(followupContracts.id, contractId)))
    : [];
  if (!contract) throw notFound();
  await requireEntitlement(tenantId, WHATSAPP_FEATURE);
  await requireEntitlement(tenantId, SIGNATURE_FEATURE);
  const config = wuzapiConfig();
  if (!config || !(await readWhatsapp(tenantId))) throw notConnected();

  const sent = await withSendTurn(tenantId, async () => {
    const database = getDatabase();
    const [pending] = await pendingContracts(database, tenantId, eq(followupContracts.id, contractId));
    if (!pending) throw notPending();
    const [previous] = await database.select().from(whatsappContractDeliveries)
      .where(and(eq(whatsappContractDeliveries.tenantId, tenantId), eq(whatsappContractDeliveries.followupContractId, contractId)));
    if (previous && Math.abs(Date.now() - previous.updatedAt.getTime()) < REPEAT_GUARD_MS) {
      if (previous.status === 'sent') return { status: 'sent' as const, sentAt: previous.sentAt! };
      if (previous.status === 'failed' && DOUBT.includes(previous.errorCode ?? '')) throw unconfirmed();
    }
    const phone = phoneOf(tenantId, pending.patient);
    if (!phone) throw failure('O paciente não tem um telefone que receba WhatsApp. Confira o cadastro.', 409, 'PATIENT_PHONE_MISSING');
    if (stuck(pending, phone)) throw phoneChanged();
    const row = await readWhatsapp(tenantId);
    if (!row) throw notConnected();
    // Só conta o que vai falar com o WhatsApp: clique repetido e pedido impedido não gastam o limite.
    if (manualLimit(tenantId) !== null) throw failure('Muitos envios seguidos. Aguarde alguns minutos e tente novamente.', 429, 'RATE_LIMITED');
    const seen = await readSession(config, row, { qr: false });
    await recordSession(row, seen);
    if (seen.state === 'unavailable') throw unavailable();
    if (seen.state !== 'connected') throw notConnected();
    const token = whatsappToken(row);
    const recipient = await findRecipient(config, token, phone).catch((error) => {
      throw error instanceof WuzapiError ? unavailable() : error;
    });
    const [clinic] = await database.select({ name: tenants.name }).from(tenants).where(eq(tenants.id, tenantId));
    const message = await claimContracts(tenantId, {
      followupId: contract.followupId, contractId, actorUserId, phone, recipient, clinicName: clinic!.name, template: await contractTemplate(tenantId), now: new Date(),
    });
    if (!recipient) throw failure('O telefone do paciente não tem WhatsApp. Confira o cadastro.', 409, 'NO_WHATSAPP');
    if (!message) throw notPending();
    const result = await trySend(config, token, message.recipient, message.text);
    const now = new Date();
    await finishContracts(tenantId, message, result, now);
    if (!result.sent) throw result.definite ? unavailable('O WhatsApp não enviou a mensagem. Tente de novo.') : unconfirmed();
    return { status: 'sent' as const, sentAt: now };
  });
  if (sent === SEND_BUSY) throw unavailable('O WhatsApp está enviando outra mensagem. Tente de novo em instantes.');
  return sent;
}
