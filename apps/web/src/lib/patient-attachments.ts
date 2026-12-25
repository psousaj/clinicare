import { queryOptions } from '@tanstack/react-query';
import { z } from 'zod';
import { api, ApiError, NO_CONNECTION } from './api';
import { keys, useApiMutation } from './queries';

// Anexos e exames do paciente (spec 2.1 F). Só quem tem `clinical` consulta; só enviar exige `patient.attachments`.

export const ATTACHMENT_CATEGORIES = { exam: 'Exame', document: 'Documento', prescription: 'Receita', other: 'Outro' } as const;
export type AttachmentCategory = keyof typeof ATTACHMENT_CATEGORIES;
export const ATTACHMENT_LIMITS = { bytes: 20_000_000, title: 200, fileName: 255, reason: 2_000 };

const personSchema = z.looseObject({ id: z.string(), name: z.string() });
const attachmentSchema = z.looseObject({
  id: z.string(),
  attendanceId: z.string().nullable(),
  title: z.string(),
  category: z.enum(Object.keys(ATTACHMENT_CATEGORIES) as [AttachmentCategory, ...AttachmentCategory[]]),
  documentDate: z.string().nullable(),
  contentType: z.string(),
  size: z.number(),
  uploadedBy: personSchema,
  createdAt: z.string(),
  deleted: z.looseObject({ at: z.string(), by: personSchema, reason: z.string() }).nullable(),
});
export type Attachment = z.infer<typeof attachmentSchema>;

/** Do mais novo ao mais antigo; os excluídos vêm junto. */
export const attachmentsQuery = (patientId: string) => queryOptions({
  queryKey: [...keys.patients, patientId, 'attachments'] as const,
  queryFn: () => api(`/api/patients/${patientId}/attachments`, { schema: z.array(attachmentSchema), fallbackError: 'Não foi possível carregar os anexos.' }),
});

/** Endereço temporário do arquivo: pedido a cada abertura e nunca guardado. */
export const attachmentUrl = async (id: string) =>
  (await api(`/api/patient-attachments/${id}/file`, { schema: z.looseObject({ url: z.url() }), fallbackError: 'Não foi possível abrir o arquivo.' })).url;

/** 409: outra pessoa excluiu antes. O diálogo explica. */
export const ATTACHMENT_DELETED = 'ATTACHMENT_DELETED';
export const useDeleteAttachment = (patientId: string) => useApiMutation({
  mutationFn: ({ id, reason }: { id: string; reason: string }) => api(`/api/patient-attachments/${id}`, { method: 'DELETE', body: { reason }, schema: attachmentSchema, fallbackError: 'Não foi possível excluir o anexo.' }),
  invalidate: [attachmentsQuery(patientId).queryKey],
  success: 'Anexo excluído.',
  handledErrors: [ATTACHMENT_DELETED],
});

// Arquivo

const TYPES: Record<string, string> = { pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
export const ATTACHMENT_ACCEPT = [...new Set(Object.values(TYPES))].join(',');

/** O tipo que a API aceita. Alguns aparelhos entregam o arquivo sem tipo: aí vale a extensão. */
const contentTypeOf = (file: File) => file.type ? Object.values(TYPES).find((type) => type === file.type) : TYPES[file.name.split('.').at(-1)!.toLowerCase()];

export function fileProblem(file: File): string | null {
  if (!contentTypeOf(file)) return 'Este arquivo não serve. Escolha um PDF ou uma imagem JPEG, PNG ou WebP.';
  if (file.size === 0) return 'Este arquivo está vazio. Escolha outro.';
  return file.size > ATTACHMENT_LIMITS.bytes ? `Este arquivo tem ${fileSize(file.size)}. O limite é ${fileSize(ATTACHMENT_LIMITS.bytes)}.` : null;
}

/** Arredonda para cima: um arquivo acima do limite nunca aparece com o tamanho do limite. */
export const fileSize = (bytes: number) => bytes < 1_000_000
  ? `${Math.ceil(bytes / 1_000)} KB`
  : `${(Math.ceil(bytes / 100_000) / 10).toLocaleString('pt-BR')} MB`;

/** O nome do arquivo sem a extensão, como título para a pessoa ajustar. */
export const suggestedTitle = (fileName: string) => fileName.replace(/\.[^.]+$/, '').replace(/[_\s]+/g, ' ').trim().slice(0, ATTACHMENT_LIMITS.title);

// Envio

export type AttachmentDetails = { title: string; category: AttachmentCategory; documentDate: string | null; attendanceId: string | null };
type Attempt = { file: File; details: AttachmentDetails; signal: AbortSignal; onProgress: (fraction: number) => void; onSaving: () => void };

/** `XMLHttpRequest`, e não `fetch`, que não informa quanto já foi enviado. */
function putFile(url: string, contentType: string, { file, signal, onProgress }: Attempt) {
  return new Promise<void>((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open('PUT', url);
    request.setRequestHeader('content-type', contentType);
    request.upload.onprogress = (event) => { if (event.lengthComputable) onProgress(event.loaded / event.total); };
    request.onload = () => { if (request.status >= 200 && request.status < 300) resolve(); else reject(new Error('O armazenamento não recebeu o arquivo. Tente de novo.')); };
    request.onerror = () => reject(new Error(NO_CONNECTION));
    request.onabort = () => reject(signal.reason);
    signal.addEventListener('abort', () => request.abort(), { once: true });
    request.send(file);
  });
}

/**
 * Envio de um anexo, que lembra o arquivo já entregue ao storage: repetir depois de uma falha ao salvar não o envia de
 * novo. A API responde o mesmo código para um campo errado e para um envio que não vale mais; se a recusa se repete com
 * os mesmos dados, o problema é o envio, e o arquivo vai outra vez. Devolve `repeated` quando a tentativa anterior já
 * tinha salvado e só a resposta se perdeu.
 */
export function createAttachmentUpload(patientId: string) {
  const base = `/api/patients/${patientId}/attachments`;
  let sent: { file: File; token: string; refused?: string } | null = null;

  async function save({ file, details }: Attempt) {
    const { token } = sent!, content = JSON.stringify(details);
    try {
      await api(base, { method: 'POST', body: { ...details, uploadToken: token, fileName: file.name.slice(-ATTACHMENT_LIMITS.fileName) }, schema: attachmentSchema, fallbackError: 'Não foi possível salvar o anexo.' });
      return { repeated: false };
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      if (error.code === 'ATTACHMENT_UPLOAD_USED') return { repeated: true };
      if (error.code === 'ATTACHMENT_INVALID') {
        if (sent!.refused === content) sent = null;
        else sent!.refused = content;
      }
      throw error;
    }
  }

  return async (attempt: Attempt): Promise<{ repeated: boolean }> => {
    if (sent?.file !== attempt.file) sent = null;
    if (sent) {
      attempt.onSaving();
      try {
        return await save(attempt);
      } catch (error) {
        if (sent) throw error;
      }
    }
    const { file, signal } = attempt, contentType = contentTypeOf(file)!;
    attempt.onProgress(0);
    const { uploadUrl, uploadToken } = await api(`${base}/presign`, { method: 'POST', body: { contentType, size: file.size }, schema: z.looseObject({ uploadUrl: z.string(), uploadToken: z.string() }), fallbackError: 'Não foi possível preparar o envio.' });
    signal.throwIfAborted();
    await putFile(uploadUrl, contentType, attempt);
    signal.throwIfAborted();
    sent = { file, token: uploadToken };
    attempt.onSaving();
    return save(attempt);
  };
}
