import { useQuery } from '@tanstack/react-query';
import { usePermissions } from '@/lib/permissions';
import { followupsQuery, patientHistoryQuery, patientQuery } from '@/lib/queries';
import type { Patient, PatientHistory } from '@/lib/schemas';

/** Diálogos da ficha. Ficam na página, e não na aba, para sobreviverem à troca de aba. */
export type PatientDialog = 'appointment' | 'register' | 'standalone' | 'followup' | 'edit' | 'export';

/** O que toda aba recebe. O resto ela mesma consulta: as consultas são compartilhadas pelo cache. */
export type PatientTabProps = { patientId: string; patient: Patient; openDialog: (dialog: PatientDialog) => void };

export type AttendanceEntry = PatientHistory['events'][number];

/**
 * Cadastro e histórico. O histórico é dado clínico (403 para a recepção), que recebe só o cadastro, por outra rota e sem
 * as observações: para ela `history` é sempre `undefined` e nada é pedido.
 */
export function usePatientRecord(patientId: string) {
  const canSeeClinical = usePermissions().can('clinical');
  const history = useQuery({ ...patientHistoryQuery(patientId), enabled: canSeeClinical });
  const record = useQuery({ ...patientQuery(patientId), enabled: !canSeeClinical });
  return { query: canSeeClinical ? history : record, patient: canSeeClinical ? history.data?.patient : record.data, history: history.data };
}

/** Acompanhamentos e cobranças de avulso deste paciente. */
export function usePatientFollowups(patientId: string) {
  const query = useQuery(followupsQuery);
  return { query, followups: (query.data ?? []).filter((followup) => followup.patientId === patientId) };
}

export const attendancesOf = (history: PatientHistory | undefined): AttendanceEntry[] => (history?.events ?? []).filter((entry) => entry.type === 'attendance' && entry.details?.id);
export const isCancelled = (entry: AttendanceEntry) => entry.details?.status === 'cancelled';
export const isStandalone = (entry: AttendanceEntry) => entry.details?.standalone === true;
/** O título do evento sem a situação, que a tela mostra à parte. */
export const procedureOf = (entry: AttendanceEntry) => entry.title.replace(/ (realizado|cancelado)$/, '');
