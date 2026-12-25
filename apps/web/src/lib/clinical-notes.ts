import { queryOptions } from '@tanstack/react-query';
import { z } from 'zod';
import { api } from './api';
import { keys, useApiMutation } from './queries';

// Evolução clínica e problemas do paciente (ADR 0022). Só quem tem `clinical` consulta. O texto gravado nunca muda:
// retificar cria outra evolução e anular só marca.

/** Limite da API para a evolução, o motivo da anulação e a descrição de um problema. */
export const CLINICAL_TEXT_LIMIT = 20_000;

const personSchema = z.looseObject({ id: z.string(), name: z.string() });
const authorSchema = personSchema.extend({ registration: z.string().nullish() });
const clinicalNoteSchema = z.looseObject({
  id: z.string(),
  attendanceId: z.string().nullable(),
  occurredAt: z.string(),
  content: z.string(),
  author: authorSchema,
  createdAt: z.string(),
  replacesId: z.string().nullable(),
  replacedById: z.string().nullable(),
  voided: z.looseObject({ at: z.string(), by: personSchema, reason: z.string() }).nullable(),
});
export const PROBLEM_KINDS = ['allergy', 'medication', 'problem', 'observation'] as const;
export type ProblemKind = (typeof PROBLEM_KINDS)[number];
const patientProblemSchema = z.looseObject({
  id: z.string(),
  kind: z.enum(PROBLEM_KINDS),
  content: z.string(),
  author: authorSchema,
  createdAt: z.string(),
  resolvedAt: z.string().nullable(),
  resolvedBy: personSchema.nullable(),
});
export type ClinicalNote = z.infer<typeof clinicalNoteSchema>;
export type PatientProblem = z.infer<typeof patientProblemSchema>;

/** Da mais antiga para a mais nova; as retificadas e anuladas vêm junto. */
export const clinicalNotesQuery = (patientId: string) => queryOptions({
  queryKey: [...keys.patients, patientId, 'clinical-notes'] as const,
  queryFn: () => api(`/api/patients/${patientId}/clinical-notes`, { schema: z.array(clinicalNoteSchema), fallbackError: 'Não foi possível carregar a evolução.' }),
});
export const patientProblemsQuery = (patientId: string) => queryOptions({
  queryKey: [...keys.patients, patientId, 'problems'] as const,
  queryFn: () => api(`/api/patients/${patientId}/problems`, { schema: z.array(patientProblemSchema), fallbackError: 'Não foi possível carregar alergias, medicamentos e problemas.' }),
});

/** Outra pessoa retificou ou anulou antes: o diálogo explica e mantém o texto escrito. */
export const NOTE_CHANGED = ['NOTE_ALREADY_REPLACED', 'NOTE_VOIDED'];
export type ClinicalNoteInput = { content: string; occurredAt: string; attendanceId: string | null; replacesId?: string };
export const useCreateClinicalNote = (patientId: string) => useApiMutation({
  mutationFn: (body: ClinicalNoteInput) => api(`/api/patients/${patientId}/clinical-notes`, { method: 'POST', body, schema: clinicalNoteSchema, fallbackError: 'Não foi possível salvar a evolução.' }),
  invalidate: [clinicalNotesQuery(patientId).queryKey],
  success: (_, { replacesId }) => replacesId ? 'Retificação registrada.' : 'Evolução registrada.',
  handledErrors: NOTE_CHANGED,
});
export const useVoidClinicalNote = (patientId: string) => useApiMutation({
  mutationFn: ({ id, reason }: { id: string; reason: string }) => api(`/api/clinical-notes/${id}/void`, { method: 'POST', body: { reason }, schema: clinicalNoteSchema, fallbackError: 'Não foi possível anular a evolução.' }),
  invalidate: [clinicalNotesQuery(patientId).queryKey],
  success: 'Evolução anulada.',
  handledErrors: NOTE_CHANGED,
});
export const useCreatePatientProblem = (patientId: string) => useApiMutation({
  mutationFn: (body: { kind: ProblemKind; content: string }) => api(`/api/patients/${patientId}/problems`, { method: 'POST', body, schema: patientProblemSchema, fallbackError: 'Não foi possível salvar.' }),
  invalidate: [patientProblemsQuery(patientId).queryKey],
  success: 'Registro adicionado.',
});
export const useResolvePatientProblem = (patientId: string) => useApiMutation({
  mutationFn: (id: string) => api(`/api/patient-problems/${id}/resolve`, { method: 'POST', schema: patientProblemSchema, fallbackError: 'Não foi possível marcar como resolvido.' }),
  invalidate: [patientProblemsQuery(patientId).queryKey],
  success: 'Marcado como resolvido.',
});

export const authorName = ({ name }: { name: string }) => name || 'Autor não identificado';
/** O nome e o registro no conselho, como saem no papel. */
export const authorText = (author: ClinicalNote['author']) => [authorName(author), author.registration].filter(Boolean).join(' · ');

/** Mensagem para um texto que a API recusaria, ou `null`. */
export function clinicalTextError(value: string, missing: string): string | null {
  const { length } = value.trim();
  if (!length) return missing;
  return length > CLINICAL_TEXT_LIMIT ? `O texto tem ${length.toLocaleString('pt-BR')} caracteres. O limite é ${CLINICAL_TEXT_LIMIT.toLocaleString('pt-BR')}.` : null;
}
