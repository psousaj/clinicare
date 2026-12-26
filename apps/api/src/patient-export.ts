/**
 * Exportação dos dados do paciente (LGPD, spec I): um ZIP com `dados.json`, `resumo.html` e os arquivos.
 *
 * O banco é lido numa única transação só de leitura, e todo campo protegido é decifrado ali: se algum não abrir, nada
 * é enviado. Depois dela os arquivos são lidos um a um, na ordem em que quem baixa pede.
 *
 * Cada objeto do JSON é montado campo a campo. Nunca espalhe a linha do banco (`...row`): coluna nova não pode vazar
 * sozinha. Ids internos não saem; os registros se referem uns aos outros por `número`.
 */
import { createHash } from 'node:crypto';
import { and, asc, eq, inArray, isNull, or } from 'drizzle-orm';
import { applicationAmount, applicationSide, applicationTotals, APPLICATION_VIEW_NAMES } from '@clinicare/config/application-map';
import {
  appliedAnamneses, appliedAnamnesisNotes, appliedDocumentRevisions, appliedDocuments, appointmentConfirmations, appointmentItems, appointments,
  attendanceApplications, attendancePhotos, attendances, buildProtectedAad, clinicalNotes, crmOpportunities, crmOpportunityEvents, decryptValue, followupContracts, followupItems, followups,
  getDatabase, patientAttachments, patientPendingOperations, patientProblems, patients, paymentRelations, payments, procedures, recoveryActions, signatureEvents,
  signatureEvidence, signatureExternalAttempts, signatureExternalReceipts, signatureOperations, signatureParticipants,
  signaturePreviewCandidates, signatureProcesses, signatureRevisions, signatureTokens, tenants, publicConsents, quotes, whatsappContractDeliveries, whatsappDeliveries,
} from '@clinicare/db';
import type { ApplicationContent } from './application-map';
import type { ClinicSession } from './auth-routes';
import { civilDateOf, clinicTimeZone } from './civil-date';
import { revealVoidReason } from './clinical-notes';
import { recordClinicAudit } from './clinic-audit';
import { decryptMaterializationContext } from './contract-materialization';
import { revealOpportunityField } from './crm';
import { inspectImage } from './images';
import { planOf, quoteAcceptance, quoteItems, quoteMessage, snapshotOf } from './quotes';
import { loadSchedules } from './installment-store';
import { settle } from './installments';
import { ATTACHMENT_TYPES, CATEGORY_NAMES, revealDeleteReason, revealOriginalName, revealTitle } from './patient-attachments';
import { logger } from './logger';
import { renderPatientHtml, type PatientExportData } from './patient-export-html';
import { MARITAL_STATUS_WORDING } from './contract-values';
import { isUuid, patientResponse } from './patients';
import { permissionError } from './permissions';
import { memberNames } from './professionals';
import { downloadObjectBytes } from './storage';
import { createZipStream, type ZipEntry } from './zip-stream';

type Database = ReturnType<typeof getDatabase>;
type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];
type PatientRow = typeof patients.$inferSelect;
type Followup = typeof followups.$inferSelect;
type Appointment = typeof appointments.$inferSelect;

type PlannedFile = {
  kind: 'foto' | 'contrato' | 'anexo';
  /** Só para o log: id do registro no banco, nunca a chave do objeto. */
  recordId: string;
  /** Caminho no ZIP sem a extensão, que sai do conteúdo. */
  base: string;
  description: string;
  objectKey: string;
  /** Conferência dos arquivos com resumo gravado (contratos). */
  expected?: { hash: string | null; size: number | null };
  target: Record<string, unknown>;
  field: string;
};

type Context = {
  tx: Transaction;
  tenantId: string;
  patient: PatientRow;
  actorUserId: string;
  followups: Followup[];
  appointments: Appointment[];
  followupNumber: (id: string | null) => number | null;
  appointmentNumber: (id: string | null) => number | null;
  addFile: (file: Omit<PlannedFile, 'base'> & { folder: 'fotos' | 'contratos' | 'anexos'; stem: string; suffix?: string }) => void;
  nextNumber: (key: string) => number;
};

/**
 * De quem falam as seções do funil: o paciente, ou (`patient: null`, na exportação da clínica) os interessados que não
 * viraram paciente.
 */
type Owner = Omit<Context, 'patient'> & { patient: PatientRow | null };
const ofOwner = (ctx: Owner, column: typeof crmOpportunities.patientId | typeof recoveryActions.patientId | typeof appointments.patientId | typeof appliedAnamneses.patientId) =>
  ctx.patient ? eq(column, ctx.patient.id) : isNull(column);

export const iso = (value: Date | null | undefined) => value?.toISOString() ?? null;
const currency = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
export const money = (cents: number) => ({ centavos: cents, formatado: currency.format(cents / 100).replaceAll('\u00a0', ' ') });
const brDate = (value: Date) => civilDateOf(value).split('-').reverse().join('/');
export const translate = (labels: Record<string, string>, value: string | null) => (value === null ? null : labels[value] ?? value);
const numbering = (rows: Array<{ id: string }>) => {
  const numbers = new Map(rows.map((row, index) => [row.id, index + 1]));
  return (id: string | null) => (id ? numbers.get(id) ?? null : null);
};
const groupBy = <T>(rows: T[], key: (row: T) => string) => {
  const groups = new Map<string, T[]>();
  for (const row of rows) groups.set(key(row), [...(groups.get(key(row)) ?? []), row]);
  return groups;
};
/** Só [a-z0-9-], para o nome servir em qualquer sistema e nunca sair da pasta. */
export const slug = (value: string) => value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 60).replace(/^-+|-+$/g, '') || 'arquivo';

// Campos protegidos

function unreadable(ctx: Pick<Context, 'tenantId'>, table: string, recordId: string, column: string) {
  logger.error('patient_export.unreadable_field', { tenantId: ctx.tenantId, table, recordId, column });
  return Object.assign(new Error('Não foi possível ler um dado protegido deste paciente. A exportação não foi gerada.'), { status: 500, code: 'PATIENT_EXPORT_UNREADABLE_DATA' });
}

/** Decifra ou interrompe: um dado que não abre nunca vira um campo vazio. */
function open(ctx: Pick<Context, 'tenantId'>, table: string, row: object, column: string, recordId = (row as { id: string }).id): string | null {
  const values = row as Record<string, unknown>;
  const ciphertext = values[`${column}Ciphertext`] as string | null;
  if (ciphertext === null) return null;
  const nonce = values[`${column}Nonce`] as string | null;
  const keyVersion = values[`${column}KeyVersion`] as number | null;
  try {
    if (!nonce || !keyVersion) throw new Error('Incomplete encrypted value.');
    return decryptValue({ ciphertext, nonce, keyVersion }, buildProtectedAad(ctx.tenantId, table, recordId, column, keyVersion));
  } catch {
    throw unreadable(ctx, table, recordId, column);
  }
}

function openJson(ctx: Pick<Context, 'tenantId'>, table: string, row: { id: string }, column: string): unknown {
  const value = open(ctx, table, row, column);
  if (value === null) return null;
  // Dados de atendimento gravados como texto ficam como estão.
  try { return JSON.parse(value); } catch { return value; }
}

// Perguntas e respostas

type FormField = { title?: unknown; description?: unknown; 'x-kind'?: unknown; 'x-visibleWhen'?: { field?: unknown; equals?: unknown } };

const answerValue = (value: unknown): unknown => {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value === 'boolean') return value ? 'Sim' : 'Não';
  if (Array.isArray(value)) return value.map(answerValue);
  return typeof value === 'object' ? JSON.stringify(value) : value;
};

/** Junta cada resposta à pergunta do formulário congelado, na ordem em que foi exibido. */
export function questionnaire(schema: unknown, answers: unknown) {
  if (answers !== null && (typeof answers !== 'object' || Array.isArray(answers))) return [{ pergunta: 'Resposta', resposta: answerValue(answers) }];
  const values = (answers ?? {}) as Record<string, unknown>;
  const form = (schema ?? {}) as { properties?: Record<string, FormField>; 'x-propertyOrder'?: unknown };
  const properties = form.properties ?? {};
  const order = Array.isArray(form['x-propertyOrder']) ? form['x-propertyOrder'] : [];
  const rank = (key: string) => (order.indexOf(key) + 1 || Number.MAX_SAFE_INTEGER);
  const keys = Object.keys(properties).sort((a, b) => rank(a) - rank(b));
  const asked = keys.flatMap((key): Array<Record<string, unknown>> => {
    const field = properties[key]!;
    const question = typeof field.title === 'string' && field.title.trim() ? field.title : key;
    const explanation = typeof field.description === 'string' && field.description.trim() ? field.description : null;
    if (field['x-kind'] === 'notice') return [{ pergunta: question, textoInformativo: explanation }];
    const answered = Object.hasOwn(values, key);
    // Pergunta condicional que não chegou a aparecer não entra.
    const condition = field['x-visibleWhen'];
    if (!answered && typeof condition?.field === 'string' && Object.hasOwn(properties, condition.field) && values[condition.field] !== condition.equals) return [];
    return [{ pergunta: question, ...(explanation ? { explicação: explanation } : {}), resposta: answered ? answerValue(values[key]) : null }];
  });
  const extra = Object.keys(values).filter((key) => !Object.hasOwn(properties, key)).map((key) => ({ pergunta: key, resposta: answerValue(values[key]) }));
  return [...asked, ...extra];
}

// Assinatura

const DEVICE_FIELDS: Array<[string, string]> = [
  ['userAgent', 'navegador'], ['vendor', 'fabricanteDoNavegador'], ['platform', 'sistema'], ['languages', 'idiomas'],
  ['timezone', 'fusoHorário'], ['screenResolution', 'resoluçãoDaTela'], ['deviceMemory', 'memóriaEmGb'], ['hardwareConcurrency', 'processadores'],
];

/**
 * Lista fechada do que identifica o aparelho para uma pessoa. A coleta também guarda identificador e resumos técnicos
 * (visitorId, canvas, áudio), que são hashes e não saem.
 */
export function device(attributes: unknown) {
  if (!attributes || typeof attributes !== 'object') return null;
  const source = attributes as Record<string, unknown>;
  const result: Record<string, unknown> = {};
  for (const [key, name] of DEVICE_FIELDS) {
    const value = source[key];
    const simple = (Array.isArray(value) ? value.flat(2) : [value]).filter((item) => typeof item === 'string' || typeof item === 'number');
    if (simple.length) result[name] = simple.join(', ').slice(0, 300);
  }
  return Object.keys(result).length ? result : null;
}
const fingerprintDevice = (fingerprint: unknown) => device((fingerprint as { attributes?: unknown } | null)?.attributes);

function position(placement: unknown) {
  const value = placement as { pageIndex?: unknown; x?: unknown; y?: unknown; width?: unknown; height?: unknown } | null;
  if (!value || typeof value.pageIndex !== 'number') return null;
  const number = (item: unknown) => (typeof item === 'number' ? item : null);
  return { página: value.pageIndex + 1, horizontal: number(value.x), vertical: number(value.y), largura: number(value.width), altura: number(value.height) };
}

const METHODS = { local_handwritten: 'assinatura desenhada na plataforma', govbr_external: 'assinatura GOV.BR' };
const SIGNATURE_STATUS = { pending: 'pendente', signed: 'assinada', revoked: 'revogada', completed: 'concluído', cancelled: 'cancelado' };
const OPERATION_STATUS = { prepared: 'iniciada e não concluída', confirmed: 'confirmada', stale: 'desatualizada', rejected: 'recusada' };
const ATTEMPT_STATUS = { reserved: 'documento baixado e não devolvido', return_received: 'documento devolvido e não confirmado', completed: 'concluída', cancelled: 'cancelada', expired: 'expirada' };
const VALIDATION_STATUS = { validated: 'validada', invalid: 'inválida', unsupported: 'não suportada', indeterminate: 'indeterminada' };
const EVIDENCE_EVENTS = { local_confirmation: 'confirmação da assinatura', external_export: 'download para assinar no GOV.BR', external_import: 'envio do documento assinado', external_accept: 'confirmação da assinatura GOV.BR' };
const SIGNATURE_EVENTS = { signed: 'assinatura confirmada', stale: 'tentativa desatualizada', rejected: 'tentativa recusada', completed: 'processo concluído', cancelled: 'assinatura cancelada', external_cancelled: 'tentativa GOV.BR cancelada', phone_updated: 'telefone de confirmação atualizado', revalidation_failed: 'conferência da assinatura externa falhou' };

/**
 * Registros da assinatura de um papel, por contrato aplicado. Na pasta do paciente só entram os dele; os do
 * representante da clínica, só na exportação da clínica.
 */
export async function signaturesByContract(ctx: Pick<Context, 'tx' | 'tenantId'>, contractIds: string[], role: 'patient' | 'professional') {
  const { tx, tenantId } = ctx;
  const result = new Map<string, unknown>();
  if (!contractIds.length) return result;
  const processes = await tx.select().from(signatureProcesses).where(and(eq(signatureProcesses.tenantId, tenantId), inArray(signatureProcesses.followupContractId, contractIds)));
  if (!processes.length) return result;
  const participants = await tx.select().from(signatureParticipants).where(and(eq(signatureParticipants.tenantId, tenantId), inArray(signatureParticipants.processId, processes.map((row) => row.id)), eq(signatureParticipants.role, role)));
  if (!participants.length) return result;
  const ids = participants.map((row) => row.id);
  const tokens = await tx.select().from(signatureTokens).where(and(eq(signatureTokens.tenantId, tenantId), inArray(signatureTokens.participantId, ids))).orderBy(asc(signatureTokens.createdAt));
  const operations: any[] = await tx.select().from(signatureOperations).where(and(eq(signatureOperations.tenantId, tenantId), inArray(signatureOperations.participantId, ids))).orderBy(asc(signatureOperations.createdAt));
  const revisions: any[] = await tx.select().from(signatureRevisions).where(and(eq(signatureRevisions.tenantId, tenantId), inArray(signatureRevisions.participantId, ids))).orderBy(asc(signatureRevisions.revision));
  const evidence: any[] = await tx.select().from(signatureEvidence).where(and(eq(signatureEvidence.tenantId, tenantId), inArray(signatureEvidence.participantId, ids))).orderBy(asc(signatureEvidence.observedAt));
  const attempts: any[] = await tx.select().from(signatureExternalAttempts).where(and(eq(signatureExternalAttempts.tenantId, tenantId), inArray(signatureExternalAttempts.participantId, ids))).orderBy(asc(signatureExternalAttempts.createdAt));
  const receipts: any[] = attempts.length
    ? await tx.select().from(signatureExternalReceipts).where(and(eq(signatureExternalReceipts.tenantId, tenantId), inArray(signatureExternalReceipts.attemptId, attempts.map((row) => row.id)))).orderBy(asc(signatureExternalReceipts.receivedAt))
    : [];
  const previews: any[] = await tx.select().from(signaturePreviewCandidates).where(and(eq(signaturePreviewCandidates.tenantId, tenantId), inArray(signaturePreviewCandidates.participantId, ids))).orderBy(asc(signaturePreviewCandidates.createdAt));
  const events = await tx.select().from(signatureEvents).where(and(eq(signatureEvents.tenantId, tenantId), inArray(signatureEvents.participantId, ids))).orderBy(asc(signatureEvents.occurredAt));

  for (const participant of participants) {
    const process = processes.find((row) => row.id === participant.processId)!;
    const own = <T extends { participantId: string }>(rows: T[]) => rows.filter((row) => row.participantId === participant.id);
    const snapshot = participant.identitySnapshot as { fullName?: unknown; name?: unknown } | null;
    result.set(process.followupContractId, {
      situaçãoDoProcesso: translate(SIGNATURE_STATUS, process.status),
      iniciadoEm: iso(process.createdAt),
      // O retrato do representante guarda `name`; o do paciente, `fullName`.
      nomeRegistrado: [snapshot?.fullName, snapshot?.name].find((value): value is string => typeof value === 'string') ?? null,
      situação: translate(SIGNATURE_STATUS, participant.status),
      assinadoEm: iso(participant.signedAt),
      linksDeAssinatura: own(tokens).map((row) => ({
        criadoEm: iso(row.createdAt),
        expiraEm: iso(row.expiresAt),
        encerradoEm: iso(row.revokedAt),
        telefoneConfirmadoEm: iso(row.phoneVerifiedAt),
        tentativasErradasDeTelefone: row.phoneVerificationAttempts,
        bloqueadoAté: iso(row.phoneLockedUntil),
      })),
      registros: own(evidence).map((row) => ({
        evento: translate(EVIDENCE_EVENTS, row.eventType),
        registradoEm: iso(row.observedAt),
        endereçoDeIp: row.observedIp,
        dispositivo: device(row.attributes),
      })),
      envios: own(operations).map((row) => ({
        meio: translate(METHODS, row.method),
        situação: translate(OPERATION_STATUS, row.status),
        iniciadoEm: iso(row.createdAt),
        confirmadoEm: iso(row.confirmedAt),
        textoDeAceite: row.acceptanceText,
        posiçãoNoDocumento: position(row.placement),
        endereçoDeIp: row.observedIp,
        dispositivo: fingerprintDevice(row.fingerprint),
      })),
      assinaturasRegistradas: own(revisions).map((row) => {
        // A evidência é cifrada com o participante, não com a própria linha.
        const stored = open(ctx, 'signature_revisions', row, 'evidence', participant.id);
        let acceptance: string | null = null;
        if (stored !== null) {
          try { acceptance = (JSON.parse(stored) as { acceptanceText?: string }).acceptanceText ?? null; } catch { throw unreadable(ctx, 'signature_revisions', row.id, 'evidence'); }
        }
        return { meio: translate(METHODS, row.method), registradaEm: iso(row.createdAt), textoDeAceite: acceptance, posiçãoNoDocumento: position(row.placement) };
      }),
      assinaturaExterna: own(attempts).map((row) => ({
        situação: translate(ATTEMPT_STATUS, row.lifecycleStatus),
        documentoBaixadoEm: iso(row.exportedAt),
        documentoDevolvidoEm: iso(row.importedAt),
        concluídaEm: iso(row.completedAt),
        canceladaEm: iso(row.cancelledAt),
        dispositivoNoDownload: fingerprintDevice(row.exportFingerprint),
        dispositivoNoEnvio: fingerprintDevice(row.importFingerprint),
        recebimentos: receipts.filter((receipt) => receipt.attemptId === row.id).map((receipt) => ({
          recebidoEm: iso(receipt.receivedAt),
          validação: translate(VALIDATION_STATUS, receipt.validationStatus),
          // Sem validação, o certificado pode ser de outra pessoa.
          ...(receipt.validationStatus === 'validated' ? { nomeNoCertificado: typeof receipt.signerIdentity?.commonName === 'string' ? receipt.signerIdentity.commonName : null } : {}),
        })),
      })),
      prévias: own(previews).map((row) => ({ geradaEm: iso(row.createdAt), posiçãoNoDocumento: position(row.placement), dispositivo: fingerprintDevice(row.fingerprint) })),
      eventos: own(events).map((row) => ({ evento: translate(SIGNATURE_EVENTS, row.type), ocorridoEm: iso(row.occurredAt) })),
    });
  }
  return result;
}

// Seções. Cada uma lê o que é seu, sempre por clínica e paciente, e devolve uma chave do `dados.json`.

async function registration(ctx: Context) {
  let values: ReturnType<typeof patientResponse>;
  try {
    values = patientResponse(ctx.patient, ctx.actorUserId);
  } catch {
    throw unreadable(ctx, 'patients', ctx.patient.id, 'registration');
  }
  return {
    nomeCompleto: values.fullName,
    email: values.email,
    telefone: values.phone,
    cpf: values.cpf,
    rg: values.rg,
    endereço: values.address,
    estadoCivil: values.maritalStatus && MARITAL_STATUS_WORDING[values.maritalStatus],
    profissão: values.profession,
    dataDeNascimento: values.birthDate,
    observações: values.notes ?? null,
    situação: ctx.patient.deletedAt ? 'desativado' : 'ativo',
    desativadoEm: iso(ctx.patient.deletedAt),
    cadastradoEm: iso(ctx.patient.createdAt),
    atualizadoEm: iso(ctx.patient.updatedAt),
  };
}

async function pendingOperations(ctx: Context) {
  const rows = await ctx.tx.select().from(patientPendingOperations)
    .where(and(eq(patientPendingOperations.tenantId, ctx.tenantId), eq(patientPendingOperations.patientId, ctx.patient.id))).orderBy(asc(patientPendingOperations.createdAt));
  return rows.map((row) => ({ tipo: row.kind, criadaEm: iso(row.createdAt), resolvidaEm: iso(row.resolvedAt) }));
}

async function schedule(ctx: Context) {
  const { tx, tenantId } = ctx;
  const items = ctx.appointments.length
    ? await tx.select().from(appointmentItems).where(and(eq(appointmentItems.tenantId, tenantId), inArray(appointmentItems.appointmentId, ctx.appointments.map((row) => row.id)))).orderBy(asc(appointmentItems.createdAt), asc(appointmentItems.id))
    : [];
  const names = await memberNames(tx, ctx.appointments.map((row) => row.professionalUserId));
  return ctx.appointments.map((row) => ({
    número: ctx.appointmentNumber(row.id),
    início: iso(row.startsAt),
    fim: iso(row.endsAt),
    situação: translate({ planned: 'agendado', confirmed: 'atendimento realizado', rescheduled: 'remarcado', cancelled: 'cancelado', no_show: 'não compareceu' }, row.status),
    chegadaEm: iso(row.arrivedAt),
    ...(row.fitIn ? { marcadoComoEncaixe: true } : {}),
    motivoDaFalta: row.noShowReason,
    excluídoEm: iso(row.deletedAt),
    profissional: names.get(row.professionalUserId!) ?? null,
    observações: open(ctx, 'appointments', row, 'notes'),
    procedimentos: items.filter((item) => item.appointmentId === row.id).map((item) => ({
      nome: item.procedureName,
      quantidade: item.quantity,
      minutosPorSessão: item.minutesEach,
      situação: translate({ pending: 'pendente', selected: 'selecionado', confirmed: 'realizado', deselected: 'não realizado', cancelled: 'cancelado' }, item.confirmationStatus),
      acompanhamento: ctx.followupNumber(item.followupId),
    })),
    agendadoEm: iso(row.createdAt),
    atualizadoEm: iso(row.updatedAt),
  }));
}

const WHATSAPP_STATUSES = { sending: 'não concluído', sent: 'enviada', failed: 'não enviada ou sem confirmação de envio' };

/** O que o sistema enviou pelo WhatsApp da clínica (ADR 0028 e 0029). Telefone, link e texto não são guardados. */
async function whatsappSends(ctx: Context) {
  const rows = ctx.appointments.length
    ? await ctx.tx.select().from(whatsappDeliveries)
      .where(and(eq(whatsappDeliveries.tenantId, ctx.tenantId), inArray(whatsappDeliveries.appointmentId, ctx.appointments.map((row) => row.id))))
      .orderBy(asc(whatsappDeliveries.createdAt), asc(whatsappDeliveries.startsAt))
    : [];
  const contracts = ctx.followups.length
    ? await ctx.tx.select({ send: whatsappContractDeliveries, followupId: followupContracts.followupId, title: followupContracts.titleSnapshot })
      .from(whatsappContractDeliveries)
      .innerJoin(followupContracts, and(eq(followupContracts.tenantId, whatsappContractDeliveries.tenantId), eq(followupContracts.id, whatsappContractDeliveries.followupContractId)))
      .where(and(eq(whatsappContractDeliveries.tenantId, ctx.tenantId), inArray(followupContracts.followupId, ctx.followups.map((row) => row.id))))
      .orderBy(asc(whatsappContractDeliveries.createdAt), asc(followupContracts.titleSnapshot), asc(followupContracts.id))
    : [];
  return [
    ...rows.map((row) => ({
      agendamento: ctx.appointmentNumber(row.appointmentId),
      horárioAvisado: iso(row.startsAt),
      situação: translate(WHATSAPP_STATUSES, row.status),
      registradoEm: iso(row.createdAt),
    })),
    ...contracts.map(({ send, followupId, title }) => ({
      acompanhamento: ctx.followupNumber(followupId),
      linkDeAssinaturaDoContrato: title,
      situação: translate(WHATSAPP_STATUSES, send.status),
      últimoEnvioEm: iso(send.sentAt),
      registradoEm: iso(send.createdAt),
    })),
  ];
}

async function confirmations(ctx: Context) {
  if (!ctx.appointments.length) return [];
  // Colunas escolhidas: o resumo do token nem é lido.
  const rows = await ctx.tx.select({
    appointmentId: appointmentConfirmations.appointmentId, createdAt: appointmentConfirmations.createdAt, updatedAt: appointmentConfirmations.updatedAt,
    expiresAt: appointmentConfirmations.expiresAt, confirmedAt: appointmentConfirmations.confirmedAt, revokedAt: appointmentConfirmations.revokedAt,
  }).from(appointmentConfirmations)
    .where(and(eq(appointmentConfirmations.tenantId, ctx.tenantId), inArray(appointmentConfirmations.appointmentId, ctx.appointments.map((row) => row.id))))
    .orderBy(asc(appointmentConfirmations.createdAt), asc(appointmentConfirmations.id));
  return rows.map((row) => ({
    agendamento: ctx.appointmentNumber(row.appointmentId),
    primeiroLinkGeradoEm: iso(row.createdAt),
    // Ao invalidar, `updatedAt` passa a ser a hora da invalidação e a do último link se perde.
    ...(row.revokedAt ? {} : { linkAtualGeradoEm: iso(row.updatedAt) }),
    válidoAté: iso(row.expiresAt),
    confirmadoPeloPacienteEm: iso(row.confirmedAt),
    invalidadoEm: iso(row.revokedAt),
  }));
}

const PHASES = { before: 'antes', during: 'durante', after: 'depois' };

/** O mapa de aplicações do atendimento, por extenso. Sem pontos, a chave nem aparece. */
function applicationRecords(ctx: Context, rows: Array<typeof attendanceApplications.$inferSelect>) {
  if (!rows.length) return {};
  const points = rows.map((row) => openJson(ctx, 'attendance_applications', row, 'content') as ApplicationContent);
  return {
    mapaDeAplicações: {
      totaisDeAplicação: applicationTotals(points).map((total) => ({ produto: total.product, quantidade: applicationAmount(total.quantity, total.unit), pontos: total.points })),
      pontosDeAplicação: points.map((point, index) => ({
        ponto: index + 1,
        vista: APPLICATION_VIEW_NAMES[point.view],
        lado: applicationSide(point.view, point.x),
        posição: `${Math.round(point.x / 100)}% da largura, ${Math.round(point.y / 100)}% da altura`,
        produto: point.product,
        quantidade: applicationAmount(point.quantity, point.unit),
        lote: point.lot ?? null,
        observação: point.note ?? null,
      })),
    },
  };
}

async function visits(ctx: Context) {
  const { tx, tenantId } = ctx;
  const rows = await tx.select().from(attendances)
    .where(and(eq(attendances.tenantId, tenantId), eq(attendances.patientId, ctx.patient.id))).orderBy(asc(attendances.performedAt), asc(attendances.id));
  const photos = rows.length
    ? await tx.select().from(attendancePhotos).where(and(eq(attendancePhotos.tenantId, tenantId), inArray(attendancePhotos.attendanceId, rows.map((row) => row.id)))).orderBy(asc(attendancePhotos.createdAt), asc(attendancePhotos.id))
    : [];
  const byAttendance = groupBy(photos, (photo) => photo.attendanceId);
  const applications = rows.length
    ? await tx.select().from(attendanceApplications).where(and(eq(attendanceApplications.tenantId, tenantId), inArray(attendanceApplications.attendanceId, rows.map((row) => row.id)))).orderBy(asc(attendanceApplications.position))
    : [];
  const points = groupBy(applications, (point) => point.attendanceId);
  const names = await memberNames(tx, rows.map((row) => row.performedByUserId));
  return rows.map((row, index) => ({
    número: index + 1,
    realizadoEm: iso(row.performedAt),
    procedimento: row.procedureName,
    duraçãoEmMinutos: row.durationMinutes,
    situação: row.status === 'cancelled' ? 'cancelado' : 'realizado',
    motivoDoCancelamento: row.cancellationReason,
    profissional: names.get(row.performedByUserId!) ?? null,
    agendamento: ctx.appointmentNumber(row.appointmentId),
    acompanhamento: ctx.followupNumber(row.followupId),
    ficha: questionnaire(row.schemaSnapshot, openJson(ctx, 'attendances', row, 'data')),
    observações: open(ctx, 'attendances', row, 'notes'),
    ...applicationRecords(ctx, points.get(row.id) ?? []),
    fotos: (byAttendance.get(row.id) ?? []).map((photo) => {
      const entry: Record<string, unknown> = {
        momento: translate(PHASES, photo.phase),
        enviadaEm: iso(photo.createdAt),
        observações: open(ctx, 'attendance_photos', photo, 'notes'),
        situação: photo.deletedAt ? 'excluída (o arquivo não é mais mantido)' : 'disponível',
        excluídaEm: iso(photo.deletedAt),
      };
      if (!photo.deletedAt) {
        entry.arquivo = null;
        ctx.addFile({
          kind: 'foto', recordId: photo.id, objectKey: photo.objectKey, target: entry, field: 'arquivo',
          folder: 'fotos', stem: `${civilDateOf(row.performedAt)}-${slug(row.procedureName)}-${PHASES[photo.phase as keyof typeof PHASES] ?? 'foto'}`,
          description: `Foto (${translate(PHASES, photo.phase)}) do atendimento de ${brDate(row.performedAt)}: ${row.procedureName}`,
        });
      }
      return entry;
    }),
    registradoEm: iso(row.createdAt),
    atualizadoEm: iso(row.updatedAt),
  }));
}

async function anamnesisForms(ctx: Context) {
  const { tx, tenantId } = ctx;
  const rows = await tx.select().from(appliedAnamneses)
    .where(and(eq(appliedAnamneses.tenantId, tenantId), eq(appliedAnamneses.patientId, ctx.patient.id))).orderBy(asc(appliedAnamneses.createdAt), asc(appliedAnamneses.id));
  const notes = rows.length
    ? await tx.select().from(appliedAnamnesisNotes).where(and(eq(appliedAnamnesisNotes.tenantId, tenantId), inArray(appliedAnamnesisNotes.appliedAnamnesisId, rows.map((row) => row.id)))).orderBy(asc(appliedAnamnesisNotes.createdAt))
    : [];
  const procedureIds = [...new Set(rows.map((row) => row.procedureId).filter((id): id is string => !!id))];
  const procedureNames = new Map(procedureIds.length
    ? (await tx.select({ id: procedures.id, name: procedures.name }).from(procedures).where(and(eq(procedures.tenantId, tenantId), inArray(procedures.id, procedureIds)))).map((row) => [row.id, row.name])
    : []);
  return rows.map((row) => {
    const answers = openJson(ctx, 'applied_anamneses', row, 'answers');
    const draft = openJson(ctx, 'applied_anamneses', row, 'draft');
    return {
      título: row.titleSnapshot,
      versão: row.version,
      obrigatória: row.required,
      situação: row.submittedAt ? 'respondida' : draft === null ? 'não respondida' : 'rascunho não enviado',
      solicitadaEm: iso(row.createdAt),
      enviadaEm: iso(row.submittedAt),
      válidaAté: iso(row.validUntil),
      acompanhamento: ctx.followupNumber(row.followupId),
      procedimento: row.procedureId ? procedureNames.get(row.procedureId) ?? null : null,
      respostas: questionnaire(row.schemaSnapshot, answers),
      ...(draft === null ? {} : { rascunhoNãoEnviado: questionnaire(row.schemaSnapshot, draft) }),
      observaçõesDaClínica: notes.filter((note) => note.appliedAnamnesisId === row.id)
        .map((note) => ({ texto: open(ctx, 'applied_anamnesis_notes', note, 'content'), registradaEm: iso(note.createdAt) })),
    };
  });
}

const PROBLEM_KINDS = { problem: 'problema', allergy: 'alergia', medication: 'medicamento', observation: 'observação' };

/** Toda evolução sai, inclusive a retificada e a anulada, marcada. */
async function evolution(ctx: Context) {
  const { tx, tenantId } = ctx;
  const rows = await tx.select().from(clinicalNotes)
    .where(and(eq(clinicalNotes.tenantId, tenantId), eq(clinicalNotes.patientId, ctx.patient.id)))
    .orderBy(asc(clinicalNotes.occurredAt), asc(clinicalNotes.createdAt), asc(clinicalNotes.id));
  if (!rows.length) return [];
  // A mesma numeração da seção de atendimentos.
  const attendanceNumber = numbering(await tx.select({ id: attendances.id }).from(attendances)
    .where(and(eq(attendances.tenantId, tenantId), eq(attendances.patientId, ctx.patient.id))).orderBy(asc(attendances.performedAt), asc(attendances.id)));
  const names = await memberNames(tx, rows.map((row) => row.authorUserId));
  const numberOf = numbering(rows);
  const replacedBy = new Map(rows.flatMap((row) => (row.replacesId ? [[row.replacesId, row.id] as const] : [])));
  // Como `open`: um dado que não abre interrompe a exportação.
  const voidReason = (row: (typeof rows)[number]) => {
    if (!row.voidedAt) return null;
    try { return revealVoidReason(row); } catch { throw unreadable(ctx, 'clinical_notes', row.id, 'void_reason'); }
  };
  return rows.map((row) => ({
    número: numberOf(row.id),
    data: iso(row.occurredAt),
    situação: row.voidedAt ? 'anulada' : replacedBy.has(row.id) ? 'retificada' : 'vigente',
    texto: open(ctx, 'clinical_notes', row, 'content'),
    profissional: names.get(row.authorUserId) ?? null,
    atendimento: attendanceNumber(row.attendanceId),
    retificaANúmero: numberOf(row.replacesId),
    retificadaPelaNúmero: numberOf(replacedBy.get(row.id) ?? null),
    anuladaEm: iso(row.voidedAt),
    motivoDaAnulação: voidReason(row),
    registradaEm: iso(row.createdAt),
  }));
}

async function problems(ctx: Context) {
  const { tx, tenantId } = ctx;
  const rows = await tx.select().from(patientProblems)
    .where(and(eq(patientProblems.tenantId, tenantId), eq(patientProblems.patientId, ctx.patient.id)))
    .orderBy(asc(patientProblems.createdAt), asc(patientProblems.id));
  const names = await memberNames(tx, rows.map((row) => row.createdByUserId));
  return rows.map((row) => ({
    tipo: translate(PROBLEM_KINDS, row.kind),
    descrição: open(ctx, 'patient_problems', row, 'content'),
    profissional: names.get(row.createdByUserId) ?? null,
    registradoEm: iso(row.createdAt),
    resolvidoEm: iso(row.resolvedAt),
  }));
}

async function treatments(ctx: Context) {
  const { tx, tenantId } = ctx;
  const items = ctx.followups.length
    ? await tx.select().from(followupItems).where(and(eq(followupItems.tenantId, tenantId), inArray(followupItems.followupId, ctx.followups.map((row) => row.id)))).orderBy(asc(followupItems.createdAt), asc(followupItems.id))
    : [];
  const ids = ctx.followups.map((row) => row.id);
  const scheduleOf = await loadSchedules(tx, tenantId, ids);
  const paid = ids.length
    ? await tx.select({ followupId: payments.followupId, amountCents: payments.amountCents }).from(payments)
      .where(and(eq(payments.tenantId, tenantId), inArray(payments.followupId, ids), isNull(payments.deletedAt)))
    : [];
  const today = civilDateOf(new Date());
  const installmentsOf = (row: Followup) => settle({
    priceCents: row.priceCents, cancelled: row.status === 'cancelled', installments: scheduleOf(row.id), today,
    paidCents: paid.filter((payment) => payment.followupId === row.id).reduce((sum, payment) => sum + payment.amountCents, 0),
  }).installments.map((item) => ({
    número: item.position,
    vencimento: item.dueOn,
    valor: money(item.amountCents),
    emAberto: money(item.openCents),
    situação: translate({ paid: 'quitada', overdue: 'atrasada', upcoming: 'a vencer', void: 'sem cobrança' }, item.status),
  }));
  return ctx.followups.map((row) => ({
    número: ctx.followupNumber(row.id),
    oferta: row.offerNameSnapshot,
    tipo: translate({ procedure: 'atendimento avulso', combo: 'combo', plan: 'plano', event: 'evento', quote: 'orçamento' }, row.offerType),
    situação: translate({ idle: 'aguardando assinatura', active: 'em andamento', completed: 'concluído', cancelled: 'cancelado' }, row.status),
    valor: money(row.priceCents),
    dataDoEvento: row.eventDate,
    dataDeAplicaçãoDoContrato: row.contractApplicationDate,
    válidoAté: iso(row.validUntil),
    criadoEm: iso(row.createdAt),
    concluídoEm: iso(row.completedAt),
    canceladoEm: iso(row.cancelledAt),
    motivoDoCancelamento: row.cancellationReason,
    vencimentos: installmentsOf(row),
    procedimentos: items.filter((item) => item.followupId === row.id).map((item) => ({
      nome: item.procedureName,
      sessõesContratadas: item.sessionsTotal,
      sessõesRealizadas: item.sessionsPerformed,
      minutosPorSessão: item.durationMinutes,
      preçoDaSessão: money(item.priceCents),
      combo: item.comboName,
      preçoDoPacote: item.packagePriceCents === null ? null : money(item.packagePriceCents),
      canceladoEm: iso(item.cancelledAt),
    })),
  }));
}

async function paymentRecords(ctx: Context) {
  const { tx, tenantId } = ctx;
  const followupIds = ctx.followups.map((row) => row.id);
  const rows = followupIds.length
    ? await tx.select().from(payments).where(and(eq(payments.tenantId, tenantId), inArray(payments.followupId, followupIds))).orderBy(asc(payments.receivedAt), asc(payments.id))
    : [];
  const relations = rows.length
    ? await tx.select().from(paymentRelations).where(and(eq(paymentRelations.tenantId, tenantId), inArray(paymentRelations.paymentId, rows.map((row) => row.id))))
    : [];
  const numberOf = numbering(rows);
  return rows.map((row) => ({
    número: numberOf(row.id),
    acompanhamento: ctx.followupNumber(row.followupId),
    agendamento: ctx.appointmentNumber(row.appointmentId),
    recebidoEm: iso(row.receivedAt),
    valor: money(row.amountCents),
    forma: translate({ cash: 'dinheiro', pix: 'Pix', credit_card: 'cartão de crédito', debit_card: 'cartão de débito' }, row.method),
    parcelas: row.installments,
    observações: open(ctx, 'payments', row, 'notes'),
    situação: row.deletedAt ? 'excluído' : 'registrado',
    excluídoEm: iso(row.deletedAt),
    motivoDaExclusão: row.deletionReason,
    ajustes: relations.filter((relation) => relation.paymentId === row.id)
      .map((relation) => ({ tipo: translate({ adjustment: 'ajuste', refund: 'estorno' }, relation.relationType), pagamentoRelacionado: numberOf(relation.relatedPaymentId) })),
  }));
}

/** O que o contrato gerado registrou sobre o paciente. O profissional fica de fora: dele sai só o nome, na agenda. */
function documentData(ctx: Context, row: typeof followupContracts.$inferSelect) {
  if (row.materializationContextCiphertext === null) return null;
  let context: ReturnType<typeof decryptMaterializationContext>;
  try {
    context = decryptMaterializationContext(ctx.tenantId, row.id, { ciphertext: row.materializationContextCiphertext, nonce: row.materializationContextNonce!, keyVersion: row.materializationContextKeyVersion! });
  } catch {
    throw unreadable(ctx, 'followup_contracts', row.id, 'materialization_context');
  }
  // O campo é guardado com o nome que foi escrito no documento: o novo ou o antigo.
  const { paciente, patient, datas, application, contratacao, plan } = context;
  const extra = (values: Array<[string, unknown]>) => Object.fromEntries(values.filter(([, value]) => value !== undefined));
  const procedures = [plan?.procedures, contratacao?.procedimentos, contratacao?.procedimentos_com_sessoes].find((list) => Array.isArray(list));
  return {
    nome: paciente?.nome ?? patient?.name ?? null,
    cpf: paciente?.cpf ?? patient?.cpf ?? null,
    dataDeNascimento: paciente?.nascimento ?? patient?.birthDate ?? null,
    dataDeAplicação: datas?.data_prevista ?? application?.date ?? null,
    procedimentos: Array.isArray(procedures) ? procedures.map(String) : [],
    ...extra([
      ['idade', paciente?.idade], ['telefone', paciente?.telefone], ['email', paciente?.email], ['rg', paciente?.rg],
      ['endereço', paciente?.endereco], ['estadoCivil', paciente?.estado_civil], ['profissão', paciente?.profissao],
      ['valorTotal', context.valores?.total], ['valorPago', context.valores?.valor_pago], ['saldo', context.valores?.saldo],
      ['formaDePagamento', context.valores?.forma_de_pagamento], ['parcelas', context.valores?.parcelas],
    ]),
  };
}

async function contractRecords(ctx: Context) {
  const { tx, tenantId } = ctx;
  const followupIds = ctx.followups.map((row) => row.id);
  const rows = followupIds.length
    ? await tx.select().from(followupContracts).where(and(eq(followupContracts.tenantId, tenantId), inArray(followupContracts.followupId, followupIds))).orderBy(asc(followupContracts.createdAt), asc(followupContracts.id))
    : [];
  const ids = rows.map((row) => row.id);
  const documents: any[] = ids.length
    ? await tx.select().from(appliedDocuments).where(and(eq(appliedDocuments.tenantId, tenantId), inArray(appliedDocuments.followupContractId, ids))).orderBy(asc(appliedDocuments.legacyUnsupported), asc(appliedDocuments.createdAt))
    : [];
  const heads = documents.map((row) => row.currentRevisionId).filter(Boolean);
  const revisions: any[] = heads.length
    ? await tx.select().from(appliedDocumentRevisions).where(and(eq(appliedDocumentRevisions.tenantId, tenantId), inArray(appliedDocumentRevisions.id, heads)))
    : [];
  const signatures = await signaturesByContract(ctx, ids, 'patient');

  return rows.map((row, index) => {
    const entry: Record<string, unknown> = {
      número: index + 1,
      acompanhamento: ctx.followupNumber(row.followupId),
      título: row.titleSnapshot,
      versão: row.contractVersion,
      obrigatório: row.required,
      situação: translate({ generating: 'em geração', ready: 'pronto para assinatura', pending: 'aguardando assinatura', signed: 'assinado', failed: 'falha na geração', cancelled: 'cancelado' }, row.status),
      aplicadoEm: iso(row.createdAt),
      texto: open(ctx, 'followup_contracts', row, 'content'),
      dadosDoPacienteNoDocumento: documentData(ctx, row),
      arquivoOriginal: null,
      arquivoAssinado: null,
      assinaturaDoPaciente: signatures.get(row.id) ?? null,
    };
    // Um contrato anterior à 0011 pode ter mais de um documento (`legacy_unsupported`): todos vão.
    const [document, ...others] = documents.filter((item) => item.followupContractId === row.id);
    const originalOf = (item: any) => item?.originalObjectKey
      ? { objectKey: item.originalObjectKey, expected: { hash: item.originalHash, size: item.originalSize } }
      : item?.objectKey
        ? { objectKey: item.objectKey, expected: { hash: item.contentHash, size: null } }
        : null;
    const signedOf = (item: any) => {
      const head = item && revisions.find((revision) => revision.id === item.currentRevisionId);
      return head && head.origin !== 'initial' ? { objectKey: head.objectKey, expected: { hash: head.contentHash, size: head.contentSize } } : null;
    };
    const rendered = row.renderedPdfObjectKey ? { objectKey: row.renderedPdfObjectKey, expected: { hash: row.renderedPdfHash, size: row.renderedPdfSize } } : null;
    const original = originalOf(document) ?? rendered;
    const signed = signedOf(document);
    const stem = `${civilDateOf(row.createdAt)}-${slug(row.titleSnapshot)}`;
    type Source = { objectKey: string; expected: PlannedFile['expected'] };
    const file = (target: Record<string, unknown>, field: string, suffix: string, source: Source, what: string) =>
      ctx.addFile({ kind: 'contrato', recordId: row.id, ...source, target, field, folder: 'contratos', stem, suffix, description: `Contrato "${row.titleSnapshot}" de ${brDate(row.createdAt)} (${what})` });
    if (original) file(entry, 'arquivoOriginal', 'original', original, 'original');
    if (signed) file(entry, 'arquivoAssinado', 'assinado', signed, 'versão assinada mais recente');

    // O que mais o contrato guarda em outro objeto, sem repetir o que tem o mesmo conteúdo.
    const taken = new Set<string>();
    const take = ({ objectKey, expected }: Source) => { taken.add(objectKey); if (expected?.hash) taken.add(expected.hash.toLowerCase()); };
    for (const source of [original, signed]) if (source) take(source);
    const extras: Array<Record<string, unknown>> = [];
    const extra = (descrição: string, source: Source | null) => {
      if (!source || taken.has(source.objectKey) || taken.has(source.expected?.hash?.toLowerCase() ?? '')) return;
      take(source);
      const item = { descrição, arquivo: null };
      extras.push(item);
      file(item, 'arquivo', 'outro', source, descrição);
    };
    for (const item of [document, ...others].filter(Boolean)) {
      extra('outro documento do contrato', originalOf(item));
      extra('outra cópia do documento', item.objectKey ? { objectKey: item.objectKey, expected: { hash: item.contentHash, size: null } } : null);
      extra('versão assinada de outro documento', signedOf(item));
    }
    extra('PDF gerado do contrato', rendered);
    if (extras.length) entry.outrosArquivos = extras;
    return entry;
  });
}

/** Todo anexo sai listado; o excluído, sem o arquivo, que já não é mantido. */
async function attachments(ctx: Context) {
  const { tx, tenantId } = ctx;
  const rows = await tx.select().from(patientAttachments)
    .where(and(eq(patientAttachments.tenantId, tenantId), eq(patientAttachments.patientId, ctx.patient.id)))
    .orderBy(asc(patientAttachments.createdAt), asc(patientAttachments.id));
  if (!rows.length) return [];
  // A mesma numeração da seção de atendimentos.
  const attendanceNumber = numbering(await tx.select({ id: attendances.id }).from(attendances)
    .where(and(eq(attendances.tenantId, tenantId), eq(attendances.patientId, ctx.patient.id))).orderBy(asc(attendances.performedAt), asc(attendances.id)));
  const names = await memberNames(tx, rows.map((row) => row.uploadedByUserId));
  // Como `open`: um dado que não abre interrompe a exportação.
  const reveal = <T>(row: (typeof rows)[number], column: string, read: (value: (typeof rows)[number]) => T) => {
    try { return read(row); } catch { throw unreadable(ctx, 'patient_attachments', row.id, column); }
  };
  return rows.map((row, index) => {
    const title = reveal(row, 'title', revealTitle);
    const entry: Record<string, unknown> = {
      número: index + 1,
      título: title,
      nomeDoArquivoEnviado: reveal(row, 'original_name', revealOriginalName),
      categoria: translate(CATEGORY_NAMES, row.category),
      dataDoDocumento: row.documentDate,
      atendimento: attendanceNumber(row.attendanceId),
      profissional: names.get(row.uploadedByUserId) ?? null,
      enviadoEm: iso(row.createdAt),
      situação: row.deletedAt ? 'excluído (o arquivo não é mais mantido)' : 'disponível',
      excluídoEm: iso(row.deletedAt),
      motivoDaExclusão: reveal(row, 'delete_reason', revealDeleteReason),
    };
    if (!row.deletedAt) {
      entry.arquivo = null;
      const date = row.documentDate ?? civilDateOf(row.createdAt);
      ctx.addFile({
        kind: 'anexo', recordId: row.id, objectKey: row.objectKey, expected: { hash: row.contentHash, size: row.contentSize },
        target: entry, field: 'arquivo', folder: 'anexos', stem: `${date}-${slug(title)}`,
        description: `Anexo "${title}" de ${date.split('-').reverse().join('/')}`,
      });
    }
    return entry;
  });
}

const STAGES = { new: 'novo', contacted: 'em contato', evaluation_scheduled: 'avaliação marcada', quote: 'orçamento', won: 'fechado', lost: 'perdido' };
const ORIGINS = { manual: 'cadastro manual', site: 'site', whatsapp: 'WhatsApp', instagram: 'Instagram', referral: 'indicação', other: 'outro' };
const LOSS_REASONS = { price: 'preço', no_response: 'sem resposta', competitor: 'escolheu outro lugar', not_interested: 'desistiu', timing: 'momento inadequado', other: 'outro' };
const OPPORTUNITY_EVENTS = { created: 'criação', stage_changed: 'mudança de etapa', converted: 'ligação ao cadastro de paciente' };

/** Só as oportunidades do dono da seção, inclusive as excluídas. Quem as moveu não sai. */
async function opportunities(ctx: Owner) {
  const { tx, tenantId } = ctx;
  const rows = await tx.select().from(crmOpportunities)
    .where(and(eq(crmOpportunities.tenantId, tenantId), ofOwner(ctx, crmOpportunities.patientId))).orderBy(asc(crmOpportunities.createdAt), asc(crmOpportunities.id));
  const events = rows.length
    ? await tx.select().from(crmOpportunityEvents).where(and(eq(crmOpportunityEvents.tenantId, tenantId), inArray(crmOpportunityEvents.opportunityId, rows.map((row) => row.id)))).orderBy(asc(crmOpportunityEvents.createdAt), asc(crmOpportunityEvents.id))
    : [];
  const procedureIds = [...new Set(rows.map((row) => row.procedureId).filter((id): id is string => !!id))];
  const procedureNames = new Map(procedureIds.length
    ? (await tx.select({ id: procedures.id, name: procedures.name }).from(procedures).where(and(eq(procedures.tenantId, tenantId), inArray(procedures.id, procedureIds)))).map((row) => [row.id, row.name])
    : []);
  // Como `open`: um dado que não abre interrompe a exportação.
  const reveal = (row: (typeof rows)[number], field: Parameters<typeof revealOpportunityField>[1]) => {
    try { return revealOpportunityField(row, field); } catch { throw unreadable(ctx, 'crm_opportunities', row.id, field); }
  };
  return rows.map((row, index) => ({
    número: index + 1,
    nome: row.name,
    telefone: reveal(row, 'phone'),
    origem: translate(ORIGINS, row.origin),
    interesse: reveal(row, 'interest'),
    procedimento: row.procedureId ? procedureNames.get(row.procedureId) ?? null : null,
    valorEstimado: row.valueCents === null ? null : money(row.valueCents),
    observações: reveal(row, 'notes'),
    etapa: translate(STAGES, row.stage),
    motivoDaPerda: translate(LOSS_REASONS, row.lostReason),
    observaçãoDaPerda: reveal(row, 'lostNote'),
    situação: row.deletedAt ? 'excluída' : 'registrada',
    criadaEm: iso(row.createdAt),
    últimaMovimentaçãoEm: iso(row.lastMovedAt),
    excluídaEm: iso(row.deletedAt),
    histórico: events.filter((event) => event.opportunityId === row.id).map((event) => ({
      evento: translate(OPPORTUNITY_EVENTS, event.type),
      de: translate(STAGES, event.fromStage),
      para: translate(STAGES, event.toStage),
      ocorridoEm: iso(event.createdAt),
    })),
  }));
}

const QUOTE_STATUSES = { draft: 'rascunho', sent: 'enviado', accepted: 'aceito', opened: 'aberto como acompanhamento', cancelled: 'cancelado' };

/** Os orçamentos das oportunidades do paciente, mesmo cancelados. Quem os fez não sai. */
async function quoteRows(ctx: Owner) {
  const { tx, tenantId } = ctx;
  const own = tx.select({ id: crmOpportunities.id }).from(crmOpportunities)
    .where(and(eq(crmOpportunities.tenantId, tenantId), ofOwner(ctx, crmOpportunities.patientId)));
  return tx.select().from(quotes).where(and(eq(quotes.tenantId, tenantId), inArray(quotes.opportunityId, own))).orderBy(asc(quotes.number));
}

async function quoteRecords(ctx: Owner) {
  return (await quoteRows(ctx)).map((row) => {
    let message: string | null;
    let acceptance: ReturnType<typeof quoteAcceptance>;
    try { message = quoteMessage(row); } catch { throw unreadable(ctx, 'quotes', row.id, 'message'); }
    try { acceptance = quoteAcceptance(row); } catch { throw unreadable(ctx, 'quotes', row.id, 'acceptance'); }
    return {
      número: row.number,
      situação: translate(QUOTE_STATUSES, row.status),
      oferta: snapshotOf(row).name,
      itens: quoteItems(row).map((item) => ({ nome: item.name, sessões: item.sessions, valorComDesconto: money(item.netCents) })),
      subtotal: money(row.subtotalCents),
      desconto: money(row.discountCents),
      total: money(row.totalCents),
      entrada: money(row.depositCents),
      parcelas: planOf(row).installments.map((item) => ({ vencimento: item.dueOn, valor: money(item.amountCents) })),
      válidoAté: row.validUntil,
      mensagem: message,
      criadoEm: iso(row.createdAt),
      enviadoEm: iso(row.sentAt),
      aceitoEm: iso(row.acceptedAt),
      canceladoEm: iso(row.cancelledAt),
      aceite: acceptance && {
        nomeDigitado: acceptance.fullName, endereçoDeRede: acceptance.ip, navegador: acceptance.userAgent,
        textoAceito: acceptance.consentText, versãoDoTexto: acceptance.consentVersion,
      },
      acompanhamento: ctx.followupNumber(row.followupId),
    };
  });
}

const RADAR_TYPES = { no_show_risk: 'risco de falta', stale_quote: 'orçamento parado', overdue_return: 'retorno vencido', open_balance: 'saldo em aberto', overdue_installment: 'parcela atrasada' };
const RADAR_ACTIONS = { contacted: 'chamado', recovered: 'recuperado', dismissed: 'dispensado' };

/** O que a equipe fez no radar com o paciente, direto ou pela oportunidade dele. Quem fez não sai. */
async function radarActions(ctx: Owner) {
  const { tx, tenantId } = ctx;
  const own = tx.select({ id: crmOpportunities.id }).from(crmOpportunities)
    .where(and(eq(crmOpportunities.tenantId, tenantId), ofOwner(ctx, crmOpportunities.patientId)));
  // Sem paciente, a ação que aponta para a oportunidade de quem virou paciente já saiu na pasta dele.
  const whose = ctx.patient
    ? or(eq(recoveryActions.patientId, ctx.patient.id), inArray(recoveryActions.opportunityId, own))
    : and(isNull(recoveryActions.patientId), or(isNull(recoveryActions.opportunityId), inArray(recoveryActions.opportunityId, own)));
  const rows = await tx.select({ action: recoveryActions, procedureName: procedures.name }).from(recoveryActions)
    .leftJoin(procedures, and(eq(procedures.tenantId, recoveryActions.tenantId), eq(procedures.id, recoveryActions.procedureId)))
    .where(and(eq(recoveryActions.tenantId, tenantId), whose))
    .orderBy(asc(recoveryActions.createdAt), asc(recoveryActions.id));
  return rows.map(({ action: row, procedureName }) => ({
    tipo: translate(RADAR_TYPES, row.type),
    ação: translate(RADAR_ACTIONS, row.action),
    valorRecuperado: row.valueCents === null ? null : money(row.valueCents),
    agendamento: ctx.appointmentNumber(row.appointmentId),
    acompanhamento: ctx.followupNumber(row.followupId),
    procedimento: procedureName,
    registradaEm: iso(row.createdAt),
    desfeitaEm: iso(row.undoneAt),
  }));
}

const CONSENT_CONTEXTS = { site: 'formulário de interesse do site', anamnesis: 'anamnese por link', appointment_confirmation: 'confirmação de presença' };

/** O que o paciente autorizou nos formulários públicos, inclusive como interessado, antes de virar paciente. */
async function consents(ctx: Owner) {
  const { tx, tenantId } = ctx;
  const own = (column: typeof appliedAnamneses | typeof appointments | typeof crmOpportunities) => tx.select({ id: column.id }).from(column)
    .where(and(eq(column.tenantId, tenantId), ofOwner(ctx, column.patientId)));
  const rows = await tx.select().from(publicConsents).where(and(eq(publicConsents.tenantId, tenantId), or(
    inArray(publicConsents.appliedAnamnesisId, own(appliedAnamneses)),
    inArray(publicConsents.appointmentId, own(appointments)),
    inArray(publicConsents.opportunityId, own(crmOpportunities)),
  ))).orderBy(asc(publicConsents.acceptedAt), asc(publicConsents.id));
  const forms = rows.map((row) => ({
    onde: translate(CONSENT_CONTEXTS, row.context),
    versãoDoTexto: row.documentVersion,
    aceitoEm: iso(row.acceptedAt),
    agendamento: ctx.appointmentNumber(row.appointmentId),
  }));
  // O aceite de orçamento é gravado no próprio orçamento.
  const accepted = (await quoteRows(ctx)).filter((row) => row.acceptedAt)
    .map((row) => ({ onde: 'aceite de orçamento', versãoDoTexto: row.consentVersion!, aceitoEm: iso(row.acceptedAt), agendamento: null }));
  return [...forms, ...accepted];
}

/** Ordem das chaves no `dados.json` e no resumo. Para acrescentar uma seção, escreva a função e inclua-a aqui. */
const SECTIONS: Array<[string, (ctx: Context) => Promise<unknown>]> = [
  ['cadastro', registration],
  ['pendênciasDoCadastro', pendingOperations],
  ['agendamentos', schedule],
  ['confirmações', confirmations],
  ['enviosPeloWhatsApp', whatsappSends],
  ['atendimentos', visits],
  ['anamneses', anamnesisForms],
  ['evolução', evolution],
  ['problemasEAlergias', problems],
  ['acompanhamentos', treatments],
  ['pagamentos', paymentRecords],
  ['contratos', contractRecords],
  ['anexos', attachments],
  ['oportunidades', opportunities],
  ['orçamentos', quoteRecords],
  ['açõesDoRadar', radarActions],
  ['consentimentos', consents],
];

/** O funil de quem não é paciente, com as mesmas seções e os mesmos campos da pasta de um paciente. */
export async function leadRecords(tx: Transaction, tenantId: string) {
  const none = () => null;
  const ctx: Owner = { tx, tenantId, patient: null, actorUserId: '', followups: [], appointments: [], followupNumber: none, appointmentNumber: none, addFile: none, nextNumber: () => 0 };
  return {
    oportunidadesSemPaciente: await opportunities(ctx),
    orçamentosSemPaciente: await quoteRecords(ctx),
    açõesDoRadarSemPaciente: await radarActions(ctx),
    consentimentosDeInteressados: await consents(ctx),
  };
}

type Actor = Pick<ClinicSession, 'tenantId' | 'userId'>;

async function readPatient(tx: Transaction, actor: Actor, patientId: string) {
  const { tenantId } = actor;
  const [patient] = await tx.select().from(patients).where(and(eq(patients.tenantId, tenantId), eq(patients.id, patientId)));
  if (!patient) return null;
  const [clinic] = await tx.select({ name: tenants.name, cnpj: tenants.cnpj, address: tenants.address, phone: tenants.phone }).from(tenants).where(eq(tenants.id, tenantId));
  const followupRows = await tx.select().from(followups).where(and(eq(followups.tenantId, tenantId), eq(followups.patientId, patientId))).orderBy(asc(followups.createdAt), asc(followups.id));
  const appointmentRows = await tx.select().from(appointments).where(and(eq(appointments.tenantId, tenantId), eq(appointments.patientId, patientId))).orderBy(asc(appointments.startsAt), asc(appointments.id));
  const files: PlannedFile[] = [];
  const counters = new Map<string, number>();
  const nextNumber = (key: string) => {
    const value = (counters.get(key) ?? 0) + 1;
    counters.set(key, value);
    return value;
  };
  const ctx: Context = {
    tx, tenantId, patient, actorUserId: actor.userId, followups: followupRows, appointments: appointmentRows,
    followupNumber: numbering(followupRows), appointmentNumber: numbering(appointmentRows), nextNumber,
    addFile: ({ folder, stem, suffix, ...file }) => {
      const number = nextNumber(`${folder}/${stem}/${suffix ?? ''}`);
      files.push({ ...file, base: `${folder}/${stem}-${number}${suffix ? `-${suffix}` : ''}` });
    },
  };
  const now = new Date();
  const data: Record<string, unknown> = {
    sobre: {
      geradoEm: now.toISOString(),
      fusoHorário: clinicTimeZone(),
      observações: [
        'Datas e horas do arquivo dados.json estão no padrão ISO 8601, em UTC. Valores em dinheiro aparecem em centavos e formatados.',
        'Registros cancelados, excluídos ou não enviados aparecem marcados.',
        'Se algum arquivo não entrou na cópia, ele é listado em arquivos-nao-incluidos.txt, com o motivo.',
      ],
    },
    clínica: { nome: clinic!.name, cnpj: clinic!.cnpj, endereço: clinic!.address, telefone: clinic!.phone },
  };
  for (const [key, section] of SECTIONS) data[key] = await section(ctx);
  return { data: data as PatientExportData, files, generatedAt: now };
}

// Arquivos

/**
 * Cada arquivo passa inteiro pela memória do processo, que atende todas as clínicas. As fotos e os PDFs são enviados
 * direto ao storage, sem limite de tamanho; acima deste teto o arquivo fica fora da cópia, com o motivo.
 */
export const EXPORT_MAX_FILE_BYTES = 50_000_000;

const startsWith = (bytes: Uint8Array, signature: string, offset = 0) => [...signature].every((character, index) => bytes[offset + index] === character.charCodeAt(0));

export function extensionOf(kind: PlannedFile['kind'], bytes: Uint8Array) {
  if (kind === 'anexo') return Object.values(ATTACHMENT_TYPES).find((type) => type.matches(bytes))?.extension ?? 'bin';
  if (kind === 'contrato') return startsWith(bytes, '%PDF-') ? 'pdf' : startsWith(bytes, 'PK\u0003\u0004') ? 'docx' : 'bin';
  const image = inspectImage(bytes);
  if (!('rejection' in image)) return image.extension;
  // Os limites do detector são os de logo e foto de perfil; a foto de atendimento pode ser maior.
  if (startsWith(bytes, '\u0089PNG')) return 'png';
  if (startsWith(bytes, '\u00ff\u00d8\u00ff')) return 'jpg';
  if (startsWith(bytes, 'RIFF') && startsWith(bytes, 'WEBP', 8)) return 'webp';
  return 'bin';
}

/** O arquivo do storage, conferido com o resumo e o tamanho gravados quando há. */
export async function readStoredFile(file: Pick<PlannedFile, 'objectKey' | 'expected'>, maxBytes: number) {
  const bytes = await downloadObjectBytes(file.objectKey, maxBytes);
  const { hash, size } = file.expected ?? {};
  if ((size != null && bytes.byteLength !== size) || (hash && createHash('sha256').update(bytes).digest('hex') !== hash.toLowerCase())) {
    throw Object.assign(new Error('Stored file does not match its record.'), { name: 'FileMismatch' });
  }
  return bytes;
}

type PatientSnapshot = NonNullable<Awaited<ReturnType<typeof readPatient>>>;
type EntryOptions = { maxFileBytes?: number; onMissing?: (file: { kind: PlannedFile['kind']; recordId: string; description: string }) => void };

/** A pasta de um paciente. Os arquivos vêm antes do JSON, que assim registra o nome real de cada um e o que faltou. */
export async function* patientExportEntries(tenantId: string, { data, files, generatedAt }: PatientSnapshot, { maxFileBytes = EXPORT_MAX_FILE_BYTES, onMissing }: EntryOptions = {}): AsyncGenerator<ZipEntry> {
  const missing: string[] = [];
  const text = (name: string, content: string): ZipEntry => ({ name, data: new TextEncoder().encode(content), modifiedAt: generatedAt });
  for (const file of files) {
    let bytes: Uint8Array;
    try {
      bytes = await readStoredFile(file, maxFileBytes);
    } catch (error) {
      // Sem chave do objeto e sem a descrição, que nomeia o procedimento.
      const errorName = error instanceof Error ? error.name : 'UnknownError';
      logger.warn('patient_export.file_unavailable', { tenantId, kind: file.kind, recordId: file.recordId, errorName });
      missing.push(`- ${file.description} (${errorName === 'ObjectTooLarge' ? `passa de ${maxFileBytes / 1_000_000} MB e é grande demais para esta cópia` : 'não pôde ser lido'})`);
      file.target.avisoSobreArquivo = 'Um arquivo deste registro não foi incluído. Veja arquivos-nao-incluidos.txt.';
      onMissing?.({ kind: file.kind, recordId: file.recordId, description: missing.at(-1)!.slice(2) });
      continue;
    }
    const name = `${file.base}.${extensionOf(file.kind, bytes)}`;
    file.target[file.field] = name;
    yield { name, data: bytes, modifiedAt: generatedAt };
  }
  if (missing.length) {
    yield text('arquivos-nao-incluidos.txt', [
      'Os arquivos abaixo fazem parte dos seus dados, mas não entraram nesta cópia. O motivo vem depois de cada um.',
      'Para os que não puderam ser lidos, peça uma nova cópia à clínica; se o problema continuar, a clínica precisa verificar o arquivo.',
      'Para os grandes demais, peça o próprio arquivo à clínica.',
      '',
      ...missing,
      '',
    ].join('\r\n'));
  }
  yield text('dados.json', `${JSON.stringify(data, null, 2)}\n`);
  yield text('resumo.html', renderPatientHtml(data));
}

/** Tudo o que o banco guarda do paciente, lido numa só transação; `null` se ele não for da clínica de quem pede. */
export const readPatientExport = (actor: Actor, patientId: string) =>
  getDatabase().transaction((tx) => readPatient(tx, actor, patientId), { isolationLevel: 'repeatable read', accessMode: 'read only' });

/** `null` quando o paciente não é da clínica de quem pede. */
export async function exportPatient(actor: ClinicSession, patientId: string): Promise<{ filename: string; stream: ReadableStream<Uint8Array> } | null> {
  if (!actor.permissions.includes('patients.export')) throw permissionError();
  if (!isUuid(patientId)) return null;
  const snapshot = await readPatientExport(actor, patientId);
  if (!snapshot) return null;
  const counts = Object.fromEntries(Object.entries(snapshot.data).flatMap(([key, value]) => (Array.isArray(value) ? [[key, value.length]] : [])));
  await recordClinicAudit(getDatabase(), {
    tenantId: actor.tenantId, actorUserId: actor.userId, action: 'patient.export', targetType: 'patient', targetId: patientId,
    detail: { ...counts, arquivos: snapshot.files.length },
  });
  return {
    filename: `dados-do-paciente-${civilDateOf(snapshot.generatedAt)}.zip`,
    stream: createZipStream(patientExportEntries(actor.tenantId, snapshot), {
      onError: (error) => logger.error('patient_export.stream_failed', { tenantId: actor.tenantId, patientId, errorName: error instanceof Error ? error.name : 'UnknownError' }),
    }),
  };
}
