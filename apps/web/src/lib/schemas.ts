import { APPLICATION_UNITS, APPLICATION_VIEWS } from '@clinicare/config/application-map';
import { LEGAL_PATHS } from '@clinicare/config/legal';
import { MESSAGE_TEMPLATE_KINDS } from '@clinicare/config/whatsapp';
import { z } from 'zod';

const refId = z.union([z.string(), z.looseObject({ id: z.string() })]).transform((value) => (typeof value === 'string' ? value : value.id));
const jsonSchema = z.record(z.string(), z.unknown());

export const patientSchema = z.looseObject({
  id: z.string(),
  fullName: z.string(),
  phone: z.string().nullish(),
  email: z.string().nullish(),
  cpf: z.string().nullish(),
  birthDate: z.string().nullish(),
  rg: z.string().nullish(),
  address: z.string().nullish(),
  maritalStatus: z.enum(['single', 'married', 'stable_union', 'separated', 'divorced', 'widowed']).nullish(),
  profession: z.string().nullish(),
  notes: z.string().nullish(),
  /** `false`: arquivado, com a ficha só para leitura (ADR 0025). */
  active: z.boolean().optional(),
  createdAt: z.string().optional(),
});
export const procedureSchema = z.looseObject({
  id: z.string(),
  name: z.string(),
  description: z.string().nullish(),
  baseSessions: z.number().nullish(),
  durationMinutes: z.number().nullish(),
  standalone: z.boolean().optional(),
  priceCents: z.number(),
  active: z.boolean().optional(),
  requireNewAnamnesis: z.boolean().optional(),
  /** Dias até o paciente voltar; alimenta o retorno vencido do radar. */
  returnIntervalDays: z.number().nullish(),
  anamnesisIds: z.array(z.string()).default([]),
  sessionSchema: jsonSchema.optional(),
  versions: z.array(z.looseObject({ version: z.number() })).optional(),
});
export const anamnesisVersionSchema = z.looseObject({
  id: z.string().optional(),
  version: z.number(),
  schema: jsonSchema,
  origin: z.enum(['created', 'edited', 'restored']).nullish(),
  restoredFromVersion: z.number().nullish(),
  createdAt: z.string().nullish(),
});
export const anamnesisSchema = z.looseObject({
  id: z.string(),
  title: z.string(),
  description: z.string().nullable().optional(),
  validityMonths: z.number().default(12),
  procedureIds: z.array(refId).default([]),
  versions: z.array(anamnesisVersionSchema),
});
/** Quem mudou o formulário, da mudança mais recente para a mais antiga. `actor` nulo: a pessoa não existe mais. */
export const anamnesisHistorySchema = z.looseObject({
  entries: z.array(z.looseObject({
    id: z.string(), at: z.string(), actor: z.string().nullable(),
    action: z.enum(['created', 'updated', 'version', 'restored', 'deactivated', 'reactivated']),
    changes: z.array(z.enum(['title', 'description', 'validity', 'questions'])),
    version: z.number().nullable(),
  })),
});
export const contractVersionSchema = z.looseObject({
  id: z.string().optional(),
  version: z.number(),
  content: z.string().nullish(),
  origin: z.enum(['created', 'edited', 'restored']).nullish(),
  restoredFromVersion: z.number().nullish(),
  createdAt: z.string().nullish(),
  hasSourceDocx: z.boolean().optional(),
  sourceDocxHash: z.string().nullish(),
  sourceDocxSize: z.number().nullish(),
  sourceDocxContentType: z.string().nullish(),
  hasRenderedPdf: z.boolean().optional(),
  renderedPdfHash: z.string().nullish(),
  renderedPdfSize: z.number().nullish(),
  renderedPdfContentType: z.string().nullish(),
});
const contractDraftSchema = z.looseObject({
  draftDocxObjectKey: z.string().nullish(),
  draftDocxHash: z.string().nullish(),
  draftDocxSize: z.number().nullish(),
});
export const contractSchema = contractDraftSchema.extend({
  id: z.string(),
  title: z.string(),
  kind: z.enum(['standard', 'procedure', 'combo']),
  procedureId: refId.nullish(),
  comboId: refId.nullish(),
  active: z.boolean().default(true),
  currentVersion: z.number().default(0),
  versions: z.array(contractVersionSchema),
});
export const comboSchema = z.looseObject({
  id: z.string(),
  name: z.string(),
  description: z.string().nullish(),
  active: z.boolean().optional(),
  priceCents: z.number(),
  promotionalPriceCents: z.number().nullish(),
  validFrom: z.string().nullish(),
  validUntil: z.string().nullish(),
  requireNewAnamnesis: z.boolean().optional(),
  anamnesisIds: z.array(z.string()).default([]),
  items: z.array(z.looseObject({ procedureId: refId.optional(), sessions: z.number().nullish(), sessionsOverride: z.number().nullish() })),
});
export const planProcedureItemSchema = z.looseObject({ offerType: z.literal('procedure'), offerId: z.string(), sessions: z.number().int().min(1).default(1) });
export const planComboItemSchema = z.looseObject({
  offerType: z.literal('combo'),
  offerId: z.string(),
  comboName: z.string().nullish(),
  priceCents: z.number().nullish(),
  items: z.array(z.looseObject({ procedureId: z.string().nullish(), procedureName: z.string().nullish(), sessions: z.number().nullish() })).default([]),
});
export const planSchema = z.looseObject({
  id: z.string(),
  name: z.string(),
  description: z.string().nullish(),
  priceCents: z.number(),
  active: z.boolean().optional(),
  durationDays: z.number().nullish(),
  validityDays: z.number().nullish(),
  items: z.array(z.discriminatedUnion('offerType', [planProcedureItemSchema, planComboItemSchema])),
  contractIds: z.array(refId).default([]),
  anamnesisIds: z.array(refId).default([]),
  requireNewAnamnesis: z.boolean().optional(),
});
export const eventSchema = z.looseObject({
  id: z.string(),
  name: z.string(),
  description: z.string().nullish(),
  eventDate: z.string(),
  active: z.boolean().optional(),
  items: z.array(z.discriminatedUnion('kind', [
    z.looseObject({ kind: z.literal('procedure'), procedureId: z.string(), sessions: z.number().int().min(1) }),
    z.looseObject({ kind: z.literal('combo'), comboId: z.string() }),
  ])),
  contractIds: z.array(refId).default([]),
  anamnesisIds: z.array(refId).default([]),
  enrolledPatients: z.array(z.object({ id: z.string(), fullName: z.string() })).default([]),
});
export const followupItemSchema = z.looseObject({
  id: z.string(),
  procedureId: z.string().nullish(),
  procedureName: z.string(),
  sessionsTotal: z.number(),
  durationMinutes: z.number().nullish(),
  sessionsPerformed: z.number().default(0),
  sessionSchema: jsonSchema.nullish(),
  comboId: z.string().nullish(),
  comboName: z.string().nullish(),
  cancelledAt: z.string().nullish(),
});
export const followupAnamnesisSchema = z.looseObject({
  id: z.string(),
  title: z.string(),
  required: z.boolean().default(true),
  schemaSnapshot: jsonSchema.nullish(),
  answered: z.boolean(),
  answers: jsonSchema.nullish(),
  submittedAt: z.string().nullish(),
  validUntil: z.string().nullish(),
});
// Detalhe de uma anamnese aplicada (GET /api/patient-anamneses/:id): inclui as
// respostas descriptografadas para exibição em leitura no painel da clínica.
export const appliedAnamnesisSchema = z.looseObject({
  id: z.string(),
  title: z.string().nullish(),
  titleSnapshot: z.string().nullish(),
  schemaSnapshot: jsonSchema.nullish(),
  answers: jsonSchema.nullish(),
  submittedAt: z.string().nullish(),
  required: z.boolean().optional(),
});
/** GET /api/patients/:id/anamnesis-alerts */
export const anamnesisAlertsSchema = z.looseObject({
  alerts: z.array(z.looseObject({ formId: z.string(), formTitle: z.string(), submittedAt: z.string(), field: z.string(), title: z.string(), answer: z.string(), label: z.string().nullable() })),
});
export const signaturePendingSchema = z.looseObject({ participantId: z.string(), role: z.string(), status: z.string(), followupId: z.string(), contractId: z.string(), title: z.string(), blocking: z.boolean(), hasSignature: z.boolean().optional(), contractStatus: z.string().optional(), patient: z.looseObject({ id: z.string(), fullName: z.string() }) });
// Perfil profissional do usuário logado (GET/PUT /api/auth/professional-profile):
// conselho + número (+ UF) que carimba os contratos materializados.
export const professionalProfileSchema = z.looseObject({
  id: z.string().optional(),
  userId: z.string().optional(),
  registrationType: z.string().nullish(),
  registrationNumber: z.string().nullish(),
  registrationState: z.string().nullish(),
  active: z.boolean().optional(),
});
export const sessionSchema = z.looseObject({ user: z.looseObject({ id: z.string(), name: z.string(), email: z.string().nullish() }) });
export const accountSchema = z.looseObject({
  user: z.looseObject({ id: z.string(), name: z.string(), email: z.string().nullish(), photoUrl: z.string().nullish(), initialPasswordChoice: z.enum(['pending', 'accepted', 'declined']).optional() }),
  tenant: z.looseObject({ id: z.string(), name: z.string(), logoUrl: z.string().nullish() }),
  role: z.enum(['admin', 'professional', 'reception']),
  permissions: z.array(z.string()),
});
const clinicRoleSchema = accountSchema.shape.role;
// Quem pode ser escolhido para atender (GET /api/professionals): só vínculos ativos que atendem.
export const professionalSchema = z.looseObject({ id: z.string(), name: z.string(), photoUrl: z.string().nullish() });
export const teamMemberSchema = z.looseObject({ userId: z.string(), name: z.string(), photoUrl: z.string().nullish(), email: z.string(), role: clinicRoleSchema, active: z.boolean(), isSelf: z.boolean(), emailVerified: z.boolean(), removable: z.boolean(), planBlocked: z.boolean() });
export const teamInvitationSchema = z.looseObject({ id: z.string(), email: z.string(), role: clinicRoleSchema, createdAt: z.string(), expiresAt: z.string(), expired: z.boolean(), emailSent: z.boolean() });
export const teamSchema = z.looseObject({ members: z.array(teamMemberSchema), invitations: z.array(teamInvitationSchema) });
// `link` só existe nesta resposta: a API guarda apenas o hash do token.
export const invitationDeliverySchema = z.looseObject({ invitation: teamInvitationSchema, emailSent: z.boolean(), link: z.string() });
export const publicInvitationSchema = z.looseObject({ clinicName: z.string(), logoUrl: z.string().nullish(), email: z.string(), role: clinicRoleSchema, expiresAt: z.string(), accountExists: z.boolean(), teamAvailable: z.boolean().default(true) });
export const acceptedInvitationSchema = z.looseObject({ accepted: z.boolean(), email: z.string(), role: clinicRoleSchema, emailConfirmationRequired: z.boolean(), verificationEmailSent: z.boolean() });
export const defaultSignatureSchema = z.object({ signaturePng: z.string().nullable() });
export const signatureSchema = z.looseObject({ participantId: z.string(), role: z.string(), status: z.string(), expiresAt: z.string(), contract: z.looseObject({ id: z.string(), followupId: z.string(), title: z.string(), version: z.number(), content: z.string().nullish() }) });
// Vencimentos combinados com o paciente (ADR 0021). A situação de cada um vem calculada da API.
export const installmentSchema = z.looseObject({
  position: z.number(), dueOn: z.string(), amountCents: z.number(), openCents: z.number(), status: z.enum(['paid', 'overdue', 'upcoming', 'void']),
});
/** O que falta receber, repartido: atrasado + a vencer + sem vencimento. */
export const receivableSchema = z.looseObject({ outstandingCents: z.number(), overdueCents: z.number(), upcomingCents: z.number(), undatedCents: z.number() });
/** Último envio do link de assinatura pelo WhatsApp conectado da clínica. `unconfirmed`: a mensagem pode ou não ter chegado. */
export const contractDeliverySchema = z.looseObject({
  status: z.enum(['sent', 'failed', 'unconfirmed']), sentAt: z.string().nullable(),
  /** O contrato ainda espera o paciente e nenhum link funciona: o telefone mudou ou o prazo do link acabou. */
  linkRevoked: z.boolean().optional(),
});
export const followupSchema = z.looseObject({
  id: z.string(),
  patientId: refId,
  /** `quote`: lista de procedimentos de um orçamento aceito (ADR 0024). */
  offerType: z.enum(['procedure', 'combo', 'plan', 'event', 'quote']).default('procedure'),
  eventDate: z.string().nullish(),
  offerName: z.string(),
  priceCents: z.number(),
  status: z.string().optional(),
  validUntil: z.string().nullish(),
  createdAt: z.string().nullish(),
  completedAt: z.string().nullish(),
  contracts: z.array(z.looseObject({ id: z.string().optional(), title: z.string().optional(), signedAt: z.string().nullish(), status: z.string().optional(), generationError: z.string().nullish(), patientSigned: z.boolean().optional(), professionalSigned: z.boolean().optional(), whatsapp: contractDeliverySchema.nullish() })).default([]),
  anamneses: z.array(followupAnamnesisSchema).default([]),
  blocked: z.boolean().default(false),
  items: z.array(followupItemSchema),
  // Ausente para quem não tem a permissão de pagamentos: nunca trate como "nada recebido".
  payments: z.array(z.looseObject({ id: z.string().optional(), amountCents: z.number(), method: z.string().optional(), installments: z.number().nullish(), receivedAt: z.string().optional() })).optional(),
  // Também só com `payments`. Não confundir com `payments[].installments`, as parcelas do cartão.
  installments: z.array(installmentSchema).optional(),
  receivable: receivableSchema.optional(),
});
export const appointmentItemSchema = z.looseObject({
  id: z.string(),
  confirmationStatus: z.string().optional(),
  followupId: z.string().nullish(),
  followupItemId: z.string().nullish(),
  procedureId: z.string(),
  procedureName: z.string(),
  quantity: z.number(),
  minutesEach: z.number(),
});
export const appointmentSchema = z.looseObject({
  id: z.string(),
  patientId: refId,
  professionalUserId: z.string().nullish(),
  // Nome de quem atende, mesmo que já tenha saído da equipe.
  professionalName: z.string().nullish(),
  /** Resposta do paciente pelo link; não é o status `confirmed`, que é atendimento realizado. */
  patientConfirmedAt: z.string().nullish(),
  /** Quando a recepção registrou a chegada (ADR 0019). */
  arrivedAt: z.string().nullish(),
  /** Marcado sobre um horário ocupado, por decisão de quem agendou (ADR 0020). */
  fitIn: z.boolean().optional(),
  startsAt: z.string(),
  endsAt: z.string(),
  status: z.string(),
  noShowReason: z.string().nullish(),
  notes: z.string().nullish(),
  /** O que já entrou para este atendimento (ADR 0026). Só em aberto e para quem tem `payments`: ausente não é "nada entrou". */
  payments: z.array(z.looseObject({ id: z.string(), followupId: z.string(), amountCents: z.number(), method: z.string(), receivedAt: z.string() })).optional(),
  items: z.array(appointmentItemSchema).default([]),
});
export const attendancePhotoSchema = z.looseObject({
  id: z.string(),
  objectKey: z.string(),
  phase: z.enum(['before', 'during', 'after']),
  notes: z.string().nullish(),
  createdAt: z.string().nullish(),
  url: z.string().nullish(),
});
export const attendanceSchema = z.looseObject({
  id: z.string(),
  patientId: refId,
  appointmentId: z.string().nullish(),
  followupId: z.string().nullish(),
  /** Avulso: sem acompanhamento. Não deduza por `followupId`, que no avulso aponta para a cobrança (ADR 0018). */
  standalone: z.boolean().optional(),
  status: z.string().optional(),
  cancellationReason: z.string().nullish(),
  performedByUserId: z.string().nullish(),
  performedByName: z.string().nullish(),
  procedureName: z.string(),
  performedAt: z.string(),
  durationMinutes: z.number().nullish(),
  data: jsonSchema.nullish(),
  schemaSnapshot: jsonSchema.nullish(),
  notes: z.string().nullish(),
  photos: z.array(attendancePhotoSchema).default([]),
});
const applicationUnit = z.enum(APPLICATION_UNITS);
const applicationTotal = z.object({ product: z.string(), unit: applicationUnit, quantity: z.string(), points: z.number() });
const applicationPoint = z.object({
  id: z.string(), view: z.enum(APPLICATION_VIEWS), x: z.number(), y: z.number(), product: z.string(), quantity: z.string(), unit: applicationUnit,
  lot: z.string().optional(), note: z.string().optional(),
});
export const applicationMapSchema = z.object({
  attendanceId: z.string(), version: z.number(), points: z.array(applicationPoint), totals: z.array(applicationTotal),
  canEdit: z.boolean(), readOnlyReason: z.object({ code: z.string(), message: z.string() }).nullable(),
});
export const previousApplicationMapSchema = z.object({
  previous: z.object({ attendanceId: z.string(), date: z.string(), procedureName: z.string(), points: z.array(applicationPoint) }).nullable(),
});
export const applicationProductSchema = z.object({ id: z.string(), name: z.string(), unit: applicationUnit, active: z.boolean() });
const applicationSummary = z.object({ points: z.number(), totals: z.array(applicationTotal) });
const historyPhoto = z.looseObject({ id: z.string().optional(), _id: z.string().optional(), attendanceId: z.string().optional(), phase: z.string().optional(), url: z.string().nullish(), createdAt: z.string().nullish() });
const historyEntry = z.looseObject({ type: z.string(), at: z.string(), title: z.string(), details: z.looseObject({ id: z.string().optional(), status: z.string().optional(), standalone: z.boolean().optional(), notes: z.union([z.string(), z.array(z.unknown())]).nullish(), photos: z.array(historyPhoto).optional(), photoCount: z.number().optional(), applicationMap: applicationSummary.optional() }).optional() });
// Sem a permissão de pagamentos, a API omite os valores pagos, pendentes e contratados.
export const relationshipSchema = z.looseObject({
  totals: z.looseObject({
    followups: z.number(), attendancesPerformed: z.number(), attendancesContracted: z.number(), minutesTotal: z.number(), attendancesWithoutDuration: z.number(),
    contractedCents: z.number().optional(), paidCents: z.number().optional(), pendingCents: z.number().optional(), dueForPerformedCents: z.number().optional(), noShows: z.number(),
  }),
  firstAttendanceAt: z.string().nullable(),
  lastAttendanceAt: z.string().nullable(),
  nextAppointmentAt: z.string().nullable(),
  averageIntervalDays: z.number().nullable(),
  monthly: z.array(z.looseObject({ month: z.string(), attendances: z.number(), minutes: z.number(), paidCents: z.number().optional() })),
  followups: z.array(z.looseObject({ id: z.string(), offerName: z.string(), priceCents: z.number(), paidCents: z.number().optional(), pendingCents: z.number().optional(), sessionsTotal: z.number(), sessionsPerformed: z.number() })),
  procedures: z.array(z.looseObject({ name: z.string(), attendances: z.number(), minutes: z.number() })),
});
export const patientHistorySchema = z.looseObject({ patient: patientSchema, events: z.array(historyEntry), pending: z.array(historyEntry) });
export const publicFormSchema = z.looseObject({ title: z.string(), schema: jsonSchema, draft: jsonSchema });
/** A política no contexto da clínica do link; sem ela, a geral. */
const privacyPath = z.string().default(LEGAL_PATHS.privacy);
export const publicAnamnesisSchema = z.looseObject({
  title: z.string(), description: z.string().nullable().optional(), schema: jsonSchema, draft: jsonSchema,
  branding: z.looseObject({ clinicName: z.string(), professionalName: z.string().nullable(), professionalRegistration: z.string().nullable() }).optional(),
  privacyPath,
});

const pixKeyType = z.enum(['cpf', 'cnpj', 'email', 'phone', 'random']);
// Quem só cobra recebe apenas `configured`; a chave vai só para quem gerencia a clínica.
export const pixSettingsSchema = z.looseObject({
  configured: z.boolean(),
  keyType: pixKeyType.optional(),
  key: z.string().optional(),
  merchantName: z.string().optional(),
  merchantCity: z.string().optional(),
  qrMerchantName: z.string().optional(),
  qrMerchantCity: z.string().optional(),
  testPayload: z.string().optional(),
});
export const pixChargeSchema = z.looseObject({ payload: z.string().min(1), amountCents: z.number().int().positive(), merchantName: z.string() });
export const messageTemplateSchema = z.looseObject({
  kind: z.enum(MESSAGE_TEMPLATE_KINDS),
  body: z.string(), defaultBody: z.string(), custom: z.boolean(),
});
export const messageTemplatesSchema = z.looseObject({ customizable: z.boolean(), maxLength: z.number(), templates: z.array(messageTemplateSchema) });
export const whatsappConnectionSchema = z.looseObject({
  configured: z.boolean(),
  state: z.enum(['disconnected', 'waiting_qr', 'connected', 'dropped', 'unavailable']),
  qrCode: z.string().startsWith('data:image/png;base64,').nullable(),
  phone: z.string().nullable(),
  autoConfirm: z.boolean(),
  // Uma API anterior ao envio do contrato não manda o campo.
  autoContract: z.boolean().default(false),
});
// Uma API anterior ao envio automático não manda `whatsappAuto` nem `autoDelivery`: a lista e o envio manual seguem valendo.
export const upcomingConfirmationsSchema = z.looseObject({
  date: z.string(), isTomorrow: z.boolean(), timeZone: z.string(),
  whatsappAuto: z.looseObject({ active: z.boolean(), dropped: z.boolean() }).default({ active: false, dropped: false }),
  appointments: z.array(z.looseObject({
    id: z.string(), patientId: z.string(), patientName: z.string(), patientPhone: z.string().nullable(), professionalName: z.string().nullable(),
    startsAt: z.string(), patientConfirmedAt: z.string().nullable(),
    confirmation: z.looseObject({ status: z.enum(['not_requested', 'pending', 'confirmed']), linkCreatedAt: z.string().nullable() }),
    autoDelivery: z.enum(['sent', 'failed']).nullable().default(null),
  })),
});
export const confirmationLinkSchema = z.looseObject({ url: z.string(), expiresAt: z.string(), confirmedAt: z.string().nullable() });
export const publicConfirmationSchema = z.looseObject({ clinicName: z.string(), logoUrl: z.string().nullish(), patientFirstName: z.string(), date: z.string(), time: z.string(), confirmed: z.boolean(), privacyPath });
export const clinicIdentificationSchema = z.looseObject({ name: z.string(), cnpj: z.string().optional(), address: z.string().optional(), phone: z.string().optional() });

// Financeiro da clínica (`/api/finance/*`), recibo e dados da clínica. Valores em centavos; datas civis no fuso da clínica.
export const expenseSchema = z.looseObject({
  id: z.string(), description: z.string(), category: z.enum(['rent', 'supplies', 'staff', 'equipment', 'marketing', 'taxes', 'services', 'other']),
  amountCents: z.number(), dueOn: z.string(), paidOn: z.string().nullable(), overdue: z.boolean(),
});
const civilPeriod = z.looseObject({ from: z.string(), to: z.string() });
// `percent` nulo: o período anterior foi zero, então não existe percentual.
const variation = z.looseObject({ currentCents: z.number(), previousCents: z.number(), changeCents: z.number(), percent: z.number().nullable() });
const monthTotals = z.looseObject({ receivedCents: z.number(), expensesCents: z.number(), balanceCents: z.number() });
export const financeReportSchema = monthTotals.extend({
  month: z.string(),
  periods: z.looseObject({ current: civilPeriod, previous: civilPeriod, inProgress: z.boolean() }),
  comparison: z.looseObject({ received: variation, expenses: variation, balance: variation }),
  series: z.array(monthTotals.extend({ month: z.string() })),
  // Posição de hoje, não do mês.
  receivableCents: z.number(),
  openExpenses: z.looseObject({ count: z.number(), amountCents: z.number(), overdueCount: z.number(), overdueCents: z.number() }),
});
/** `releasedCents`: do valor das sessões, o que o paciente pagou no mês. `pendingCents`: o que ainda faltava pagar no fim dele. */
const commissionGroup = z.looseObject({ attendances: z.number(), withoutValue: z.number(), valueCents: z.number(), releasedCents: z.number(), pendingCents: z.number() });
export const commissionSummarySchema = z.looseObject({
  month: z.string(),
  totals: z.array(commissionGroup.extend({ userId: z.string(), name: z.string(), commissionCents: z.number() })),
  withoutRate: z.array(commissionGroup.extend({ userId: z.string(), name: z.string() })),
  withoutProfessional: commissionGroup,
});
export const commissionDetailSchema = z.looseObject({
  month: z.string(), userId: z.string(), name: z.string(),
  summary: commissionGroup.extend({ commissionCents: z.number() }),
  lines: z.array(z.looseObject({
    attendanceId: z.string(), date: z.string(), patientName: z.string(), procedureName: z.string(),
    valueCents: z.number().nullable(), releasedCents: z.number().nullable(), pendingCents: z.number().nullable(), basisPoints: z.number().nullable(), commissionCents: z.number().nullable(),
  })),
});
export const commissionMemberSchema = z.looseObject({
  userId: z.string(), name: z.string(), role: clinicRoleSchema, active: z.boolean(),
  rates: z.array(z.object({ startsOn: z.string(), basisPoints: z.number() })),
});
export const receiptSchema = z.looseObject({
  number: z.string(), paymentId: z.string(),
  clinic: z.looseObject({ name: z.string(), cnpj: z.string().nullable(), address: z.string().nullable(), phone: z.string().nullable(), logoUrl: z.string().nullable() }),
  patient: z.looseObject({ name: z.string(), cpf: z.string().nullish() }),
  offer: z.looseObject({ type: z.enum(['procedure', 'combo', 'plan', 'event', 'quote']), name: z.string() }),
  amountCents: z.number(), amountInWords: z.string(), method: z.string(), installments: z.number().nullish(), date: z.string(),
});
export const clinicProfileSchema = z.looseObject({ name: z.string(), cnpj: z.string().nullable(), address: z.string().nullable(), phone: z.string().nullable() });

// Funil de oportunidades (`/api/crm/opportunities`, ADR 0014). Etapas e listas são fixas na API.
export const OPPORTUNITY_STAGES = ['new', 'contacted', 'evaluation_scheduled', 'quote', 'won', 'lost'] as const;
export const OPPORTUNITY_ORIGINS = ['manual', 'site', 'whatsapp', 'instagram', 'referral', 'other'] as const;
export const LOST_REASONS = ['price', 'no_response', 'competitor', 'not_interested', 'timing', 'other'] as const;
const opportunityStage = z.enum(OPPORTUNITY_STAGES);
export const QUOTE_STATUSES = ['draft', 'sent', 'accepted', 'opened', 'cancelled'] as const;
export const opportunityCardSchema = z.looseObject({
  id: z.string(), name: z.string(), stage: opportunityStage, origin: z.enum(OPPORTUNITY_ORIGINS), interest: z.string().nullish(),
  procedureId: z.string().nullable(), procedureName: z.string().nullable(), valueCents: z.number().nullable(), patientId: z.string().nullable(),
  lostReason: z.enum(LOST_REASONS).nullable(), lastMovedAt: z.string(), createdAt: z.string(),
  /** O orçamento não cancelado mais recente. */
  quote: z.looseObject({ id: z.string(), number: z.number(), status: z.enum(QUOTE_STATUSES), totalCents: z.number(), expired: z.boolean() }).optional(),
});
export const opportunityBoardSchema = z.looseObject({
  closedDays: z.number(),
  columns: z.array(z.looseObject({ stage: opportunityStage, count: z.number(), valueCents: z.number(), opportunities: z.array(opportunityCardSchema) })),
});
const opportunityPerson = z.looseObject({ userId: z.string(), name: z.string() }).nullable();
export const opportunitySchema = opportunityCardSchema.extend({
  phone: z.string().nullable(), notes: z.string().nullable(), lostNote: z.string().nullable(), createdBy: opportunityPerson,
  patient: z.looseObject({ id: z.string(), fullName: z.string(), active: z.boolean() }).nullable(),
  events: z.array(z.looseObject({
    id: z.string(), type: z.string(), fromStage: opportunityStage.nullable(), toStage: opportunityStage.nullable(), createdAt: z.string(), actor: opportunityPerson,
  })),
});
export const opportunityMoveSchema = z.looseObject({ placement: z.enum(['before', 'end', 'end_fallback']), opportunity: opportunityCardSchema });
const conversionPatient = z.looseObject({ id: z.string(), fullName: z.string() });
export const conversionSchema = z.looseObject({ outcome: z.enum(['created', 'linked', 'already_linked']), patient: conversionPatient });
/** Corpo do 409 em que a pessoa precisa decidir. */
export const conversionConflictSchema = z.looseObject({ code: z.enum(['CRM_PATIENT_CHOICE_REQUIRED', 'CRM_PATIENT_INACTIVE_MATCH']), candidates: z.array(conversionPatient).min(1) });

// Radar de recuperação (`/api/crm/recovery`, ADR 0015): calculado a cada leitura; só as ações são gravadas.
export const RECOVERY_TYPES = ['no_show_risk', 'overdue_installment', 'open_balance', 'stale_quote', 'overdue_return'] as const;
/** Só os tipos que esta versão conhece: um tipo novo da API some da tela, em vez de derrubar o radar inteiro. */
const knownRecovery = <T extends { type: string }>(entries: T[]) => entries.filter(({ type }) => (RECOVERY_TYPES as readonly string[]).includes(type));
const typed = z.array(z.looseObject({ type: z.string() }));
const recoveryType = z.enum(RECOVERY_TYPES);
const recoveryActionKind = z.enum(['contacted', 'recovered', 'dismissed']);
export const recoveryItemSchema = z.looseObject({
  type: recoveryType, key: z.string(),
  person: z.looseObject({ name: z.string(), patientId: z.string().nullable(), opportunityId: z.string().nullable() }),
  phone: z.string().nullable(),
  /** Dia civil da situação: do horário, da última movimentação, da última sessão ou do vencimento mais antigo. */
  referenceDate: z.string(),
  valueCents: z.number().nullable(),
  message: z.looseObject({ templateKind: z.enum(['confirmation', 'charge', 'return', 'recovery']), date: z.string().optional(), time: z.string().optional(), amountCents: z.number().nullish() }),
  lastAction: z.looseObject({ id: z.string(), action: recoveryActionKind, valueCents: z.number().nullable(), createdAt: z.string(), actor: z.looseObject({ name: z.string() }) }).nullable(),
  /** Só nos chamados recentes: a ocorrência em que a pessoa foi chamada. */
  contactId: z.string().optional(),
  // Conforme a lista.
  appointmentId: z.string().optional(), previousNoShows: z.number().optional(), procedureNames: z.array(z.string()).optional(),
  procedureName: z.string().nullish(), dueOn: z.string().nullish(), offerName: z.string().optional(), overdueInstallments: z.number().optional(),
});
export const recoverySchema = z.looseObject({
  clinicName: z.string(),
  recovered: z.looseObject({ month: z.string(), count: z.number(), valueCents: z.number() }),
  lists: typed.transform(knownRecovery).pipe(z.array(z.looseObject({
    type: recoveryType, available: z.boolean(), total: z.number(), confirmationLinkAvailable: z.boolean().optional(),
    confirmationDay: z.looseObject({ date: z.string(), isTomorrow: z.boolean() }).optional(), items: z.array(recoveryItemSchema),
  }))),
  recentContacts: z.looseObject({ total: z.number(), items: typed }).transform(({ total, items }) => {
    const known = knownRecovery(items);
    return { total: total - (items.length - known.length), items: known };
  }).pipe(z.object({ total: z.number(), items: z.array(recoveryItemSchema) })),
});
export const recoveryActionSchema = z.looseObject({ id: z.string(), key: z.string(), action: recoveryActionKind, valueCents: z.number().nullable() });

// Painel do dia (`/api/dashboard/today`). O que a pessoa não pode ver não vem na resposta: ausência não é zero.
export const dashboardSchema = z.looseObject({
  date: z.string(), timeZone: z.string(),
  agenda: z.array(z.looseObject({
    appointmentId: z.string(), startsAt: z.string(), endsAt: z.string(), time: z.string(), patient: z.looseObject({ id: z.string(), name: z.string() }),
    professional: z.looseObject({ userId: z.string(), name: z.string() }).nullable(),
    procedures: z.array(z.looseObject({ name: z.string(), quantity: z.number() })), status: z.string(), patientConfirmedAt: z.string().nullable(), fitIn: z.boolean().optional(),
  })).optional(),
  payments: z.looseObject({
    receivables: z.array(z.looseObject({ patientId: z.string(), name: z.string(), balanceCents: z.number() })),
    receivedTodayCents: z.number().optional(), receivableTotalCents: z.number().optional(),
  }).optional(),
  todo: z.array(z.looseObject({ type: z.string(), count: z.number(), target: z.record(z.string(), z.string()), date: z.string().optional(), isTomorrow: z.boolean().optional(), amountCents: z.number().optional() })),
  unavailable: z.array(z.string()),
});

export const createdSchema = z.looseObject({ id: z.string() });
export const saasPlanSchema = z.looseObject({
  id: z.enum(['free', 'standard', 'pro']),
  name: z.string(),
  rank: z.number(),
  capabilities: z.array(z.string()),
  priceCents: z.number().nullable(),
  billingInterval: z.enum(['month', 'year']).nullable(),
});
export const saasSubscriptionSchema = z.looseObject({
  effectivePlan: z.enum(['free', 'standard', 'pro']),
  entitlements: z.array(z.string()).default([]),
  // Funcionalidades do plano efetivo, sem exceções da clínica: separa "o plano não inclui" de "a clínica perdeu por exceção".
  // Opcional: a API anterior não a enviava; ausente, o front não afirma o motivo (nem faz upsell).
  planFeatures: z.array(z.string()).optional(),
  subscription: z.looseObject({
    planId: z.string(), status: z.enum(['active', 'paused', 'inactive']),
    startedAt: z.string(), endedAt: z.string().nullable(),
  }).nullable(),
  pendingRequest: z.looseObject({
    id: z.string(), requestedPlanId: z.enum(['free', 'standard', 'pro']), createdAt: z.string(),
  }).nullable().optional(),
});
export const requestSchema = z.looseObject({ id: z.string(), url: z.string() });
export const anySchema = z.unknown();

export type Patient = z.infer<typeof patientSchema>;
export type Procedure = z.infer<typeof procedureSchema>;
export type Anamnesis = z.infer<typeof anamnesisSchema>;
export type Contract = z.infer<typeof contractSchema>;
export type ContractVersion = z.infer<typeof contractVersionSchema>;
export type AnamnesisVersion = z.infer<typeof anamnesisVersionSchema>;
export type Combo = z.infer<typeof comboSchema>;
export type FollowupItem = z.infer<typeof followupItemSchema>;
export type Plan = z.infer<typeof planSchema>;
export type EventOffer = z.infer<typeof eventSchema>;
export type ProfessionalProfile = z.infer<typeof professionalProfileSchema>;
export type Account = z.infer<typeof accountSchema>;
export type Professional = z.infer<typeof professionalSchema>;
export type TeamMember = z.infer<typeof teamMemberSchema>;
export type TeamInvitation = z.infer<typeof teamInvitationSchema>;
export type InvitationDelivery = z.infer<typeof invitationDeliverySchema>;
export type PublicInvitation = z.infer<typeof publicInvitationSchema>;
export type AcceptedInvitation = z.infer<typeof acceptedInvitationSchema>;
export type PixSettings = z.infer<typeof pixSettingsSchema>;
export type PixCharge = z.infer<typeof pixChargeSchema>;
export type MessageTemplate = z.infer<typeof messageTemplateSchema>;
export type SignaturePending = z.infer<typeof signaturePendingSchema>;
export type ContractDelivery = z.infer<typeof contractDeliverySchema>;
export type AnamnesisHistoryEntry = z.infer<typeof anamnesisHistorySchema>['entries'][number];
export type WhatsappConnection = z.infer<typeof whatsappConnectionSchema>;
export type UpcomingConfirmation = z.infer<typeof upcomingConfirmationsSchema>['appointments'][number];
export type PublicConfirmation = z.infer<typeof publicConfirmationSchema>;
export type Expense = z.infer<typeof expenseSchema>;
export type FinanceReport = z.infer<typeof financeReportSchema>;
export type CommissionSummary = z.infer<typeof commissionSummarySchema>;
export type CommissionDetail = z.infer<typeof commissionDetailSchema>;
export type CommissionMember = z.infer<typeof commissionMemberSchema>;
export type Receipt = z.infer<typeof receiptSchema>;
export type ClinicProfile = z.infer<typeof clinicProfileSchema>;
export type OpportunityStage = (typeof OPPORTUNITY_STAGES)[number];
export type OpportunityOrigin = (typeof OPPORTUNITY_ORIGINS)[number];
export type LostReason = (typeof LOST_REASONS)[number];
export type OpportunityCard = z.infer<typeof opportunityCardSchema>;
export type OpportunityBoard = z.infer<typeof opportunityBoardSchema>;
export type Opportunity = z.infer<typeof opportunitySchema>;
export type Conversion = z.infer<typeof conversionSchema>;
export type ConversionCandidate = Conversion['patient'];
export type RecoveryType = (typeof RECOVERY_TYPES)[number];
export type RecoveryItem = z.infer<typeof recoveryItemSchema>;
export type Recovery = z.infer<typeof recoverySchema>;
export type Dashboard = z.infer<typeof dashboardSchema>;
export type FollowupAnamnesis = z.infer<typeof followupAnamnesisSchema>;
export type AppliedAnamnesis = z.infer<typeof appliedAnamnesisSchema>;
export type Followup = z.infer<typeof followupSchema>;
export type Installment = z.infer<typeof installmentSchema>;
export type Attendance = z.infer<typeof attendanceSchema>;
export type ApplicationMap = z.infer<typeof applicationMapSchema>;
export type ApplicationSummary = z.infer<typeof applicationSummary>;
export type AttendancePhoto = z.infer<typeof attendancePhotoSchema>;
export type Appointment = z.infer<typeof appointmentSchema>;
export type Relationship = z.infer<typeof relationshipSchema>;
export type PatientHistory = z.infer<typeof patientHistorySchema>;

export const signatureHistorySchema = z.looseObject({
  /** Só em geração que falhou: o que completar, ou a mensagem genérica. */
  generationError: z.string().nullish(),
  process: z.looseObject({ id: z.string(), status: z.string(), statusLabel: z.string(), followupContractId: z.string() }),
  contract: z.looseObject({ id: z.string(), title: z.string(), version: z.number(), required: z.boolean(), status: z.string() }),
  document: z.looseObject({
    id: z.string(),
    currentRevisionId: z.string().nullish(),
    hasExternalSignatures: z.boolean().optional(),
    revisions: z.array(z.looseObject({
      id: z.string(), version: z.number(), originLabel: z.string(), hash: z.string(),
      createdAt: z.string(), downloadUrl: z.string().nullish(),
      promotedBy: z.looseObject({ role: z.string(), methodLabel: z.string() }).nullish(),
    })).default([]),
  }).nullish(),
  participants: z.array(z.looseObject({ id: z.string(), role: z.string(), roleLabel: z.string(), status: z.string(), statusLabel: z.string(), signedAt: z.string().nullish() })).default([]),
  operations: z.array(z.looseObject({ id: z.string(), methodLabel: z.string(), statusLabel: z.string(), createdAt: z.string(), confirmedAt: z.string().nullish() })).default([]),
  externalAttempts: z.array(z.looseObject({ id: z.string(), lifecycleLabel: z.string(), validationLabel: z.string().nullish() })).default([]),
  events: z.array(z.looseObject({ id: z.string(), label: z.string(), occurredAt: z.string(), method: z.string().nullish(), revision: z.string().nullish(), actor: z.looseObject({ role: z.string(), name: z.string() }) })).default([]),
  notice: z.string().optional(),
});
export type SignatureHistory = z.infer<typeof signatureHistorySchema>;

// Editor do site da clínica (`/api/clinic/site`, ADR 0016).
export const sitePhotoSchema = z.object({ id: z.string(), url: z.string(), alt: z.string(), width: z.number(), height: z.number() });
export const sitePhotosSchema = z.object({ photos: z.array(sitePhotoSchema) });
export const clinicSiteSchema = z.looseObject({
  /** Falso até o primeiro salvamento: os campos vêm vazios e o endereço é só uma sugestão. */
  saved: z.boolean(), published: z.boolean(), publicUrl: z.string(), interestForm: z.boolean(),
  clinic: z.looseObject({ name: z.string(), logoUrl: z.string().nullable() }),
  site: z.looseObject({
    slug: z.string(), title: z.string(), description: z.string(), about: z.string().nullable(), theme: z.string(), hours: z.string().nullable(),
    address: z.string().nullable(), instagram: z.string().nullable(), whatsapp: z.string().nullable(), logoPlate: z.enum(['light', 'dark', 'mid']).nullable(),
    services: z.array(z.looseObject({ procedureId: z.string(), showPrice: z.boolean(), name: z.string(), durationMinutes: z.number(), priceCents: z.number(), active: z.boolean() })),
  }),
  photos: z.array(sitePhotoSchema),
});
export const siteSlugSchema = z.looseObject({ value: z.string(), available: z.boolean(), problem: z.enum(['invalid', 'reserved', 'taken']).nullable(), suggestion: z.string().nullable() });
export const sitePreviewSchema = z.looseObject({ html: z.string() });
export type ClinicSite = z.infer<typeof clinicSiteSchema>;
export type SitePhoto = z.infer<typeof sitePhotoSchema>;
