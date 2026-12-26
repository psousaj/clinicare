import type { ApplicationUnit } from '@clinicare/config/application-map';
import { LEGAL_VERSION } from '@clinicare/config/legal';
import { keepPreviousData, queryOptions, useMutation, useQueryClient, type QueryClient, type QueryKey } from '@tanstack/react-query';
import { toast } from 'sonner';
import { z } from 'zod';
import { api, ApiError, CONSENT_REQUIRED, CONSENT_VERSION_UNKNOWN, fetchOrExplain, RATE_LIMITED } from './api';
import { moveCard, putBack, type OpportunityMove } from './opportunities';
import { createIdempotencyKey, randomUuid } from './idempotency';
import { sha256Hex } from './sha256';
import { clinicIdentificationSchema, clinicSiteSchema, sitePhotosSchema, sitePreviewSchema, siteSlugSchema, applicationMapSchema, applicationProductSchema, previousApplicationMapSchema, conversionSchema, dashboardSchema, recoveryActionSchema, recoverySchema, opportunityBoardSchema, opportunityMoveSchema, opportunitySchema, clinicProfileSchema, commissionDetailSchema, commissionMemberSchema, commissionSummarySchema, expenseSchema, financeReportSchema, receiptSchema, acceptedInvitationSchema, confirmationLinkSchema, messageTemplateSchema, messageTemplatesSchema, pixChargeSchema, pixSettingsSchema, publicConfirmationSchema, upcomingConfirmationsSchema, whatsappConnectionSchema, anamnesisAlertsSchema, anamnesisHistorySchema, anamnesisSchema, anySchema, accountSchema, appointmentSchema, appliedAnamnesisSchema, contractSchema, createdSchema, comboSchema, eventSchema, invitationDeliverySchema, planSchema, professionalSchema, publicInvitationSchema, teamMemberSchema, teamSchema, patientHistorySchema, professionalProfileSchema, relationshipSchema, patientSchema, followupSchema, procedureSchema, publicAnamnesisSchema, publicFormSchema, requestSchema, attendanceSchema, sessionSchema, signatureHistorySchema, signaturePendingSchema, defaultSignatureSchema, saasPlanSchema, saasSubscriptionSchema, type ApplicationMap, type Appointment, type ClinicSite, type Expense, type WhatsappConnection } from './schemas';

export const keys = {
  saasPlans: ['saas-plans'] as const,
  saasSubscription: ['saas-subscription'] as const,
  patients: ['patients'] as const,
  procedures: ['procedures'] as const,
  anamneses: ['anamneses'] as const,
  contracts: ['contracts'] as const,
  combos: ['combos'] as const,
  plans: ['plans'] as const,
  events: ['events'] as const,
  followups: ['followups'] as const,
  appointments: ['appointments'] as const,
  history: (patientId: string) => ['patients', patientId, 'history'] as const,
  attendances: ['attendances'] as const,
  relationship: (patientId: string) => ['patients', patientId, 'relationship'] as const,
  attendance: (id: string) => ['attendances', id] as const,
  // Sob o atendimento: o que o muda (ex.: cancelar) também relê o mapa.
  applicationMap: (attendanceId: string) => ['attendances', attendanceId, 'applications'] as const,
  applicationProducts: ['application-products'] as const,
  publicForm: (token: string) => ['public-form', token] as const,
  signaturePending: ['signature-pending'] as const,
  professionalProfile: ['professional-profile'] as const,
  session: ['session'] as const,
  signatureHistory: (followupContractId: string) => ['signature-history', followupContractId] as const,
  defaultSignature: ['default-signature'] as const,
  professionals: ['professionals'] as const,
  team: ['team'] as const,
  pixSettings: ['pix-settings'] as const,
  finance: ['finance'] as const,
  opportunities: ['opportunities'] as const,
  recovery: ['recovery'] as const,
  dashboard: ['dashboard'] as const,
  /** Fila e caixa do dia (`lib/reception.ts`). */
  reception: ['reception'] as const,
  clinicProfile: ['clinic-profile'] as const,
  messageTemplates: ['message-templates'] as const,
  clinicSite: ['clinic-site'] as const,
  whatsapp: ['whatsapp'] as const,
  // Sob a agenda: toda mudança em agendamento também refaz esta lista.
  upcomingConfirmations: ['appointments', 'upcoming-confirmations'] as const,
};

const list = <S extends z.ZodType>(key: QueryKey, path: string, schema: S) =>
  queryOptions({ queryKey: key, queryFn: () => api(path, { schema: z.array(schema), fallbackError: 'Não foi possível carregar os dados.' }) });

export const patientsQuery = list(keys.patients, '/api/patients', patientSchema);
export const proceduresQuery = list(keys.procedures, '/api/procedures', procedureSchema);
export const anamnesesQuery = list(keys.anamneses, '/api/anamneses', anamnesisSchema);
export const contractsQuery = list(keys.contracts, '/api/contracts', contractSchema);
export const combosQuery = list(keys.combos, '/api/combos', comboSchema);
export const plansQuery = list(keys.plans, '/api/plans', planSchema);
// A matriz de planos é catálogo quase estático e nenhuma mutation a altera (pedidos de plano invalidam só a assinatura):
// pode ficar em cache por 10 minutos.
export const saasPlansQuery = queryOptions({ ...list(keys.saasPlans, '/api/saas/plans', saasPlanSchema), staleTime: 10 * 60 * 1000 });
// Plano e exceções da clínica mudam no painel administrativo, fora desta aba: a assinatura recarrega ao focar a janela
// (o padrão do cliente desliga isso) e, no layout autenticado, a cada minuto (`useSaasSubscriptionPolling`, um único
// observador com timer). Um 403 `SAAS_CAPABILITY_REQUIRED` a invalida na hora.
export const SAAS_SUBSCRIPTION_REFETCH_MS = 60_000;
export const saasSubscriptionQuery = queryOptions({
  queryKey: keys.saasSubscription,
  queryFn: () => api('/api/saas/subscription', { schema: saasSubscriptionSchema, fallbackError: 'Não foi possível carregar a assinatura da clínica.' }),
  refetchOnWindowFocus: true,
});
export const eventsQuery = list(keys.events, '/api/events', eventSchema);
export const followupsQuery = list(keys.followups, '/api/followups', followupSchema);
export const signaturePendingQuery = list(keys.signaturePending, '/api/signature-pending', signaturePendingSchema);
export const professionalProfileQuery = queryOptions({
  queryKey: keys.professionalProfile,
  queryFn: () => api('/api/auth/professional-profile', { schema: professionalProfileSchema.nullable(), fallbackError: 'Não foi possível carregar o registro profissional.' }),
});
export const defaultSignatureQuery = queryOptions({
  queryKey: keys.defaultSignature,
  queryFn: () => api('/api/auth/default-signature', { schema: defaultSignatureSchema, fallbackError: 'Não foi possível carregar sua assinatura padrão.' }),
});
export const useSaveDefaultSignature = () =>
  useApiMutation({
    mutationFn: (signaturePng: string | null) => api('/api/auth/default-signature', { method: 'PUT', body: { signaturePng }, schema: defaultSignatureSchema }),
    invalidate: [keys.defaultSignature],
    success: 'Assinatura padrão salva.',
  });
export const sessionQuery = queryOptions({
  queryKey: keys.session,
  queryFn: () => api('/api/auth/get-session', { schema: sessionSchema, fallbackError: 'Não foi possível carregar a sessão.' }),
});
export const accountQuery = queryOptions({
  queryKey: ['account'] as const,
  queryFn: () => api('/api/auth/me', { schema: accountSchema, fallbackError: 'Não foi possível carregar os dados da conta.' }),
  // Traz também papel e permissões, que um administrador pode ampliar enquanto a pessoa está logada.
  refetchOnWindowFocus: true,
});
export const useSaveProfessionalProfile = () =>
  useApiMutation({
    mutationFn: (body: { registrationType: string; registrationNumber: string; registrationState?: string | null }) =>
      api('/api/auth/professional-profile', { method: 'PUT', body, schema: professionalProfileSchema }),
    invalidate: [keys.professionalProfile],
    success: 'Registro profissional salvo. Novos contratos já saem carimbados.',
  });
export const useUpdateAccount = () =>
  useApiMutation({
    mutationFn: (body: { name?: string; clinicName?: string }) =>
      api('/api/auth/me', { method: 'PATCH', body, schema: accountSchema }),
    invalidate: [['account'], keys.session, keys.clinicProfile],
    success: (_, { clinicName }) => clinicName === undefined ? 'Nome atualizado.' : 'Dados da clínica atualizados.',
  });
/** Envia (`Blob` já preparado em lib/imageFile) ou remove (`null`) a foto de quem está logado. */
export const useOwnPhoto = () =>
  useApiMutation({
    mutationFn: async (image: Blob | null) => {
      await api('/api/auth/me/photo', { method: image ? 'PUT' : 'DELETE', body: image ?? undefined, schema: z.looseObject({ photoUrl: z.string().nullable() }) });
    },
    invalidate: [['account'], keys.team, keys.professionals],
    success: (_, image) => image ? 'Foto salva.' : 'Foto removida.',
  });
/** O mesmo para a logo da clínica (só `clinic.manage`). */
export const useClinicLogo = () =>
  useApiMutation({
    mutationFn: async (image: Blob | null) => {
      await api('/api/clinic/logo', { method: image ? 'PUT' : 'DELETE', body: image ?? undefined, schema: z.looseObject({ logoUrl: z.string().nullable() }) });
    },
    invalidate: [['account']],
    success: (_, image) => image ? 'Logo salva.' : 'Logo removida.',
  });
export const useChangeAccountEmail = () =>
  useApiMutation({
    mutationFn: (newEmail: string) =>
      api('/api/auth/change-email', {
        method: 'POST',
        body: { newEmail },
        schema: z.object({ email: z.string(), status: z.literal('verification-sent') }),
      }),
    invalidate: [],
    success: 'Link de confirmação enviado ao novo e-mail. O endereço só muda após a confirmação.',
  });
export const useChangeAccountPassword = () =>
  useApiMutation({
    mutationFn: (body: { currentPassword: string; newPassword: string }) =>
      api('/api/auth/change-password', { method: 'POST', body, schema: z.object({ success: z.literal(true) }) }),
    invalidate: [],
    success: 'Senha atualizada. Entre novamente com sua nova senha.',
  });
export const useUpdateInitialPasswordChoice = () =>
  useApiMutation({
    mutationFn: (choice: 'accepted' | 'declined') =>
      api('/api/auth/initial-password-choice', { method: 'POST', body: { choice }, schema: z.object({ choice: z.enum(['accepted', 'declined']) }) }),
    invalidate: [['account']],
  });
export const signatureHistoryQuery = (followupContractId: string) =>
  queryOptions({ queryKey: keys.signatureHistory(followupContractId), queryFn: () => api(`/api/signature-history?followupContractId=${followupContractId}`, { schema: signatureHistorySchema, fallbackError: 'Não foi possível carregar o histórico de assinaturas.' }) });
export const appliedAnamnesisQuery = (id: string) =>
  queryOptions({ queryKey: ['applied-anamnesis', id] as const, queryFn: () => api(`/api/patient-anamneses/${id}`, { schema: appliedAnamnesisSchema, fallbackError: 'Não foi possível carregar as respostas.' }) });
export const attendancesQuery = list(keys.attendances, '/api/attendances', attendanceSchema);
export const appointmentsQuery = list(keys.appointments, '/api/appointments', appointmentSchema);
// Agendamentos em aberto da clínica para a ficha de quem não vê o histórico clínico; a lista padrão só cobre 14 dias.
const OPEN_APPOINTMENTS_DAYS = 365;
export const openAppointmentsQuery = queryOptions({
  queryKey: [...keys.appointments, 'open'] as const,
  queryFn: () => {
    const now = Date.now(), day = 86_400_000;
    const range = new URLSearchParams({ from: new Date(now - 7 * day).toISOString(), to: new Date(now + OPEN_APPOINTMENTS_DAYS * day).toISOString() });
    return api(`/api/appointments?${range}`, { schema: z.array(appointmentSchema), fallbackError: 'Não foi possível carregar os agendamentos.' });
  },
});
/** Agenda desde um dia civil: a lista padrão só volta 7 dias, e um agendamento sem registro pode ser mais antigo. */
export const appointmentsSinceQuery = (date: string) => queryOptions({
  queryKey: [...keys.appointments, 'since', date] as const,
  queryFn: () => {
    const day = 86_400_000, range = new URLSearchParams({ from: new Date(Date.parse(`${date}T00:00:00Z`)).toISOString(), to: new Date(Date.now() + 14 * day).toISOString() });
    return api(`/api/appointments?${range}`, { schema: z.array(appointmentSchema), fallbackError: 'Não foi possível carregar os agendamentos.' });
  },
});
/**
 * O período à vista na agenda, por datas civis com as duas pontas. Pede em UTC com folga, e a grade ignora o que sobra. Começa
 * na véspera: a API devolve pelo horário de início, e o que cruzou a meia-noite começou no dia anterior.
 */
export const appointmentsBetweenQuery = ({ from, to }: { from: string; to: string }) => queryOptions({
  queryKey: [...keys.appointments, 'between', from, to] as const,
  queryFn: () => {
    const range = new URLSearchParams({ from: new Date(Date.parse(`${from}T00:00:00Z`) - 86_400_000).toISOString(), to: new Date(Date.parse(`${to}T00:00:00Z`) + 2 * 86_400_000).toISOString() });
    return api(`/api/appointments?${range}`, { schema: z.array(appointmentSchema), fallbackError: 'Não foi possível carregar os agendamentos.' });
  },
});
export const professionalsQuery = list(keys.professionals, '/api/professionals', professionalSchema);
export const patientQuery = (patientId: string) =>
  queryOptions({ queryKey: [...keys.patients, patientId, 'record'] as const, queryFn: () => api(`/api/patients/${patientId}`, { schema: patientSchema, fallbackError: 'Não foi possível carregar o paciente.' }) });
export const teamQuery = queryOptions({ queryKey: keys.team, queryFn: () => api('/api/team', { schema: teamSchema, fallbackError: 'Não foi possível carregar a equipe.' }) });
export const attendanceQuery = (id: string) =>
  queryOptions({ queryKey: keys.attendance(id), queryFn: () => api(`/api/attendances/${id}`, { schema: attendanceSchema, fallbackError: 'Não foi possível carregar o atendimento.' }) });
// Relê ao voltar para a aba: duas telas no mesmo mapa descobrem a diferença antes de salvar.
export const applicationMapQuery = (attendanceId: string) =>
  queryOptions({ queryKey: keys.applicationMap(attendanceId), queryFn: () => api(`/api/attendances/${attendanceId}/applications`, { schema: applicationMapSchema, fallbackError: 'Não foi possível carregar o mapa de aplicações.' }), refetchOnWindowFocus: 'always' });
export const previousApplicationMapQuery = (attendanceId: string) =>
  queryOptions({ queryKey: [...keys.applicationMap(attendanceId), 'previous'] as const, queryFn: () => api(`/api/attendances/${attendanceId}/applications/previous`, { schema: previousApplicationMapSchema, fallbackError: 'Não foi possível carregar a sessão anterior.' }) });
/** Todos, com os desativados: a sugestão usa só os ativos. */
export const applicationProductsQuery = list(keys.applicationProducts, '/api/application-products?includeInactive=true', applicationProductSchema);
export const relationshipQuery = (patientId: string) =>
  queryOptions({ queryKey: keys.relationship(patientId), queryFn: () => api(`/api/patients/${patientId}/relationship`, { schema: relationshipSchema, fallbackError: 'Não foi possível carregar o relacionamento.' }) });
export const patientHistoryQuery = (patientId: string) =>
  queryOptions({ queryKey: keys.history(patientId), queryFn: () => api(`/api/patients/${patientId}/history`, { schema: patientHistorySchema, fallbackError: 'Não foi possível carregar o paciente.' }) });
export const publicFormQuery = (token: string) =>
  queryOptions({ queryKey: keys.publicForm(token), retry: false, queryFn: () => api(`/public/anamnesis/${token}`, { schema: publicAnamnesisSchema, fallbackError: 'Link inválido, expirado ou já enviado.' }) });

type MutationConfig<V, R> = {
  mutationFn: (variables: V) => Promise<R>;
  invalidate: QueryKey[];
  success?: string | ((result: R, variables: V) => string);
  /** Códigos de erro que a própria tela explica (ex.: com um link), sem o toast. */
  handledErrors?: readonly string[];
  /** O que reler também na falha: a recusa pode vir de algo que mudou em outro lugar. */
  invalidateOnError?: QueryKey[];
  /** `always` falha na hora sem rede, em vez de esperar calada e enviar depois o que já mudou. */
  networkMode?: 'always';
};

// Invalida as listas afetadas e mostra o resultado (ou o erro da API) como toast.
export function useApiMutation<V, R = unknown>({ mutationFn, invalidate, success, handledErrors = [], invalidateOnError = [], networkMode }: MutationConfig<V, R>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    networkMode,
    onSuccess: async (result, variables) => {
      await Promise.all(invalidate.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
      if (success) toast.success(typeof success === 'function' ? success(result, variables) : success);
    },
    onError: (error: Error) => {
      for (const queryKey of invalidateOnError) void queryClient.invalidateQueries({ queryKey });
      if (error instanceof ApiError && error.code && handledErrors.includes(error.code)) return;
      toast.error(error.message, { id: error.message });
    },
  });
}

/**
 * Chave de uma gravação que não pode entrar duas vezes. A mesma tentativa (mesmo conteúdo) repete a chave até dar certo,
 * mesmo fechando o diálogo ou trocando de tela; mudar um campo, ou gravar de novo depois do sucesso, gera outra.
 * Fica no cache do app: sair ou entrar numa conta (`queryClient.clear()`) apaga.
 */
async function withAttemptKey<R>(client: QueryClient, content: object, createKey: () => string, run: (key: string) => Promise<R>, discardOn?: string): Promise<R> {
  client.setQueryDefaults(['attempt'], { gcTime: Infinity });
  const account = client.getQueryData(accountQuery.queryKey);
  const queryKey = ['attempt', account?.tenant.id, account?.user.id, content] as const;
  const key = client.getQueryData<string>(queryKey) ?? createKey();
  client.setQueryData(queryKey, key);
  const forget = () => client.removeQueries({ queryKey, exact: true });
  try {
    const result = await run(key);
    forget();
    return result;
  } catch (error) {
    if (discardOn && error instanceof ApiError && error.code === discardOn) forget();
    throw error;
  }
}

export type PaymentInput = {
  followupId: string; amountCents: number; method: 'cash' | 'pix' | 'debit_card' | 'credit_card'; installments?: number;
  /** Agendamento a que o dinheiro se refere: precisa ter um item deste acompanhamento, ou a API recusa. */
  appointmentId?: string;
};
const paymentResultSchema = z.looseObject({ id: z.string(), receivedAt: z.string().nullish(), deletedAt: z.string().nullish() });
/** `repeated`: a API devolveu um pagamento que a tela já mostrava antes deste envio; nada novo entrou. */
export async function registerPayment(client: QueryClient, body: PaymentInput) {
  // Na lista inteira ou na do paciente (recepção): o que a pessoa está vendo.
  const shown = client.getQueriesData<z.output<typeof followupSchema>[]>({ queryKey: keys.followups }).flatMap(([, list]) => list?.find(({ id }) => id === body.followupId)?.payments ?? []);
  const { followupId, amountCents, method, installments = 1, appointmentId } = body;
  const payment = await withAttemptKey(client, { followupId, amountCents, method, installments, appointmentId }, createIdempotencyKey, (idempotencyKey) =>
    api('/api/payments', { method: 'POST', body: { ...body, idempotencyKey }, schema: paymentResultSchema, fallbackError: 'Não foi possível registrar o pagamento.' }));
  // A chave já foi descartada: o próximo envio lança um pagamento novo.
  if (payment.deletedAt) throw new ApiError('Este pagamento foi registrado antes e depois excluído, então nada entrou agora. Se ele deve entrar, registre de novo.', 409);
  // Na agenda em cache já, sem esperar a releitura: se ela falhar, a tela não oferece cobrar de novo. A releitura substitui.
  if (appointmentId) {
    const entry = { id: payment.id, followupId, amountCents, method, receivedAt: payment.receivedAt ?? new Date().toISOString() };
    client.setQueriesData<Appointment[]>({ queryKey: keys.appointments }, (list) => list?.map((appointment) =>
      appointment.id === appointmentId && appointment.payments ? { ...appointment, payments: [...appointment.payments.filter(({ id }) => id !== entry.id), entry] } : appointment));
  }
  return { repeated: shown.some(({ id }) => id === payment.id) };
}
export const PAYMENT_REPEATED = 'Esse pagamento já estava registrado e não entrou de novo. Se for outro pagamento, registre mais uma vez.';

const post = <S extends z.ZodType>(path: string, body: unknown, schema: S = anySchema as unknown as S) => api(path, { method: 'POST', body, schema });
const patientRefresh = [keys.patients];
// Atendimento e pagamento mudam o repasse, o que há a receber, o painel do dia, o radar, a fila e o caixa da recepção.
const money = [keys.finance, keys.dashboard, keys.recovery, keys.reception];
const everything = [keys.patients, keys.procedures, keys.anamneses, keys.contracts, keys.combos, keys.plans, keys.events, keys.followups, keys.appointments, keys.attendances, ...money];
/** O que um pagamento registrado muda. */
export const paymentRefresh = [keys.followups, keys.patients, keys.appointments, ...money];

export const useCreatePatient = () => useApiMutation({ mutationFn: (body: unknown) => post('/api/patients', body), invalidate: patientRefresh, success: 'Paciente cadastrado.' });
/** Um telefone novo cancela os links de assinatura do antigo: os contratos são relidos, e quem chama avisa o resultado. */
export const useUpdatePatient = (id: string) =>
  useApiMutation({
    mutationFn: (body: unknown) => api(`/api/patients/${id}`, { method: 'PUT', body, schema: z.looseObject({ revokedContractLinks: z.number().default(0) }) }),
    invalidate: [keys.patients, keys.history(id), keys.relationship(id), keys.followups, ['signature-history']],
  });
export const useCreateProcedure = () => useApiMutation({ mutationFn: (body: unknown) => post('/api/procedures', body), invalidate: [keys.procedures], success: 'Procedimento cadastrado.' });
export const useCreateAnamnesis = () => useApiMutation({ mutationFn: (body: unknown) => post('/api/anamneses', body), invalidate: [keys.anamneses], success: 'Formulário de anamnese criado.' });
/** Respostas que a clínica marcou para avisar a equipe. Dado clínico: só consulte com a permissão `clinical`. */
export const anamnesisAlertsQuery = (patientId: string) => queryOptions({
  queryKey: [...keys.patients, patientId, 'anamnesis-alerts'] as const,
  queryFn: () => api(`/api/patients/${patientId}/anamnesis-alerts`, { schema: anamnesisAlertsSchema, fallbackError: 'Não foi possível carregar os alertas da anamnese.' }),
});
export const useCreateAppliedAnamnesis = (patientId: string) =>
  useApiMutation({ mutationFn: (body: unknown) => post('/api/patient-anamneses', body, appliedAnamnesisSchema), invalidate: [keys.history(patientId)], success: 'Anamnese aplicada ao atendimento avulso.' });
/** Sob os formulários: toda mudança num deles relê o histórico. Sempre relido ao abrir, porque outra pessoa pode ter mudado. */
export const anamnesisHistoryQuery = (id: string) => queryOptions({
  queryKey: [...keys.anamneses, id, 'history'] as const,
  queryFn: () => api(`/api/anamneses/${id}/history`, { schema: anamnesisHistorySchema, fallbackError: 'Não foi possível carregar o histórico de alterações.' }),
  staleTime: 0,
});
export const useRestoreAnamnesis = () =>
  useApiMutation({ mutationFn: ({ id, version }: { id: string; version: number }) => post(`/api/anamneses/${id}/versions`, { restoreVersion: version }), invalidate: [keys.anamneses], success: (_, { version }) => `Rollback feito: nova versão criada a partir da v${version}.` });
export const useSaveProcedureAnamneses = () =>
  useApiMutation({
    mutationFn: ({ id, anamnesisIds }: { id: string; anamnesisIds: string[] }) => api(`/api/procedures/${id}/anamneses`, { method: 'PUT', body: { anamnesisIds }, schema: anySchema }),
    invalidate: [keys.procedures],
    success: 'Anamneses vinculadas ao procedimento.',
  });
export const useUpdateAnamnesis = () =>
  useApiMutation({
    mutationFn: async ({ id, title, description, schema, validityMonths }: { id: string; title?: string; description?: string | null; schema?: Record<string, unknown>; validityMonths?: number }) => {
      if (title !== undefined) await api(`/api/anamneses/${id}`, { method: 'PATCH', body: { title, description, validityMonths }, schema: anySchema });
      if (schema) await post(`/api/anamneses/${id}/versions`, { schema });
    },
    invalidate: [keys.anamneses],
    success: 'Formulário de anamnese atualizado.',
  });
export const useDeleteAnamnesis = () =>
  useApiMutation({ mutationFn: (id: string) => api(`/api/anamneses/${id}`, { method: 'PATCH', body: { active: false }, schema: anySchema }), invalidate: [keys.anamneses], success: 'Formulário excluído.' });
export const useCreateContract = () => useApiMutation({ mutationFn: (body: { title: string; kind: string; procedureId?: string | null; comboId?: string | null }) => post('/api/contracts', body, createdSchema), invalidate: [keys.contracts] });
export const useUpdateContract = () =>
  useApiMutation({
    mutationFn: ({ id, settings }: { id: string; settings: { title?: string; kind?: string; procedureId?: string | null; comboId?: string | null; active?: boolean } }) =>
      api(`/api/contracts/${id}`, { method: 'PATCH', body: settings, schema: anySchema }),
    invalidate: [keys.contracts, keys.followups],
    success: 'Contrato atualizado.',
  });
export const useDeleteContract = () =>
  useApiMutation({ mutationFn: (id: string) => api(`/api/contracts/${id}`, { method: 'PATCH', body: { active: false }, schema: anySchema }), invalidate: [keys.contracts, keys.followups], success: 'Contrato excluído.' });
export const DOCX_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
/** Envia e guarda o documento do contrato: o .docx importado ou o que o editor gerou. Quem chama explica a falha e avisa do sucesso. */
export async function saveContractDraft(client: QueryClient, { id, file }: { id: string; file: Blob }) {
  const contentHash = await sha256Hex(file);
  const presign = await post(`/api/contracts/${id}/draft/presign`, {}, z.looseObject({ objectKey: z.string(), uploadUrl: z.string() }));
  const upload = await fetchOrExplain(presign.uploadUrl, { method: 'PUT', headers: { 'content-type': DOCX_TYPE }, body: file });
  if (!upload.ok) throw new Error('O arquivo não foi recebido. Tente de novo.');
  await api(`/api/contracts/${id}/draft`, { method: 'PUT', body: { objectKey: presign.objectKey, contentType: DOCX_TYPE, contentHash, size: file.size }, schema: anySchema });
  await client.invalidateQueries({ queryKey: keys.contracts });
}
export const fetchContractDraftUrl = async (id: string) =>
  (await api(`/api/contracts/${id}/draft/editor`, { schema: z.looseObject({ documentUrl: z.string().url() }), fallbackError: 'Não foi possível buscar o contrato salvo.' })).documentUrl;
// Bytes do contrato salvo para o editor visual, pela mesma URL assinada do download; sem nada salvo, documento em branco.
export const contractDraftDocxQuery = (id: string, draftHash: string | null | undefined) =>
  queryOptions({
    queryKey: ['contract-draft-docx', id, draftHash ?? 'blank'] as const,
    queryFn: async (): Promise<ArrayBuffer | 'blank'> => {
      if (!draftHash) return 'blank';
      const url = await fetchContractDraftUrl(id);
      let response: Response;
      try {
        response = await fetch(url);
      } catch {
        // Falha de rede ou CORS do armazenamento: o navegador não dá detalhes.
        throw new Error('Não foi possível abrir o contrato salvo. Confira a internet e tente de novo.');
      }
      if (!response.ok) throw new Error('Não foi possível abrir o contrato salvo agora. Tente de novo em instantes.');
      return response.arrayBuffer();
    },
    retry: false,
    staleTime: Infinity,
    gcTime: 0,
    refetchOnWindowFocus: false,
    structuralSharing: false,
  });
/** `version`: a versão que ficou valendo; a mesma de antes quando o documento não mudou desde a última publicação. */
export const usePublishContractDraft = () =>
  useApiMutation({ mutationFn: (id: string) => post(`/api/contracts/${id}/publish`, {}, z.looseObject({ version: z.number() })), invalidate: [keys.contracts, keys.followups] });
export const usePresignContractVersionPdf = () =>
  useApiMutation({
    mutationFn: async ({ id, file }: { id: string; file: File }) => {
      const contentHash = await sha256Hex(file);
      const presign = await post(`/api/contracts/${id}/versions/rendered-pdf/presign`, { contentType: 'application/pdf', contentHash, size: file.size }, z.looseObject({ uploadIntentId: z.string(), uploadUrl: z.string() }));
      const upload = await fetchOrExplain(presign.uploadUrl, { method: 'PUT', headers: { 'content-type': 'application/pdf' }, body: file });
      if (!upload.ok) throw new Error('Não foi possível enviar o PDF.');
      return api(`/api/contracts/${id}/versions/rendered-pdf`, { method: 'POST', body: { uploadIntentId: presign.uploadIntentId }, schema: anySchema });
    },
    invalidate: [keys.contracts],
    success: 'PDF anexado à versão atual.',
  });
export const useUpdateProcedure = () =>
  useApiMutation({ mutationFn: ({ id, ...body }: { id: string } & Record<string, unknown>) => api(`/api/procedures/${id}`, { method: 'PUT', body, schema: anySchema }), invalidate: [keys.procedures], success: 'Procedimento atualizado.' });
export const useUpdateCombo = () =>
  useApiMutation({ mutationFn: ({ id, ...body }: { id: string } & Record<string, unknown>) => api(`/api/combos/${id}`, { method: 'PUT', body, schema: anySchema }), invalidate: [keys.combos], success: 'Combo atualizado.' });
export const useCreateCombo = () => useApiMutation({ mutationFn: (body: unknown) => post('/api/combos', body), invalidate: [keys.combos], success: 'Combo cadastrado.' });
/** 409 ao iniciar acompanhamento com contrato: quem gera o documento ainda não tem perfil profissional. */
export const PROFESSIONAL_PROFILE_REQUIRED = 'PROFESSIONAL_PROFILE_REQUIRED';
/** 409: o combo ainda não vale ou já venceu, talvez desde que a lista foi aberta. */
export const COMBO_OUT_OF_VALIDITY = 'COMBO_OUT_OF_VALIDITY';
export const useCreateFollowup = () =>
  useApiMutation({
    mutationFn: (body: unknown) => post('/api/followups', body),
    invalidate: [...everything, keys.signaturePending],
    invalidateOnError: [keys.combos],
    handledErrors: [PROFESSIONAL_PROFILE_REQUIRED, COMBO_OUT_OF_VALIDITY],
    success: (result) => {
      const contracts = (result as { contracts?: Array<{ status?: string }> } | null)?.contracts ?? [];
      return contracts.some((contract) => contract.status === 'generating')
        ? 'Acompanhamento iniciado. Gerando documento em segundo plano.'
        : 'Acompanhamento iniciado.';
    },
  });
export const useCancelFollowupItem = () =>
  useApiMutation({
    mutationFn: ({ followupId, itemId }: { followupId: string; itemId: string }) => post(`/api/followups/${followupId}/items/${itemId}/cancel`, {}),
    invalidate: [keys.followups, keys.appointments, keys.patients, keys.finance],
    success: 'Item fora do que será realizado.',
  });
// Cancelamento do acompanhamento inteiro (motivo obrigatório no backend).
// Libera nova contratação da mesma oferta e cancela processos de assinatura
// pendentes, preservando o histórico.
export const useCancelFollowup = () =>
  useApiMutation({
    mutationFn: ({ followupId, reason }: { followupId: string; reason: string }) => post(`/api/followups/${followupId}/cancel`, { reason }),
    invalidate: [keys.followups, keys.signaturePending, keys.appointments, keys.patients, ...money],
    success: 'Acompanhamento cancelado.',
  });
export const useCreatePlan = () => useApiMutation({ mutationFn: (body: unknown) => post('/api/plans', body), invalidate: [keys.plans], success: 'Plano cadastrado.' });
export const useUpdatePlan = () => useApiMutation({ mutationFn: ({ id, ...body }: { id: string; active?: boolean; expectedVersion?: number } & Record<string, unknown>) => api(`/api/plans/${id}`, { method: 'PUT', body, schema: anySchema }), invalidate: [keys.plans], success: 'Plano atualizado.' });
export const useSaveEvent = () =>
  useApiMutation({
    mutationFn: ({ id, ...body }: { id?: string } & Record<string, unknown>) => id ? api(`/api/events/${id}`, { method: 'PUT', body, schema: anySchema }) : post('/api/events', body),
    invalidate: [keys.events],
    success: (_, { id }) => (id ? 'Evento atualizado.' : 'Evento cadastrado.'),
  });
export const useDeletePlan = () =>
  useApiMutation({ mutationFn: (id: string) => api(`/api/plans/${id}`, { method: 'PUT', body: { active: false }, schema: anySchema }), invalidate: [keys.plans], success: 'Plano excluído.' });
export const useAnswerAnamnesis = () =>
  useApiMutation({ mutationFn: ({ id, answers }: { id: string; answers: Record<string, unknown> }) => post(`/api/patient-anamneses/${id}/answers`, { answers }), invalidate: [keys.followups, keys.patients], success: 'Anamnese registrada.' });
/** 409: o horário está bloqueado ou já tem outro agendamento. A tela diz o motivo e oferece marcar como encaixe (`fitIn`). */
const SCHEDULE_CONFLICTS = ['SCHEDULE_BLOCKED', 'SCHEDULE_OVERLAP'];
export const isScheduleConflict = (error: unknown): error is ApiError => error instanceof ApiError && SCHEDULE_CONFLICTS.includes(error.code ?? '');
export const useCreateAppointment = () => useApiMutation({ mutationFn: (body: unknown) => post('/api/appointments', body), invalidate: [keys.appointments, keys.patients], handledErrors: SCHEDULE_CONFLICTS, success: 'Agendamento criado.' });
export const useUpdateAppointment = () => useApiMutation({ mutationFn: ({ id, ...body }: { id: string; startsAt?: string; endsAt?: string; professionalUserId?: string | null; fitIn?: boolean }) => api(`/api/appointments/${id}`, { method: 'PATCH', body, schema: anySchema }), invalidate: [keys.appointments, keys.patients], handledErrors: SCHEDULE_CONFLICTS, success: 'Agendamento atualizado.' });
export function useCreatePayment() {
  const client = useQueryClient(), invalidate = paymentRefresh;
  return useApiMutation({
    // Também na falha a lista é relida: a resposta pode ter se perdido depois de o pagamento ser gravado.
    mutationFn: (body: PaymentInput) => registerPayment(client, body).catch((error: unknown) => {
      for (const queryKey of invalidate) void client.invalidateQueries({ queryKey });
      throw error;
    }),
    invalidate,
    success: ({ repeated }) => repeated ? PAYMENT_REPEATED : 'Pagamento registrado.',
  });
}
export const useDeleteAppointment = () =>
  useApiMutation({ mutationFn: (id: string) => api(`/api/appointments/${id}`, { method: 'DELETE', schema: anySchema }), invalidate: [keys.appointments, keys.patients], success: 'Agendamento cancelado.' });
export const useConfirmAppointment = () => useApiMutation({ mutationFn: ({ id, selectedItemIds }: { id: string; selectedItemIds?: string[] }) => post(`/api/appointments/${id}/confirm`, { selectedItemIds }), invalidate: everything, success: 'Atendimento confirmado.' });
/** 409: quem teve a chegada registrada não faltou. A tela oferece desfazer a chegada. */
export const ARRIVAL_REGISTERED = 'ARRIVAL_REGISTERED';
export const useNoShowAppointment = () => useApiMutation({ mutationFn: ({ id, reason }: { id: string; reason: string }) => post(`/api/appointments/${id}/no-show`, { reason }), invalidate: [keys.appointments, keys.followups, keys.patients], handledErrors: [ARRIVAL_REGISTERED], success: 'Não comparecimento registrado.' });
export const useCancelAttendance = () => useApiMutation({ mutationFn: ({ id, reason }: { id: string; reason: string }) => api(`/api/attendances/${id}/cancel`, { method: 'PATCH', body: { reason }, schema: anySchema }), invalidate: everything, success: 'Atendimento cancelado.' });
export const useUpdateAttendance = (id: string) =>
  useApiMutation({ mutationFn: (body: { notes?: string | null; data?: Record<string, unknown>; durationMinutes?: number | null }) => api(`/api/attendances/${id}`, { method: 'PATCH', body, schema: anySchema }), invalidate: [keys.attendance(id), keys.patients], success: 'Atendimento salvo.' });
/** Sem toast: a tela do mapa mostra o resultado junto das marcações, que continuam lá em caso de falha. */
export function useSaveApplicationMap(attendanceId: string, patientId: string) {
  const queryClient = useQueryClient(), { queryKey } = applicationMapQuery(attendanceId);
  return useMutation({
    networkMode: 'always',
    mutationFn: (body: Pick<ApplicationMap, 'version' | 'points'>) => api(`/api/attendances/${attendanceId}/applications`, { method: 'PUT', body, schema: applicationMapSchema, fallbackError: 'Não foi possível salvar o mapa.' }),
    onSuccess: async (saved) => {
      // Uma releitura que saiu antes da gravação não pode chegar depois e trazer de volta o mapa antigo.
      await queryClient.cancelQueries({ queryKey, exact: true });
      queryClient.setQueryData(queryKey, saved);
      void queryClient.invalidateQueries({ queryKey: keys.history(patientId) });
    },
  });
}
export const useSaveApplicationProduct = () =>
  useApiMutation({
    mutationFn: ({ id, ...body }: { id?: string; name?: string; unit?: ApplicationUnit; active?: boolean }) =>
      api(`/api/application-products${id ? `/${id}` : ''}`, { method: id ? 'PATCH' : 'POST', body, schema: applicationProductSchema, fallbackError: 'Não foi possível salvar o produto.' }),
    invalidate: [keys.applicationProducts],
    success: ({ name }, { id, active }) => active === undefined ? `${name}: ${id ? 'produto atualizado' : 'salvo na lista de produtos'}.` : `${name}: ${active ? 'reativado' : 'desativado'}.`,
  });
export const useAddAttendancePhoto = (id: string) =>
  useApiMutation({
    mutationFn: async ({ file, phase, notes }: { file: File; phase: 'before' | 'during' | 'after'; notes: string }) => {
      const contentHash = `sha256:${await sha256Hex(file)}`;
      const presign = await post('/api/uploads/presign', { attendanceId: id, contentType: file.type, size: file.size, contentHash }, z.looseObject({ uploadUrl: z.string(), objectKey: z.string(), uploadToken: z.string() }));
      const upload = await fetchOrExplain(presign.uploadUrl, { method: 'PUT', headers: { 'content-type': file.type }, body: file });
      if (!upload.ok) throw new Error('Não foi possível enviar a imagem.');
      return post(`/api/attendances/${id}/photos`, { objectKey: presign.objectKey, uploadToken: presign.uploadToken, contentHash, phase, notes: notes.trim() || null });
    },
    invalidate: [keys.attendance(id), keys.patients],
    success: 'Foto anexada à sessão.',
  });
export const useDeleteAttendancePhoto = (id: string) =>
  useApiMutation({ mutationFn: (photoId: string) => api(`/api/attendances/${id}/photos/${photoId}`, { method: 'DELETE', schema: anySchema }), invalidate: [keys.attendance(id), keys.patients], success: 'Foto removida.' });
export const useCreateAttendance = () => useApiMutation({ mutationFn: (body: unknown) => post('/api/attendances', body, createdSchema), invalidate: everything, success: 'Atendimento registrado como realizado.' });
/** 409: uma tentativa anterior deste avulso já foi gravada, com outro conteúdo (ou o atendimento dela foi cancelado). */
export const ATTENDANCE_ID_CONFLICT = 'ATTENDANCE_ID_CONFLICT';
export type StandaloneAttendanceInput = { patientId: string; procedureId: string; data: Record<string, unknown>; notes: string | null };
/**
 * Avulso registrado direto pela ficha, que também gera a cobrança. A tentativa é do paciente e do procedimento, e não
 * do que foi digitado: reescrever a observação depois de uma resposta perdida não pode cobrar de novo.
 */
export function useCreateStandaloneAttendance() {
  const client = useQueryClient();
  return useApiMutation({
    mutationFn: async (body: StandaloneAttendanceInput) => {
      const { patientId, procedureId } = body;
      const listed = client.getQueryData(patientHistoryQuery(patientId).queryKey)?.events ?? [];
      try {
        const { id } = await withAttemptKey(client, { standaloneAttendance: { patientId, procedureId } }, randomUuid, (attemptId) => post('/api/attendances', { ...body, id: attemptId }, createdSchema), ATTENDANCE_ID_CONFLICT);
        return { id, repeated: listed.some((entry) => entry.type === 'attendance' && entry.details?.id === id) };
      } catch (error) {
        // A resposta pode ter se perdido depois de gravar: a ficha precisa mostrar o que entrou.
        for (const queryKey of everything) void client.invalidateQueries({ queryKey });
        throw error;
      }
    },
    invalidate: everything,
    handledErrors: [ATTENDANCE_ID_CONFLICT],
    success: ({ repeated }) => repeated ? 'Esse atendimento já estava registrado e não entrou de novo. Se for outra sessão, registre mais uma vez.' : 'Atendimento registrado como realizado.',
  });
}

export const useRequestAnamnesis = () =>
  useApiMutation({
    mutationFn: async (patientAnamnesisId: string) => {
      const request = await post('/api/anamnesis-requests', { patientAnamnesisId }, requestSchema);
      return `${location.origin}/formulario/${request.url.split('/').at(-1)}`;
    },
    invalidate: [],
  });

// Geração sob demanda do contrato aplicado (DOCX->PDF): sem cron/worker,
// o POST /api/followups já tenta gerar inline, e o card permite retry manual
// quando fica em generating/failed.
export const useGenerateFollowupContract = () =>
  useApiMutation({
    mutationFn: (followupContractId: string) => post(`/api/followup-contracts/${followupContractId}/generate`, {}, anySchema),
    invalidate: [keys.followups, ['signature-history']],
    success: 'Documento do contrato gerado.',
  });
// Reprocessamento manual do R0 com os dados atuais (paciente, profissional,
// clínica): vale para contratos ainda sem nenhuma assinatura, com ou sem R0.
// Com R0, a linha antiga é cancelada (histórico preservado) e a substituta é
// gerada; sem R0, o snapshot é descartado e a geração reconstrói do zero.
export const useReprocessFollowupContract = () =>
  useApiMutation({
    mutationFn: (followupContractId: string) => post(`/api/followup-contracts/${followupContractId}/reprocess`, {}, anySchema),
    invalidate: [keys.followups, keys.signaturePending, ['signature-history']],
    success: 'PDF do contrato reprocessado com os dados atuais.',
  });
// Cerimônia do representante da clínica (lado profissional): prévia e
// confirmação usam os endpoints autenticados do painel, com o mesmo corpo de
// evidência do fluxo do paciente (documentId, baseRevisionId, PNG, posição,
// idempotência, fingerprint, aceite). A prévia devolve bytes, não JSON.
async function postParticipantPdf(participantId: string, action: 'preview' | 'confirm', body: Record<string, unknown>) {
  const response = await fetchOrExplain(`/api/signature-participants/${participantId}/${action}`, {
    method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error((await response.json().catch(() => null) as { error?: string } | null)?.error ?? 'Não foi possível concluir.');
  return response;
}

export async function previewProfessionalSignature(participantId: string, body: Record<string, unknown>): Promise<{ url: string; hash: string | null }> {
  const response = await postParticipantPdf(participantId, 'preview', body);
  const url = URL.createObjectURL(await response.blob());
  return { url, hash: response.headers.get('etag')?.replaceAll('"', '') ?? null };
}

export async function confirmProfessionalSignature(participantId: string, body: Record<string, unknown>): Promise<unknown> {
  return postParticipantPdf(participantId, 'confirm', { evidence: body }).then((response) => response.json());
}

export const usePreviewProfessionalSignature = () =>
  useMutation({
    mutationFn: ({ participantId, body }: { participantId: string; body: Record<string, unknown> }) => previewProfessionalSignature(participantId, body),
  });

export const useConfirmProfessionalSignature = () =>
  useApiMutation({
    mutationFn: ({ participantId, body }: { participantId: string; body: Record<string, unknown> }) =>
      postParticipantPdf(participantId, 'confirm', body).then((response) => response.json()),
    invalidate: [keys.signaturePending, keys.followups, ['signature-history']],
    success: 'Assinatura do representante registrada.',
  });

export async function fetchProfessionalPdf(participantId: string): Promise<string> {
  const response = await fetchOrExplain(`/api/signature-participants/${participantId}/pdf`, { credentials: 'include' });
  if (!response.ok) throw new Error('Não foi possível carregar o PDF do contrato.');
  return URL.createObjectURL(await response.blob());
}
// Gera um link novo de assinatura para o paciente (revoga o anterior) e devolve
// a URL pública pronta para copiar e enviar. Sem token (já assinado) vira erro amigável.
export async function createSignatureLink(participantId: string) {
  const result = await api(`/api/signature-participants/${participantId}/refresh`, { method: 'POST', body: {}, schema: z.looseObject({ participantId: z.string(), token: z.string().optional(), alreadySigned: z.boolean().optional() }) });
  if (result.alreadySigned || !result.token) throw new Error('Este contrato já foi assinado pelo paciente.');
  return `${location.origin}/assinatura/${result.token}`;
}
/** O telefone mudou depois que o paciente começou a assinar: nenhum link sai antes de reprocessar o PDF. */
export const CONTRACT_PHONE_CHANGED = 'CONTRACT_PHONE_CHANGED';
export const useRefreshSignatureLink = () => useApiMutation({ mutationFn: createSignatureLink, invalidate: [], handledErrors: [CONTRACT_PHONE_CHANGED] });
/** Envia agora o link de assinatura pelo número conectado da clínica. */
export const sendContractByWhatsapp = (followupContractId: string) =>
  api(`/api/followup-contracts/${followupContractId}/whatsapp`, { method: 'POST', schema: z.looseObject({ status: z.literal('sent'), sentAt: z.string() }), fallbackError: 'Não foi possível enviar pelo WhatsApp.' });

/** O aceite que vai junto do que a página do paciente grava. As telas só chamam depois da caixa marcada (ADR 0023). */
const consented = { consent: true, consentVersion: LEGAL_VERSION } as const;
// A própria página explica estes, ao lado da caixa ou dos botões.
const publicFormErrors = [CONSENT_REQUIRED, CONSENT_VERSION_UNKNOWN, RATE_LIMITED];
/** Só `saved: true` conta: uma resposta qualquer no caminho (o login de um Wi-Fi, por exemplo) não é rascunho salvo. */
export const putAnamnesisDraft = (token: string, draft: unknown, options: { keepalive: boolean; signal: AbortSignal }) => api(`/public/anamnesis/${token}/draft`, { method: 'PUT', body: { draft, ...consented }, schema: z.looseObject({ saved: z.literal(true) }), ...options });
export const useSaveDraft = (save: () => Promise<void>) => useApiMutation({ mutationFn: save, invalidate: [], handledErrors: publicFormErrors, success: 'Rascunho salvo.', networkMode: 'always' });
export const useSubmitAnamnesis = (token: string) => useApiMutation({ mutationFn: (answers: unknown) => post(`/public/anamnesis/${token}/submit`, { answers, ...consented }), invalidate: [], handledErrors: publicFormErrors, networkMode: 'always' });

export const useRequestSaasPlan = () => useApiMutation({
  mutationFn: (planId: 'free' | 'standard' | 'pro') => api('/api/saas/plan-requests', { method: 'POST', body: { planId }, schema: anySchema, fallbackError: 'Não foi possível enviar a solicitação.' }),
  invalidate: [keys.saasSubscription],
  success: 'Solicitação enviada. A equipe Clínicare vai analisar.',
});

export const useWithdrawSaasPlanRequest = () => useApiMutation({
  mutationFn: () => api('/api/saas/plan-requests/current', { method: 'DELETE', schema: anySchema, fallbackError: 'Não foi possível retirar a solicitação.' }),
  invalidate: [keys.saasSubscription],
  success: 'Solicitação retirada.',
});

// Equipe. Mudar alguém da equipe muda também quem pode ser escolhido para atender.
const teamRefresh = [keys.team, keys.professionals];
export const useInviteMember = () => useApiMutation({
  mutationFn: (body: { email: string; role: string }) => post('/api/team/invitations', body, invitationDeliverySchema),
  invalidate: teamRefresh,
});
export const useResendInvitation = () => useApiMutation({
  mutationFn: (id: string) => post(`/api/team/invitations/${id}/resend`, {}, invitationDeliverySchema),
  invalidate: teamRefresh,
});
export const useRevokeInvitation = () => useApiMutation({
  mutationFn: (id: string) => api(`/api/team/invitations/${id}`, { method: 'DELETE', schema: anySchema }),
  invalidate: teamRefresh,
  success: 'Convite cancelado. O link deixou de valer.',
});
export const useUpdateMember = () => useApiMutation({
  mutationFn: ({ userId, ...body }: { userId: string; role?: string; active?: boolean }) => api(`/api/team/members/${userId}`, { method: 'PATCH', body, schema: teamMemberSchema }),
  invalidate: teamRefresh,
  success: (member, { active }) => active === undefined ? `Perfil de ${member.name} atualizado.` : active ? `${member.name} pode entrar de novo.` : `Acesso de ${member.name} desativado.`,
});

/** Recusas da remoção que o próprio diálogo mostra: a lista na tela podia estar velha. */
export const MEMBER_REMOVAL_REFUSALS = ['TEAM_MEMBER_EMAIL_CONFIRMED', 'TEAM_MEMBER_HAS_HISTORY', 'TEAM_SELF_REMOVAL'] as const;
export const useRemoveMember = () => useApiMutation({
  mutationFn: (member: { userId: string; name: string }) => api(`/api/team/members/${member.userId}`, { method: 'DELETE', schema: anySchema }),
  invalidate: teamRefresh,
  success: (_, { name }) => `${name} saiu da equipe.`,
  handledErrors: MEMBER_REMOVAL_REFUSALS,
});

// Convite público. O token só vai no caminho da chamada à API; não entra em título, storage nem mensagens.
export const publicInvitationQuery = (token: string) => queryOptions({
  queryKey: ['public-invitation', token] as const,
  queryFn: () => api(`/public/invitations/${token}`, { schema: publicInvitationSchema, fallbackError: 'Convite inválido ou expirado.' }),
  retry: (count, error) => count < 1 && !(error instanceof ApiError && error.status < 500),
  gcTime: 0,
});
/** Quem está logado neste navegador, ou `null`: a página do convite também abre sem sessão. */
export const invitationSessionQuery = queryOptions({
  queryKey: ['invitation-session'] as const,
  queryFn: () => api('/api/auth/get-session', { schema: sessionSchema.nullable(), fallbackError: 'Não foi possível verificar a sessão.' }),
  staleTime: 0,
  gcTime: 0,
});
export const acceptInvitation = (token: string, account?: { name: string; password: string }) =>
  api(`/public/invitations/${token}/accept`, { method: 'POST', body: account ?? {}, schema: acceptedInvitationSchema, fallbackError: 'Não foi possível aceitar o convite.' });

// Pix da clínica. A cobrança não grava nada: o recebimento é o registro de pagamento de sempre.
export const pixSettingsQuery = queryOptions({ queryKey: keys.pixSettings, queryFn: () => api('/api/clinic/pix-settings', { schema: pixSettingsSchema, fallbackError: 'Não foi possível carregar a chave Pix.' }) });
/** Recusas que o formulário da chave mostra no próprio campo. */
export const PIX_FIELD_ERRORS = { PIX_KEY_TYPE_INVALID: 'keyType', PIX_KEY_INVALID: 'key', PIX_MERCHANT_NAME_INVALID: 'merchantName', PIX_MERCHANT_CITY_INVALID: 'merchantCity' } as const;
export type PixSettingsInput = { keyType: string; key: string; merchantName: string; merchantCity: string };
export const useSavePixSettings = () => useApiMutation({
  mutationFn: (body: PixSettingsInput) => api('/api/clinic/pix-settings', { method: 'PUT', body, schema: pixSettingsSchema }),
  invalidate: [keys.pixSettings],
  success: 'Chave Pix salva. Confira o nome no QR de teste.',
  handledErrors: Object.keys(PIX_FIELD_ERRORS),
});
export const useRemovePixSettings = () => useApiMutation({
  mutationFn: () => api('/api/clinic/pix-settings', { method: 'DELETE', schema: pixSettingsSchema }),
  invalidate: [keys.pixSettings],
  success: 'Chave Pix removida.',
});
export const createPixCharge = (body: { followupId: string; amountCents: number }) =>
  api('/api/payments/pix-charge', { method: 'POST', body, schema: pixChargeSchema, fallbackError: 'Não foi possível gerar o QR.' });

// Financeiro da clínica. Pagamentos e atendimentos registrados em outras telas mudam estes números, então cada tela os relê ao abrir.
const finance = <S extends z.ZodType>(key: string[], path: string, schema: S, fallbackError: string) =>
  queryOptions({ queryKey: [...keys.finance, ...key], queryFn: () => api(`/api/finance/${path}`, { schema, fallbackError }), staleTime: 0 });
export const financeReportQuery = (month: string) => finance(['report', month], `report?month=${month}`, financeReportSchema, 'Não foi possível carregar o mês.');
/** Despesas que vencem no mês; `open`, tudo o que está em aberto, de qualquer mês. */
export const expensesQuery = (scope: string | 'open') => finance(['expenses', scope], `expenses?${scope === 'open' ? 'status=open' : `month=${scope}`}`, z.array(expenseSchema), 'Não foi possível carregar as despesas.');
export const commissionSummaryQuery = (month: string) => finance(['commissions', month], `commissions?month=${month}`, commissionSummarySchema, 'Não foi possível calcular o repasse.');
export const commissionDetailQuery = (userId: string, month: string) => finance(['commissions', month, userId], `commissions/${userId}?month=${month}`, commissionDetailSchema, 'Não foi possível carregar as sessões.');
export const commissionRatesQuery = finance(['commission-rates'], 'commission-rates', z.array(commissionMemberSchema), 'Não foi possível carregar os percentuais.');
export type ExpenseInput = { description: string; category: string; amountCents: number; dueOn: string };
export function useSaveExpense() {
  const client = useQueryClient();
  const send = (path: string, method: 'POST' | 'PUT', body: unknown) => api(`/api/finance/expenses${path}`, { method, body, schema: expenseSchema, fallbackError: 'Não foi possível salvar a despesa.' });
  return useApiMutation({
    mutationFn: async ({ id, paidOn, ...body }: ExpenseInput & { id?: string; paidOn?: string | null }) => {
      if (id) { await send(`/${id}`, 'PUT', body); return { repeated: false }; }
      const content = { ...body, paidOn: paidOn ?? null };
      const shown = client.getQueriesData<Expense[]>({ queryKey: [...keys.finance, 'expenses'] }).flatMap(([, list]) => list ?? []);
      // O `id` da despesa vai daqui: repetir o envio depois de uma resposta perdida não cria outra.
      const saved = await withAttemptKey(client, content, randomUuid, (newId) => send('', 'POST', { ...content, id: newId }), 'EXPENSE_ID_CONFLICT')
        .catch((error: unknown) => { void client.invalidateQueries({ queryKey: keys.finance }); throw error; });
      return { repeated: shown.some((expense) => expense.id === saved.id) };
    },
    invalidate: [keys.finance],
    success: ({ repeated }, { id }) => id ? 'Despesa atualizada.' : repeated ? 'Essa despesa já estava registrada e não entrou de novo. Se for outra igual, registre mais uma vez.' : 'Despesa registrada.',
  });
}
/** `paidOn` nulo desfaz o pagamento. */
export const useSetExpensePayment = () => useApiMutation({
  mutationFn: ({ id, paidOn }: { id: string; paidOn: string | null }) =>
    api(`/api/finance/expenses/${id}/payment`, { method: 'PATCH', body: paidOn ? { paid: true, paidOn } : { paid: false }, schema: expenseSchema, fallbackError: 'Não foi possível alterar o pagamento da despesa.' }),
  invalidate: [keys.finance],
  success: (_, { paidOn }) => paidOn ? 'Despesa marcada como paga.' : 'Pagamento desfeito. A despesa voltou a ficar em aberto.',
});
export const useDeleteExpense = () => useApiMutation({
  mutationFn: ({ id, reason }: { id: string; reason: string }) => api(`/api/finance/expenses/${id}`, { method: 'DELETE', body: { reason }, schema: createdSchema, fallbackError: 'Não foi possível excluir a despesa.' }),
  invalidate: [keys.finance],
  success: 'Despesa excluída.',
});
export const useSaveCommissionRate = () => useApiMutation({
  mutationFn: ({ userId, startsOn, basisPoints }: { userId: string; startsOn: string; basisPoints: number }) =>
    api(`/api/finance/commission-rates/${userId}/${startsOn}`, { method: 'PUT', body: { basisPoints }, schema: anySchema, fallbackError: 'Não foi possível salvar o percentual.' }),
  invalidate: [keys.finance],
  success: 'Percentual salvo.',
});
export const useRemoveCommissionRate = () => useApiMutation({
  mutationFn: ({ userId, startsOn }: { userId: string; startsOn: string }) => api(`/api/finance/commission-rates/${userId}/${startsOn}`, { method: 'DELETE', schema: anySchema, fallbackError: 'Não foi possível remover o percentual.' }),
  invalidate: [keys.finance],
  success: 'Percentual removido.',
});
export const receiptQuery = (paymentId: string) => queryOptions({
  queryKey: ['receipt', paymentId] as const,
  queryFn: () => api(`/api/payments/${paymentId}/receipt`, { schema: receiptSchema, fallbackError: 'Não foi possível abrir o recibo.' }),
  staleTime: 0,
  // Pagamento inexistente ou excluído não muda ao repetir.
  retry: (failures, error) => failures < 1 && !(error instanceof ApiError && error.status < 500),
});

export const clinicProfileQuery = queryOptions({ queryKey: keys.clinicProfile, queryFn: () => api('/api/clinic/profile', { schema: clinicProfileSchema, fallbackError: 'Não foi possível carregar os dados da clínica.' }) });
export const useSaveClinicProfile = () => useApiMutation({
  mutationFn: (body: { name: string; cnpj: string; address: string; phone: string }) => api('/api/clinic/profile', { method: 'PUT', body, schema: clinicProfileSchema, fallbackError: 'Não foi possível salvar os dados da clínica.' }),
  invalidate: [keys.clinicProfile, ['account']],
  success: 'Dados da clínica salvos. Os próximos recibos já saem com eles.',
});

// Funil de oportunidades. Sem rede, até a leitura falha na hora (`networkMode: 'always'`), em vez de ficar esperando.
const opportunityApi = <S extends z.ZodType>(path: string, options: Parameters<typeof api<S>>[1]) => api(`/api/crm/opportunities${path}`, options);
const BOARD_REFETCH_MS = 30_000;
const opportunityBoardKey = (closedDays: number) => [...keys.opportunities, 'board', closedDays] as const;
const OPPORTUNITY_MOVE = ['opportunity-move'];
/** Relê a cada 30 s e ao voltar para a aba: outra pessoa pode estar no mesmo quadro, e o site cria cartões sozinho. */
export const opportunityBoardQuery = (closedDays: number, paused = false) => queryOptions({
  queryKey: opportunityBoardKey(closedDays),
  queryFn: () => opportunityApi(`?closedDays=${closedDays}`, { schema: opportunityBoardSchema, fallbackError: 'Não foi possível carregar as oportunidades.' }),
  networkMode: 'always',
  refetchInterval: paused ? false : BOARD_REFETCH_MS,
  refetchOnWindowFocus: 'always',
  refetchOnReconnect: true,
  placeholderData: keepPreviousData,
});
export const opportunityQuery = (id: string) => queryOptions({
  queryKey: [...keys.opportunities, 'detail', id] as const,
  queryFn: () => opportunityApi(`/${id}`, { schema: opportunitySchema, fallbackError: 'Não foi possível abrir a oportunidade.' }),
  networkMode: 'always',
  staleTime: 0,
  retry: (failures, error) => failures < 1 && !(error instanceof ApiError && error.status < 500),
});
/** O cartão muda de lugar na hora e volta se a API recusar. Os movimentos saem um de cada vez, na ordem em que foram feitos. */
export function useMoveOpportunity(closedDays: number) {
  const queryClient = useQueryClient();
  const queryKey = opportunityBoardQuery(closedDays).queryKey;
  return useMutation({
    mutationKey: OPPORTUNITY_MOVE,
    scope: { id: OPPORTUNITY_MOVE[0]! },
    networkMode: 'always',
    mutationFn: ({ id, ...body }: OpportunityMove) => opportunityApi(`/${id}/move`, { method: 'POST', body, schema: opportunityMoveSchema, fallbackError: 'Não foi possível mover.' }),
    onMutate: async (move) => {
      await queryClient.cancelQueries({ queryKey });
      const before = queryClient.getQueryData(queryKey);
      queryClient.setQueryData(queryKey, (board) => board && moveCard(board, move));
      return before;
    },
    // Só este cartão volta: outro movimento pode estar na fila.
    onError: (_error, { id }, before) => queryClient.setQueryData(queryKey, (board) => board && before && putBack(board, before, id)),
    // A releitura espera o último da fila, para não desfazer na tela o que ainda vai ser gravado.
    onSettled: () => { if (queryClient.isMutating({ mutationKey: OPPORTUNITY_MOVE }) === 1) void queryClient.invalidateQueries({ queryKey: keys.opportunities }); },
  });
}
/** Recusas que o formulário mostra no próprio campo. */
export const OPPORTUNITY_FIELD_ERRORS = { CRM_NAME_INVALID: 'name', CRM_PHONE_INVALID: 'phone', CRM_VALUE_INVALID: 'value', CRM_PROCEDURE_NOT_FOUND: 'procedureId' } as const;
export type OpportunityInput = { name: string; phone: string | null; interest: string | null; notes: string | null; procedureId: string | null; valueCents: number | null; origin: string };
export const useSaveOpportunity = () => useApiMutation({
  mutationFn: ({ id, ...body }: OpportunityInput & { id?: string; patientId?: string }) =>
    opportunityApi(id ? `/${id}` : '', { method: id ? 'PATCH' : 'POST', body, schema: opportunitySchema, fallbackError: 'Não foi possível salvar a oportunidade.' }),
  invalidate: [keys.opportunities],
  success: (_, { id }) => id ? 'Oportunidade atualizada.' : 'Oportunidade criada em Novo.',
  handledErrors: Object.keys(OPPORTUNITY_FIELD_ERRORS),
});
export const useDeleteOpportunity = () => useApiMutation({
  mutationFn: (id: string) => opportunityApi(`/${id}`, { method: 'DELETE', schema: createdSchema, fallbackError: 'Não foi possível excluir a oportunidade.' }),
  invalidate: [[...keys.opportunities, 'board']],
  success: 'Oportunidade excluída.',
});
export type ConversionInput = { patientId?: string; createNew?: boolean; patient?: Record<string, string> };
export const convertOpportunity = (id: string, body: ConversionInput) =>
  opportunityApi(`/${id}/convert`, { method: 'POST', body, schema: conversionSchema, fallbackError: 'Não foi possível tornar paciente.' });
export const createPatientRecord = (body: Record<string, string>) =>
  api('/api/patients', { method: 'POST', body, schema: createdSchema, fallbackError: 'Não foi possível criar o cadastro.' });

// Radar de recuperação e painel do dia: relidos ao abrir e ao voltar para a aba, que é o caminho de quem foi ao WhatsApp.
export const RECOVERY_MAX_ITEMS = 100;
export const recoveryQuery = (limit: number) => queryOptions({
  queryKey: [...keys.recovery, limit] as const,
  queryFn: () => api(`/api/crm/recovery?limit=${limit}`, { schema: recoverySchema, fallbackError: 'Não foi possível carregar o radar.' }),
  networkMode: 'always',
  staleTime: 0,
  refetchOnWindowFocus: 'always',
  refetchOnReconnect: true,
  placeholderData: keepPreviousData,
});
export const RECOVERY_ALREADY_RECOVERED = 'RECOVERY_ALREADY_RECOVERED';
export type RecoveryActionInput = { key: string; action: 'contacted' | 'recovered' | 'dismissed'; valueCents?: number; contactId?: string };
/** Sem aviso próprio: a tela diz o que aconteceu, com o nome da pessoa e o Desfazer. A lista é relida mesmo na recusa. */
export function useRecoveryAction() {
  const queryClient = useQueryClient();
  return useMutation({
    networkMode: 'always',
    mutationFn: (body: RecoveryActionInput) => api('/api/crm/recovery/actions', { method: 'POST', body, schema: recoveryActionSchema, fallbackError: 'Não foi possível registrar.' }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: keys.recovery }),
  });
}
export function useUndoRecoveryAction() {
  const queryClient = useQueryClient();
  return useMutation({
    networkMode: 'always',
    mutationFn: (id: string) => api(`/api/crm/recovery/actions/${id}`, { method: 'DELETE', schema: createdSchema, fallbackError: 'Não foi possível desfazer.' }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: keys.recovery }),
  });
}
const DASHBOARD_REFETCH_MS = 60_000;
export const dashboardQuery = queryOptions({
  queryKey: keys.dashboard,
  queryFn: () => api('/api/dashboard/today', { schema: dashboardSchema, fallbackError: 'Não foi possível carregar o dia.' }),
  networkMode: 'always',
  staleTime: 0,
  refetchInterval: DASHBOARD_REFETCH_MS,
  refetchOnWindowFocus: 'always',
  refetchOnReconnect: true,
});

/** `customizable` (recurso no plano) faz parte da chave: quando o plano muda, os textos são relidos. */
export const messageTemplatesQuery = (customizable: boolean) => queryOptions({
  queryKey: [...keys.messageTemplates, customizable] as const,
  queryFn: () => api('/api/message-templates', { schema: messageTemplatesSchema, fallbackError: 'Não foi possível carregar as mensagens.' }),
});
/** Recusas do texto que o editor mostra junto ao campo. */
const MESSAGE_TEMPLATE_ERRORS = ['MESSAGE_TEMPLATE_EMPTY', 'MESSAGE_TEMPLATE_TOO_LONG', 'MESSAGE_TEMPLATE_VARIABLE_UNKNOWN', 'MESSAGE_TEMPLATE_VARIABLE_REQUIRED'];
export const useSaveMessageTemplate = (kind: string) => useApiMutation({
  mutationFn: (body: string) => api(`/api/message-templates/${kind}`, { method: 'PUT', body: { body }, schema: messageTemplateSchema }),
  invalidate: [keys.messageTemplates],
  success: 'Mensagem salva.',
  handledErrors: MESSAGE_TEMPLATE_ERRORS,
});
export const useResetMessageTemplate = (kind: string) => useApiMutation({
  mutationFn: () => api(`/api/message-templates/${kind}`, { method: 'DELETE', schema: messageTemplateSchema }),
  invalidate: [keys.messageTemplates],
  success: 'A mensagem voltou ao texto padrão.',
});

// Conexão do WhatsApp da clínica. O código QR dá acesso ao número: fica só na memória e some ao sair da tela.
export const WHATSAPP_QR_REFETCH_MS = 3_000;
export const whatsappQuery = queryOptions({
  queryKey: keys.whatsapp,
  queryFn: ({ signal }) => api('/api/whatsapp', { schema: whatsappConnectionSchema, signal, fallbackError: 'Não foi possível carregar a conexão do WhatsApp.' }),
  staleTime: 0,
  gcTime: 0,
  refetchOnWindowFocus: 'always',
  networkMode: 'always',
});
function useWhatsappMutation<V>(mutationFn: (variables: V) => Promise<WhatsappConnection>, success?: (variables: V) => string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    networkMode: 'always',
    // Uma de cada vez: cada resposta traz a conexão inteira, e uma atrasada desfaria a outra chave na tela.
    scope: { id: 'whatsapp' },
    onSuccess: async (connection, variables) => {
      // Uma leitura em voo, de antes da mudança, não pode desfazer o que a API acabou de responder.
      await queryClient.cancelQueries({ queryKey: keys.whatsapp });
      queryClient.setQueryData<WhatsappConnection>(keys.whatsapp, (current) => current && connection);
      void queryClient.invalidateQueries({ queryKey: keys.upcomingConfirmations });
      if (success) toast.success(success(variables));
    },
    onError: (error) => {
      toast.error(error.message, { id: error.message });
      void queryClient.invalidateQueries({ queryKey: keys.whatsapp });
    },
  });
}
export const useConnectWhatsapp = () => useWhatsappMutation((_: void) => api('/api/whatsapp/connect', { method: 'POST', schema: whatsappConnectionSchema, fallbackError: 'Não foi possível conectar. Tente de novo em alguns minutos.' }));
export const useDisconnectWhatsapp = () => useWhatsappMutation((_: void) => api('/api/whatsapp', { method: 'DELETE', schema: whatsappConnectionSchema, fallbackError: 'Não foi possível desconectar. Tente de novo em alguns minutos.' }));
export const useSetWhatsappAutoConfirm = () => useWhatsappMutation(
  (autoConfirm: boolean) => api('/api/whatsapp', { method: 'PATCH', body: { autoConfirm }, schema: whatsappConnectionSchema, fallbackError: 'Não foi possível salvar.' }),
  (autoConfirm) => autoConfirm ? 'Confirmação automática ligada.' : 'Confirmação automática desligada.',
);
export const useSetWhatsappAutoContract = () => useWhatsappMutation(
  (autoContract: boolean) => api('/api/whatsapp', { method: 'PATCH', body: { autoContract }, schema: whatsappConnectionSchema, fallbackError: 'Não foi possível salvar.' }),
  (autoContract) => autoContract ? 'Envio automático do contrato ligado.' : 'Envio automático do contrato desligado.',
);

// Confirmação pelo paciente. Relê ao voltar para a aba: é o caminho de quem acabou de enviar pelo WhatsApp.
export const upcomingConfirmationsQuery = queryOptions({
  queryKey: keys.upcomingConfirmations,
  queryFn: () => api('/api/appointments/tomorrow-confirmations', { schema: upcomingConfirmationsSchema, fallbackError: 'Não foi possível carregar os agendamentos a confirmar.' }),
  refetchOnWindowFocus: 'always',
});
export const createConfirmationLink = (appointmentId: string) =>
  api(`/api/appointments/${appointmentId}/confirmation-link`, { method: 'POST', schema: confirmationLinkSchema, fallbackError: 'Não foi possível gerar o link.' });

// Página do paciente: sem rede, responde na hora em vez de esperar a conexão voltar.
export const publicConfirmationQuery = (token: string) => queryOptions({
  queryKey: ['public-confirmation', token] as const,
  queryFn: () => api(`/public/appointment-confirmations/${token}`, { schema: publicConfirmationSchema, fallbackError: 'Não foi possível abrir a confirmação.' }),
  retry: false,
  networkMode: 'always',
  gcTime: 0,
});
export const confirmPresence = (token: string) =>
  api(`/public/appointment-confirmations/${token}/confirm`, { method: 'POST', body: consented, schema: z.looseObject({ confirmed: z.literal(true) }), fallbackError: 'Não foi possível confirmar.' });

/** Quem é a clínica, para a política de privacidade. `clinic`: id ou endereço do site. */
export const clinicIdentificationQuery = (clinic: string) => queryOptions({
  queryKey: ['clinic-identification', clinic] as const,
  queryFn: () => api(`/public/clinics/${encodeURIComponent(clinic)}/identification`, { schema: clinicIdentificationSchema }),
  retry: false,
  networkMode: 'always',
});

// Site da clínica. A própria tela explica cada falha ao lado do que falhou, sem toast; sem rede, tudo falha na hora.
export const clinicSiteQuery = queryOptions({
  queryKey: keys.clinicSite,
  queryFn: () => api('/api/clinic/site', { schema: clinicSiteSchema, fallbackError: 'Não foi possível carregar o site da clínica.' }),
  // A API não tem versão: reler ao voltar para a aba é o que mostra cedo que outra pessoa salvou.
  staleTime: 0,
  refetchOnWindowFocus: 'always',
  networkMode: 'always',
});
export const siteSlugQuery = (slug: string) => queryOptions({
  queryKey: ['clinic-site-slug', slug] as const,
  queryFn: () => api(`/api/clinic/site/slug?value=${encodeURIComponent(slug)}`, { schema: siteSlugSchema }),
  staleTime: 0, gcTime: 0, retry: false,
});
/** `content` é o corpo em JSON; `rest`, o que muda na página sem estar nele (fotos, nome e logo). */
export const sitePreviewQuery = (content: string, rest: string) => queryOptions({
  queryKey: ['clinic-site-preview', content, rest] as const,
  queryFn: () => api('/api/clinic/site/preview', { method: 'POST', body: JSON.parse(content) as unknown, schema: sitePreviewSchema, fallbackError: 'Não foi possível montar a prévia.' }),
  placeholderData: keepPreviousData, staleTime: 0, gcTime: 0, retry: false, networkMode: 'always',
});
function useSiteMutation<V, R>(mutationFn: (variables: V) => Promise<R>, apply: (current: ClinicSite, result: R) => ClinicSite) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    networkMode: 'always',
    onSuccess: async (result) => {
      // Uma releitura em voo, de antes da mudança, não pode desfazer o que acabou de ser gravado.
      await queryClient.cancelQueries({ queryKey: keys.clinicSite });
      queryClient.setQueryData<ClinicSite>(keys.clinicSite, (current) => current && apply(current, result));
    },
  });
}
export const useSaveClinicSite = () => useSiteMutation((body: unknown) => api('/api/clinic/site', { method: 'PUT', body, schema: clinicSiteSchema, fallbackError: 'Não foi possível salvar o site.' }), (_, saved) => saved);
export const usePublishClinicSite = () => useSiteMutation((published: boolean) => api(`/api/clinic/site/${published ? 'publish' : 'unpublish'}`, { method: 'POST', schema: clinicSiteSchema, fallbackError: 'Não foi possível mudar o site.' }), (_, saved) => saved);
type SitePhotoChange = { add: Blob } | { order: string[] } | { id: string; alt: string } | { remove: string };
export const useChangeSitePhotos = () => useSiteMutation((change: SitePhotoChange) => {
  const send = (path: string, method: 'POST' | 'PUT' | 'PATCH' | 'DELETE', body?: unknown) => api(`/api/clinic/site/photos${path}`, { method, body, schema: sitePhotosSchema, fallbackError: 'Não foi possível mudar as fotos.' });
  if ('add' in change) return send('', 'POST', change.add);
  if ('order' in change) return send('/order', 'PUT', { ids: change.order });
  if ('remove' in change) return send(`/${change.remove}`, 'DELETE');
  return send(`/${change.id}`, 'PATCH', { alt: change.alt });
}, (current, { photos }) => ({ ...current, photos }));
