import { z } from 'zod';

export class ApiError extends Error {
  /** `body` é a resposta inteira da recusa, para quem precisa de mais que a mensagem (ex.: os candidatos da conversão). */
  constructor(message: string, readonly status: number, readonly code?: string, readonly body?: unknown) {
    super(message);
  }
}
/** Código com que a API recusa (403) uma funcionalidade que a clínica não tem mais (plano ou exceção mudou). */
export const SAAS_CAPABILITY_REQUIRED = 'SAAS_CAPABILITY_REQUIRED';
/** 403 de quem não tem a permissão da operação no próprio papel. */
export const CLINIC_PERMISSION_REQUIRED = 'CLINIC_PERMISSION_REQUIRED';
/** 403 de quem perdeu a entrada na clínica no meio do uso: o plano deixou de incluir equipe ou o vínculo foi desativado. */
const ACCESS_BLOCKED_CODES = ['TEAM_PLAN_REQUIRED', 'CLINIC_MEMBERSHIP_REQUIRED'];

/** 400 dos formulários públicos: caixa não marcada, ou marcada com um texto que a API não conhece. */
export const CONSENT_REQUIRED = 'CONSENT_REQUIRED', CONSENT_VERSION_UNKNOWN = 'CONSENT_VERSION_UNKNOWN';
/** 429 do limite por IP das rotas públicas. */
export const RATE_LIMITED = 'RATE_LIMITED';

// Canais de 403: o ponto central de erros avisa, quem tem o cache ou o roteador decide o que fazer.
function channel() {
  const listeners = new Set<() => void>();
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    // Um ouvinte que lança nunca pode trocar o erro da API que o chamador vai receber.
    notify() {
      for (const listener of [...listeners]) {
        try { listener(); } catch { /* isolado: o ApiError original segue */ }
      }
    },
  };
}
const capabilityRequired = channel(), accessBlocked = channel(), permissionRequired = channel();
export const onSaasCapabilityRequired = capabilityRequired.subscribe;
export const onAccessBlocked = accessBlocked.subscribe;
export const onPermissionRequired = permissionRequired.subscribe;

function notifyForbidden(code: string | undefined) {
  if (code === SAAS_CAPABILITY_REQUIRED) capabilityRequired.notify();
  if (code === CLINIC_PERMISSION_REQUIRED) permissionRequired.notify();
  if (code && ACCESS_BLOCKED_CODES.includes(code)) accessBlocked.notify();
}
/** 409 de qualquer escrita sobre um paciente arquivado (ADR 0025). */
export const PATIENT_ARCHIVED = 'PATIENT_ARCHIVED';
const ARCHIVED_MESSAGE = 'Nada foi salvo: este paciente está arquivado e a ficha está só para leitura. Para alterar, um administrador precisa reativar o cadastro.';
const PERMISSION_MESSAGE = 'Seu perfil de acesso não permite esta operação. Se precisar dela, fale com um administrador da clínica.';
function withIds(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withIds);
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    const entries = Object.entries(value).map(([key, item]) => [key, withIds(item)] as const);
    const record = Object.fromEntries(entries);
    if (typeof record._id === 'string' && record.id === undefined) record.id = record._id;
    if (record.id === undefined && typeof record._id === 'object' && record._id && 'id' in record._id) record.id = record._id.id;
    if (record.id === undefined && typeof record._id === 'object' && record._id && '$oid' in record._id) record.id = record._id.$oid;
    return record;
  }
  return value;
}
// Um `Blob` vai como está (logo e foto: o corpo é o próprio arquivo); o resto, como JSON.
function requestBody(body: unknown): Pick<RequestInit, 'headers' | 'body'> {
  if (body === undefined) return {};
  return body instanceof Blob ? { headers: { 'content-type': body.type }, body } : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
}
export const NO_CONNECTION = 'Sem conexão com o servidor. Confira a internet e tente de novo.';
/** `fetch` que, sem resposta nenhuma, falha com um texto que a pessoa entende (e não com "Failed to fetch"). */
export const fetchOrExplain = (input: string, init?: RequestInit) => fetch(input, init).catch(() => { throw new Error(NO_CONNECTION); });
type RequestOptions<S extends z.ZodType> = { method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'; body?: unknown; schema: S; fallbackError?: string; keepalive?: boolean; signal?: AbortSignal };
export async function api<S extends z.ZodType>(path: string, { method = 'GET', body, schema, fallbackError = 'Não foi possível concluir.', keepalive, signal }: RequestOptions<S>): Promise<z.output<S>> {
  const response = await fetchOrExplain(path, { method, credentials: 'include', ...requestBody(body), ...(keepalive && { keepalive }), ...(signal && { signal }) });
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const failure = data as { error?: string; code?: string } | null;
    if (response.status === 403) notifyForbidden(failure?.code);
    const message = failure?.code === CLINIC_PERMISSION_REQUIRED ? PERMISSION_MESSAGE : failure?.code === PATIENT_ARCHIVED ? ARCHIVED_MESSAGE : failure?.error ?? fallbackError;
    throw new ApiError(message, response.status, failure?.code, failure);
  }
  const parsed = schema.safeParse(withIds(data));
  if (!parsed.success) throw new ApiError('Resposta inesperada do servidor.', response.status);
  return parsed.data;
}
