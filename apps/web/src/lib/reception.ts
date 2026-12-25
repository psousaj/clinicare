// Recepção: a fila de hoje, a chegada do paciente e o caixa do dia (ADR 0019).
import { queryOptions, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { api } from '@/lib/api';
import { keys, useApiMutation } from '@/lib/queries';
import { followupSchema } from '@/lib/schemas';

const queueItemSchema = z.looseObject({
  id: z.string(),
  patient: z.looseObject({ id: z.string(), name: z.string() }),
  startsAt: z.string(),
  professional: z.looseObject({ userId: z.string(), name: z.string() }).nullable(),
  status: z.string(),
  arrivedAt: z.string().nullable(),
  fitIn: z.boolean().optional(),
  // Ausentes para quem não tem `payments`: nunca trate como "nada a receber".
  openBalanceCents: z.number().optional(),
  chargeOnAttendance: z.boolean().optional(),
});
const queueSchema = z.looseObject({ date: z.string(), appointments: z.array(queueItemSchema) });
export type QueueItem = z.output<typeof queueItemSchema>;

const byMethodSchema = z.record(z.string(), z.number());
const cashSchema = z.looseObject({
  date: z.string(),
  /** `own`: só o que a própria pessoa registrou. `clinic`: a clínica inteira. */
  scope: z.enum(['own', 'clinic']),
  byMethod: byMethodSchema,
  totalCents: z.number(),
  byPerson: z.array(z.looseObject({ userId: z.string().nullable(), name: z.string().nullable(), byMethod: byMethodSchema, totalCents: z.number() })).optional(),
});
export type Cash = z.output<typeof cashSchema>;

// A tela fica aberta o dia todo no balcão: relê sozinha, ao voltar para a janela e ao voltar a rede.
const live = { networkMode: 'always', staleTime: 0, refetchInterval: 60_000, refetchOnWindowFocus: 'always', refetchOnReconnect: true } as const;

export const receptionQueueQuery = queryOptions({
  queryKey: [...keys.reception, 'queue'] as const,
  queryFn: () => api('/api/reception/today', { schema: queueSchema, fallbackError: 'Não foi possível carregar a fila de hoje.' }),
  ...live,
});
/** Sem `date`, o dia de hoje pelo relógio da API: a tela aberta vira o dia sozinha. */
export const receptionCashQuery = (date?: string) => queryOptions({
  queryKey: [...keys.reception, 'cash', date ?? 'today'] as const,
  queryFn: () => api(`/api/reception/cash${date ? `?date=${date}` : ''}`, { schema: cashSchema, fallbackError: 'Não foi possível carregar o caixa.' }),
  ...live,
});
/** Cobranças de um paciente. Sob `followups`: receber também relê esta lista. */
export const patientChargesQuery = (patientId: string) => queryOptions({
  queryKey: [...keys.followups, 'patient', patientId] as const,
  queryFn: () => api(`/api/followups?patientId=${encodeURIComponent(patientId)}`, { schema: z.array(followupSchema), fallbackError: 'Não foi possível carregar as cobranças.' }),
  staleTime: 0,
});

const arrivalSchema = z.looseObject({ id: z.string(), status: z.string(), arrivedAt: z.string().nullable() });
const arrivalRefresh = [keys.reception, keys.appointments];
function useArrivalMutation(method: 'POST' | 'DELETE', success: string, fallbackError: string) {
  const client = useQueryClient();
  return useApiMutation({
    // A recusa quer dizer que a fila mudou em outro computador: ela é relida também na falha.
    mutationFn: (id: string) => api(`/api/appointments/${id}/arrival`, { method, schema: arrivalSchema, fallbackError }).catch((error: unknown) => {
      for (const queryKey of arrivalRefresh) void client.invalidateQueries({ queryKey });
      throw error;
    }),
    invalidate: arrivalRefresh,
    success,
  });
}
export const useRegisterArrival = () => useArrivalMutation('POST', 'Chegada registrada.', 'Não foi possível registrar a chegada.');
export const useUndoArrival = () => useArrivalMutation('DELETE', 'Chegada desfeita.', 'Não foi possível desfazer a chegada.');

const awaitsService = ({ status }: QueueItem) => status === 'planned' || status === 'rescheduled';

/** A fila em grupos. A API manda em ordem de horário; quem aguarda fica por ordem de chegada. */
export function groupQueue(appointments: readonly QueueItem[]) {
  const open = appointments.filter(awaitsService);
  return {
    waiting: open.filter(({ arrivedAt }) => arrivedAt).sort((a, b) => a.arrivedAt!.localeCompare(b.arrivedAt!)),
    scheduled: open.filter(({ arrivedAt }) => !arrivedAt),
    attended: appointments.filter(({ status }) => status === 'confirmed'),
    off: appointments.filter((item) => !awaitsService(item) && item.status !== 'confirmed'),
  };
}
