import { queryOptions, useMutation, useQueryClient, type QueryKey } from '@tanstack/react-query';
import { toast } from 'sonner';
import { z } from 'zod';
import { api, ApiError } from './api';
import { sha256Hex } from './sha256';
import { acceptedInvitationSchema, confirmationLinkSchema, messageTemplateSchema, messageTemplatesSchema, pixChargeSchema, pixSettingsSchema, publicConfirmationSchema, upcomingConfirmationsSchema, anamnesisSchema, anySchema, accountSchema, appointmentSchema, appliedAnamnesisSchema, contractSchema, createdSchema, comboSchema, eventSchema, invitationDeliverySchema, planSchema, professionalSchema, publicInvitationSchema, teamMemberSchema, teamSchema, patientHistorySchema, professionalProfileSchema, relationshipSchema, patientSchema, followupSchema, procedureSchema, publicAnamnesisSchema, publicFormSchema, requestSchema, attendanceSchema, sessionSchema, signatureHistorySchema, signaturePendingSchema, defaultSignatureSchema, saasPlanSchema, saasSubscriptionSchema } from './schemas';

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
  publicForm: (token: string) => ['public-form', token] as const,
  signaturePending: ['signature-pending'] as const,
  professionalProfile: ['professional-profile'] as const,
  session: ['session'] as const,
  signatureHistory: (followupContractId: string) => ['signature-history', followupContractId] as const,
  defaultSignature: ['default-signature'] as const,
  professionals: ['professionals'] as const,
  team: ['team'] as const,
  pixSettings: ['pix-settings'] as const,
  messageTemplates: ['message-templates'] as const,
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
    invalidate: [['account'], keys.session],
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
export const professionalsQuery = list(keys.professionals, '/api/professionals', professionalSchema);
export const patientQuery = (patientId: string) =>
  queryOptions({ queryKey: [...keys.patients, patientId, 'record'] as const, queryFn: () => api(`/api/patients/${patientId}`, { schema: patientSchema, fallbackError: 'Não foi possível carregar o paciente.' }) });
export const teamQuery = queryOptions({ queryKey: keys.team, queryFn: () => api('/api/team', { schema: teamSchema, fallbackError: 'Não foi possível carregar a equipe.' }) });
export const attendanceQuery = (id: string) =>
  queryOptions({ queryKey: keys.attendance(id), queryFn: () => api(`/api/attendances/${id}`, { schema: attendanceSchema, fallbackError: 'Não foi possível carregar o atendimento.' }) });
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
};

// Invalida as listas afetadas e mostra o resultado (ou o erro da API) como toast.
export function useApiMutation<V, R = unknown>({ mutationFn, invalidate, success, handledErrors = [] }: MutationConfig<V, R>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    onSuccess: async (result, variables) => {
      await Promise.all(invalidate.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
      if (success) toast.success(typeof success === 'function' ? success(result, variables) : success);
    },
    onError: (error: Error) => {
      if (error instanceof ApiError && error.code && handledErrors.includes(error.code)) return;
      toast.error(error.message);
    },
  });
}

const post = <S extends z.ZodType>(path: string, body: unknown, schema: S = anySchema as unknown as S) => api(path, { method: 'POST', body, schema });
const patientRefresh = [keys.patients];
const everything = [keys.patients, keys.procedures, keys.anamneses, keys.contracts, keys.combos, keys.plans, keys.events, keys.followups, keys.appointments, keys.attendances];

export const useCreatePatient = () => useApiMutation({ mutationFn: (body: unknown) => post('/api/patients', body), invalidate: patientRefresh, success: 'Paciente cadastrado.' });
export const useUpdatePatient = (id: string) =>
  useApiMutation({ mutationFn: (body: unknown) => api(`/api/patients/${id}`, { method: 'PUT', body, schema: anySchema }), invalidate: [keys.patients, keys.history(id), keys.relationship(id)], success: 'Dados do paciente atualizados.' });
export const useDeletePatient = () =>
  useApiMutation({ mutationFn: (id: string) => api(`/api/patients/${id}`, { method: 'DELETE', schema: anySchema }), invalidate: [keys.patients], success: 'Paciente excluído.' });
export const useCreateProcedure = () => useApiMutation({ mutationFn: (body: unknown) => post('/api/procedures', body), invalidate: [keys.procedures], success: 'Procedimento cadastrado.' });
export const useCreateAnamnesis = () => useApiMutation({ mutationFn: (body: unknown) => post('/api/anamneses', body), invalidate: [keys.anamneses], success: 'Formulário de anamnese criado.' });
export const useCreateAppliedAnamnesis = (patientId: string) =>
  useApiMutation({ mutationFn: (body: unknown) => post('/api/patient-anamneses', body, appliedAnamnesisSchema), invalidate: [keys.history(patientId)], success: 'Anamnese aplicada ao atendimento avulso.' });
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
    mutationFn: async ({ id, title, schema, validityMonths }: { id: string; title?: string; schema?: Record<string, unknown>; validityMonths?: number }) => {
      if (title !== undefined) await api(`/api/anamneses/${id}`, { method: 'PATCH', body: { title, validityMonths }, schema: anySchema });
      if (schema) await post(`/api/anamneses/${id}/versions`, { schema });
    },
    invalidate: [keys.anamneses],
    success: 'Formulário de anamnese atualizado.',
  });
export const useDeleteAnamnesis = () =>
  useApiMutation({ mutationFn: (id: string) => api(`/api/anamneses/${id}`, { method: 'PATCH', body: { active: false }, schema: anySchema }), invalidate: [keys.anamneses], success: 'Formulário excluído.' });
export const useCreateContract = () => useApiMutation({ mutationFn: (body: { title: string; kind: string; procedureId?: string | null; comboId?: string | null }) => post('/api/contracts', body), invalidate: [keys.contracts], success: 'Contrato criado. Agora envie o draft DOCX.' });
export const useUpdateContract = () =>
  useApiMutation({
    mutationFn: ({ id, settings }: { id: string; settings: { title?: string; kind?: string; procedureId?: string | null; comboId?: string | null; active?: boolean } }) =>
      api(`/api/contracts/${id}`, { method: 'PATCH', body: settings, schema: anySchema }),
    invalidate: [keys.contracts, keys.followups],
    success: 'Contrato atualizado.',
  });
export const useDeleteContract = () =>
  useApiMutation({ mutationFn: (id: string) => api(`/api/contracts/${id}`, { method: 'PATCH', body: { active: false }, schema: anySchema }), invalidate: [keys.contracts, keys.followups], success: 'Contrato excluído.' });
export const contractPlaceholdersQuery = queryOptions({ queryKey: ['contract-placeholders'] as const, queryFn: () => api('/api/contracts/placeholders', { schema: z.array(z.string()), fallbackError: 'Não foi possível carregar os placeholders.' }) });
export const useSaveContractDraft = () =>
  useApiMutation({
    // `file` é o .docx importado ou o `File` serializado pelo editor visual; qualquer `Blob` serve.
    mutationFn: async ({ id, file, contexts, allowedPlaceholders, requiredPlaceholders }: { id: string; file: Blob; contexts: Record<string, { enabled: boolean; required: boolean }>; allowedPlaceholders: string[]; requiredPlaceholders: string[] }) => {
      const contentHash = await sha256Hex(file);
      const presign = await post(`/api/contracts/${id}/draft/presign`, {}, z.looseObject({ objectKey: z.string(), uploadUrl: z.string() }));
      const upload = await fetch(presign.uploadUrl, { method: 'PUT', headers: { 'content-type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }, body: file });
      if (!upload.ok) throw new Error('Não foi possível enviar o DOCX.');
      return api(`/api/contracts/${id}/draft`, { method: 'PUT', body: { objectKey: presign.objectKey, contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', contentHash, size: file.size, contexts, allowedPlaceholders, requiredPlaceholders }, schema: anySchema });
    },
    invalidate: [keys.contracts],
    success: 'Draft DOCX salvo.',
  });
export const useSaveContractDraftConfiguration = () =>
  useApiMutation({
    mutationFn: ({ id, contexts, allowedPlaceholders, requiredPlaceholders }: { id: string; contexts: Record<string, { enabled: boolean; required: boolean }>; allowedPlaceholders: string[]; requiredPlaceholders: string[] }) =>
      api(`/api/contracts/${id}/draft/configuration`, { method: 'PUT', body: { contexts, allowedPlaceholders, requiredPlaceholders }, schema: anySchema }),
    invalidate: [keys.contracts],
    success: 'Configuração salva sem reenviar o DOCX.',
  });
export const fetchContractDraftUrl = async (id: string) =>
  (await api(`/api/contracts/${id}/draft/editor`, { schema: z.looseObject({ documentUrl: z.string().url() }), fallbackError: 'Não foi possível recuperar o DOCX.' })).documentUrl;
// Bytes do draft para o editor visual, pela mesma URL assinada do download; sem draft, documento em branco.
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
        throw new Error('Não foi possível baixar o DOCX salvo para abrir no editor. Verifique a conexão e tente de novo.');
      }
      if (!response.ok) throw new Error('O armazenamento recusou o download do DOCX salvo. Tente de novo em instantes.');
      return response.arrayBuffer();
    },
    retry: false,
    staleTime: Infinity,
    gcTime: 0,
    refetchOnWindowFocus: false,
    structuralSharing: false,
  });
export const usePublishContractDraft = () =>
  useApiMutation({ mutationFn: (id: string) => post(`/api/contracts/${id}/publish`, {}, anySchema), invalidate: [keys.contracts, keys.followups], success: 'Nova versão publicada a partir do draft.' });
export const usePresignContractVersionPdf = () =>
  useApiMutation({
    mutationFn: async ({ id, file }: { id: string; file: File }) => {
      const contentHash = await sha256Hex(file);
      const presign = await post(`/api/contracts/${id}/versions/rendered-pdf/presign`, { contentType: 'application/pdf', contentHash, size: file.size }, z.looseObject({ uploadIntentId: z.string(), uploadUrl: z.string() }));
      const upload = await fetch(presign.uploadUrl, { method: 'PUT', headers: { 'content-type': 'application/pdf' }, body: file });
      if (!upload.ok) throw new Error('Não foi possível enviar o PDF.');
      return api(`/api/contracts/${id}/versions/rendered-pdf`, { method: 'POST', body: { uploadIntentId: presign.uploadIntentId }, schema: anySchema });
    },
    invalidate: [keys.contracts],
    success: 'PDF renderizado anexado à versão atual.',
  });
export const useUpdateProcedure = () =>
  useApiMutation({ mutationFn: ({ id, ...body }: { id: string } & Record<string, unknown>) => api(`/api/procedures/${id}`, { method: 'PUT', body, schema: anySchema }), invalidate: [keys.procedures], success: 'Procedimento atualizado.' });
export const useUpdateCombo = () =>
  useApiMutation({ mutationFn: ({ id, ...body }: { id: string } & Record<string, unknown>) => api(`/api/combos/${id}`, { method: 'PUT', body, schema: anySchema }), invalidate: [keys.combos], success: 'Combo atualizado.' });
export const useCreateCombo = () => useApiMutation({ mutationFn: (body: unknown) => post('/api/combos', body), invalidate: [keys.combos], success: 'Combo cadastrado.' });
/** 409 ao iniciar acompanhamento com contrato: quem gera o documento ainda não tem perfil profissional. */
export const PROFESSIONAL_PROFILE_REQUIRED = 'PROFESSIONAL_PROFILE_REQUIRED';
export const useCreateFollowup = () =>
  useApiMutation({
    mutationFn: (body: unknown) => post('/api/followups', body),
    invalidate: [...everything, keys.signaturePending],
    handledErrors: [PROFESSIONAL_PROFILE_REQUIRED],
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
    invalidate: [keys.followups, keys.appointments, keys.patients],
    success: 'Item fora do que será realizado.',
  });
// Cancelamento do acompanhamento inteiro (motivo obrigatório no backend).
// Libera nova contratação da mesma oferta e cancela processos de assinatura
// pendentes, preservando o histórico.
export const useCancelFollowup = () =>
  useApiMutation({
    mutationFn: ({ followupId, reason }: { followupId: string; reason: string }) => post(`/api/followups/${followupId}/cancel`, { reason }),
    invalidate: [keys.followups, keys.signaturePending, keys.appointments, keys.patients],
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
export const useCreateAppointment = () => useApiMutation({ mutationFn: (body: unknown) => post('/api/appointments', body), invalidate: [keys.appointments, keys.patients], success: 'Agendamento criado.' });
export const useUpdateAppointment = () => useApiMutation({ mutationFn: ({ id, ...body }: { id: string; startsAt?: string; endsAt?: string; professionalUserId?: string | null }) => api(`/api/appointments/${id}`, { method: 'PATCH', body, schema: anySchema }), invalidate: [keys.appointments, keys.patients], success: 'Agendamento atualizado.' });
export const useCreatePayment = () => useApiMutation({ mutationFn: (body: unknown) => post('/api/payments', body), invalidate: [keys.followups, keys.patients], success: 'Pagamento registrado.' });
export const useDeleteAppointment = () =>
  useApiMutation({ mutationFn: (id: string) => api(`/api/appointments/${id}`, { method: 'DELETE', schema: anySchema }), invalidate: [keys.appointments, keys.patients], success: 'Agendamento cancelado.' });
export const useConfirmAppointment = () => useApiMutation({ mutationFn: ({ id, selectedItemIds }: { id: string; selectedItemIds?: string[] }) => post(`/api/appointments/${id}/confirm`, { selectedItemIds }), invalidate: everything, success: 'Atendimento confirmado.' });
export const useNoShowAppointment = () => useApiMutation({ mutationFn: ({ id, reason }: { id: string; reason: string }) => post(`/api/appointments/${id}/no-show`, { reason }), invalidate: [keys.appointments, keys.followups, keys.patients], success: 'Não comparecimento registrado.' });
export const useCancelAttendance = () => useApiMutation({ mutationFn: ({ id, reason }: { id: string; reason: string }) => api(`/api/attendances/${id}/cancel`, { method: 'PATCH', body: { reason }, schema: anySchema }), invalidate: everything, success: 'Atendimento cancelado.' });
export const useUpdateAttendance = (id: string) =>
  useApiMutation({ mutationFn: (body: { notes?: string | null; data?: Record<string, unknown>; durationMinutes?: number | null }) => api(`/api/attendances/${id}`, { method: 'PATCH', body, schema: anySchema }), invalidate: [keys.attendance(id), keys.patients], success: 'Acompanhamento salvo.' });
export const useAddAttendancePhoto = (id: string) =>
  useApiMutation({
    mutationFn: async ({ file, phase, notes }: { file: File; phase: 'before' | 'during' | 'after'; notes: string }) => {
      const contentHash = `sha256:${await sha256Hex(file)}`;
      const presign = await post('/api/uploads/presign', { attendanceId: id, contentType: file.type, size: file.size, contentHash }, z.looseObject({ uploadUrl: z.string(), objectKey: z.string(), uploadToken: z.string() }));
      const upload = await fetch(presign.uploadUrl, { method: 'PUT', headers: { 'content-type': file.type }, body: file });
      if (!upload.ok) throw new Error('Não foi possível enviar a imagem.');
      return post(`/api/attendances/${id}/photos`, { objectKey: presign.objectKey, uploadToken: presign.uploadToken, contentHash, phase, notes: notes.trim() || null });
    },
    invalidate: [keys.attendance(id), keys.patients],
    success: 'Foto anexada à sessão.',
  });
export const useDeleteAttendancePhoto = (id: string) =>
  useApiMutation({ mutationFn: (photoId: string) => api(`/api/attendances/${id}/photos/${photoId}`, { method: 'DELETE', schema: anySchema }), invalidate: [keys.attendance(id), keys.patients], success: 'Foto removida.' });
export const useCreateAttendance = () => useApiMutation({ mutationFn: (body: unknown) => post('/api/attendances', body, createdSchema), invalidate: everything, success: 'Atendimento registrado como realizado.' });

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
  const response = await fetch(`/api/signature-participants/${participantId}/${action}`, {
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
  const response = await fetch(`/api/signature-participants/${participantId}/pdf`, { credentials: 'include' });
  if (!response.ok) throw new Error('Não foi possível carregar o PDF do contrato.');
  return URL.createObjectURL(await response.blob());
}
// Gera um link novo de assinatura para o paciente (revoga o anterior) e devolve
// a URL pública pronta para copiar e enviar. Sem token (já assinado) vira erro amigável.
export const useRefreshSignatureLink = () =>
  useApiMutation({
    mutationFn: async (participantId: string) => {
      const result = await api(`/api/signature-participants/${participantId}/refresh`, { method: 'POST', body: {}, schema: z.looseObject({ participantId: z.string(), token: z.string().optional(), alreadySigned: z.boolean().optional() }) });
      if (result.alreadySigned || !result.token) throw new Error('Este contrato já foi assinado pelo paciente.');
      return `${location.origin}/assinatura/${result.token}`;
    },
    invalidate: [],
  });

export const useSaveDraft = (token: string) => useApiMutation({ mutationFn: (draft: unknown) => api(`/public/anamnesis/${token}/draft`, { method: 'PUT', body: { draft }, schema: anySchema }), invalidate: [], success: 'Rascunho salvo.' });
export const useSubmitAnamnesis = (token: string) => useApiMutation({ mutationFn: (answers: unknown) => post(`/public/anamnesis/${token}/submit`, { answers }), invalidate: [] });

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
  api(`/public/appointment-confirmations/${token}/confirm`, { method: 'POST', schema: z.looseObject({ confirmed: z.literal(true) }), fallbackError: 'Não foi possível confirmar.' });
