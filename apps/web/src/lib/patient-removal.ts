import { queryOptions } from '@tanstack/react-query';
import { z } from 'zod';
import { api, ApiError } from './api';
import { keys, useApiMutation } from './queries';
import { followupSchema, patientSchema } from './schemas';

/** O que impede arquivar. `type` fica aberto: um tipo novo na API ainda aparece na lista, só sem atalho. */
const pendingItemSchema = z.looseObject({ type: z.string(), id: z.string(), label: z.string().optional(), followupId: z.string().optional(), startsAt: z.string().optional() });
const removalSchema = z.looseObject({
  archived: z.boolean(),
  /** `erase`: sem nenhum registro clínico ou financeiro. Só diz se caberia; apagar ainda não existe (bloco 11). */
  action: z.enum(['erase', 'archive', 'unarchive']),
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
  queryFn: () => api(`/api/patients/${patientId}/removal`, { schema: removalSchema, fallbackError: 'Não foi possível conferir se dá para arquivar.' }),
  staleTime: 0,
});

// O cadastro entra ou sai de toda lista operacional.
const everywhere = [keys.patients, keys.followups, keys.appointments, keys.attendances, keys.finance, keys.dashboard, keys.recovery, keys.opportunities, keys.signaturePending];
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
