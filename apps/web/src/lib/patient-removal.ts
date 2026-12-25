import { queryOptions, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { api, ApiError } from './api';
import { count } from './finance';
import { keys, useApiMutation } from './queries';
import { followupSchema, patientSchema } from './schemas';

/** O que impede arquivar. `type` fica aberto: um tipo novo na API ainda aparece na lista, só sem atalho. */
const pendingItemSchema = z.looseObject({ type: z.string(), id: z.string(), label: z.string().optional(), followupId: z.string().optional(), startsAt: z.string().optional() });
const totalsSchema = z.record(z.string(), z.number());
const removalSchema = z.looseObject({
  archived: z.boolean(),
  /** `erase`: sem nenhum registro clínico ou financeiro, arquivado ou não. Arquivar continua cabendo. */
  action: z.enum(['erase', 'archive', 'unarchive']),
  /** Quantos registros de cada tipo impedem apagar. */
  records: totalsSchema,
  /** Só com `erase`: quantas linhas de cada tipo somem junto. */
  removes: totalsSchema.optional(),
  pending: z.array(pendingItemSchema),
  openBalanceCents: z.number(),
  anamnesisLinks: z.number(),
});
export type PendingItem = z.infer<typeof pendingItemSchema>;
export type PatientRemoval = z.infer<typeof removalSchema>;

export const archivedPatientsQuery = queryOptions({
  queryKey: [...keys.patients, 'archived'] as const,
  queryFn: () => api('/api/patients?archived=true', { schema: z.array(patientSchema), fallbackError: 'Não foi possível carregar os arquivados.' }),
});
/** Os acompanhamentos de um paciente, mesmo arquivado: a lista da clínica só traz os de cadastros ativos. */
export const patientFollowupsQuery = (patientId: string) => queryOptions({
  queryKey: [...keys.followups, 'patient', patientId] as const,
  queryFn: () => api(`/api/followups?patientId=${patientId}`, { schema: z.array(followupSchema), fallbackError: 'Não foi possível carregar os acompanhamentos.' }),
});
// Sempre relê: quem volta depois de resolver uma pendência precisa ver que ela saiu.
export const patientRemovalQuery = (patientId: string) => queryOptions({
  queryKey: [...keys.patients, patientId, 'removal'] as const,
  queryFn: () => api(`/api/patients/${patientId}/removal`, { schema: removalSchema, fallbackError: 'Não foi possível conferir o que dá para fazer com este cadastro.' }),
  staleTime: 0,
});

// O cadastro entra ou sai de toda lista operacional.
const everywhere = [keys.patients, keys.followups, keys.appointments, keys.attendances, keys.finance, keys.dashboard, keys.recovery, keys.opportunities, keys.reception, keys.signaturePending];
const ARCHIVE_REFUSALS = ['PATIENT_HAS_PENDING', 'PATIENT_HAS_BALANCE'];
export const useArchivePatient = () => useApiMutation({
  mutationFn: ({ id, acceptOpenBalance }: { id: string; acceptOpenBalance: boolean }) => api(`/api/patients/${id}/archive`, { method: 'POST', body: { acceptOpenBalance }, schema: patientSchema, fallbackError: 'Não foi possível arquivar.' }),
  invalidate: everywhere,
  success: 'Paciente arquivado.',
  handledErrors: ARCHIVE_REFUSALS,
});
/** O que uma recusa do arquivar diz de novo: a pendência ou o saldo que surgiu depois da conferência. */
export function refusedArchive(error: unknown): Partial<Pick<PatientRemoval, 'pending' | 'openBalanceCents'>> | null {
  if (!(error instanceof ApiError) || !error.code || !ARCHIVE_REFUSALS.includes(error.code)) return null;
  return removalSchema.pick({ pending: true, openBalanceCents: true }).partial().safeParse(error.body).data ?? null;
}

const CONTACT_IN_USE = 'PATIENT_CONTACT_IN_USE';
export const useUnarchivePatient = () => useApiMutation({
  mutationFn: (id: string) => api(`/api/patients/${id}/unarchive`, { method: 'POST', schema: patientSchema, fallbackError: 'Não foi possível reativar.' }),
  invalidate: everywhere,
  success: 'Paciente reativado.',
  handledErrors: [CONTACT_IN_USE],
});
/** Os contatos que já estão em outro cadastro ativo (pode vir vazio), ou `null` se o erro não é esse. */
export function contactsInUse(error: unknown): string[] | null {
  if (!(error instanceof ApiError) || error.code !== CONTACT_IN_USE) return null;
  return Object.values(z.object({ fields: z.record(z.string(), z.string()) }).safeParse(error.body).data?.fields ?? {});
}

const CONFIRMATION_MISMATCH = 'CONFIRMATION_MISMATCH', PATIENT_HAS_RECORDS = 'PATIENT_HAS_RECORDS';
/** O nome como a API compara: maiúsculas e espaços a mais não contam; acento conta. */
const typedName = (value: string) => value.normalize('NFC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('pt-BR');
export const sameName = (typed: string, fullName: string) => typedName(typed) === typedName(fullName);

/** Apaga de vez. `leave` sai da ficha antes de reler as listas: reler um cadastro que não existe mais só daria erro. */
export function useErasePatient() {
  const client = useQueryClient();
  return useApiMutation({
    mutationFn: async ({ id, confirmName, leave }: { id: string; confirmName: string; leave: () => Promise<unknown> }) => {
      const already = await api(`/api/patients/${id}/erase`, { method: 'POST', body: { confirmName }, schema: z.looseObject({ erased: z.literal(true) }), fallbackError: 'Não foi possível apagar.' })
        // A resposta anterior se perdeu, ou outra pessoa apagou: o resultado é o mesmo.
        .then(() => false, (error: unknown) => { if (error instanceof ApiError && error.status === 404) return true; throw error; });
      await leave();
      client.removeQueries({ queryKey: [...keys.patients, id] });
      return { already };
    },
    invalidate: everywhere,
    success: ({ already }) => already ? 'Este cadastro já tinha sido apagado.' : 'Cadastro apagado.',
    handledErrors: [CONFIRMATION_MISMATCH, PATIENT_HAS_RECORDS],
  });
}
export const nameRefused = (error: unknown) => error instanceof ApiError && error.code === CONFIRMATION_MISMATCH;
/** Os registros que surgiram depois da conferência, ou `null` se o erro não é esse. */
export function recordsRefused(error: unknown): Record<string, number> | null {
  if (!(error instanceof ApiError) || error.code !== PATIENT_HAS_RECORDS) return null;
  return z.object({ records: totalsSchema }).safeParse(error.body).data?.records ?? {};
}

const RECORDS: Record<string, [string, string]> = {
  attendances: ['atendimento', 'atendimentos'], followups: ['acompanhamento ou cobrança', 'acompanhamentos ou cobranças'], payments: ['pagamento', 'pagamentos'],
  answeredAnamneses: ['anamnese respondida', 'anamneses respondidas'], clinicalNotes: ['evolução clínica', 'evoluções clínicas'],
  problems: ['item na lista de alergias e problemas', 'itens na lista de alergias e problemas'], attachments: ['anexo', 'anexos'], acceptedQuotes: ['orçamento aceito', 'orçamentos aceitos'],
};
/** `null`: parte de outro item da lista (os procedimentos do agendamento, o histórico da oportunidade), que não se conta à parte. */
const REMOVES: Record<string, [string, string] | null> = {
  appointments: ['agendamento', 'agendamentos'], appointmentItems: null, appointmentConfirmations: ['link de confirmação de presença', 'links de confirmação de presença'],
  anamneses: ['anamnese sem resposta', 'anamneses sem resposta'], opportunities: ['oportunidade, com o histórico dela', 'oportunidades, com o histórico delas'], opportunityEvents: null,
  quotes: ['orçamento não aceito', 'orçamentos não aceitos'], recoveryActions: ['anotação do Radar', 'anotações do Radar'], consents: ['aceite de privacidade', 'aceites de privacidade'],
  pendingOperations: ['pendência do sistema', 'pendências do sistema'],
};
/** Um tipo novo na API ainda aparece, só sem nome próprio. */
const describe = (labels: Record<string, [string, string] | null>, totals: Record<string, number> = {}) =>
  [...new Set([...Object.keys(labels), ...Object.keys(totals)])].flatMap((key) => {
    const total = totals[key] ?? 0, label = key in labels ? labels[key] : ['outro registro', 'outros registros'] as const;
    return total > 0 && label ? [count(total, label[0], label[1])] : [];
  });
export const recordsText = (records: Record<string, number>) => describe(RECORDS, records);
export const removesText = (removes: Record<string, number> | undefined) => describe(REMOVES, removes);
/** O orçamento aceito é o único registro que se desfaz: cancelado, o cadastro volta a poder ser apagado. */
export const onlyAcceptedQuotes = ({ acceptedQuotes = 0, ...others }: Record<string, number>) => acceptedQuotes > 0 && Object.values(others).every((total) => total === 0);
