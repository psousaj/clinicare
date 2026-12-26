/**
 * Cliente do WuzAPI 1.1.2 (ADR 0028). Nada daqui vai para log: pedidos e respostas levam token, número, JID, QR e o
 * texto da mensagem, e o erro guarda só o tipo da falha.
 */

export type WuzapiConfig = { url: string; adminToken: string };
export type WuzapiReason = 'unreachable' | 'timeout' | 'unauthorized' | 'not_found' | 'rejected';

export class WuzapiError extends Error {
  /** `ambiguous`: o pedido pode ter sido atendido, mesmo sem a resposta. */
  constructor(readonly reason: WuzapiReason, readonly ambiguous = false) {
    super(`WuzAPI: ${reason}`);
    this.name = 'WuzapiError';
  }
}

/** Mutáveis só para os testes. O envio espera mais: o WuzAPI aguarda a confirmação do servidor do WhatsApp. */
export const WUZAPI_TIMEOUTS = { read: 5_000, slow: 20_000, send: 45_000 };

/** Sem as duas variáveis o recurso está "não configurado". */
export function wuzapiConfig(env: Record<string, string | undefined> = process.env): WuzapiConfig | null {
  const url = env.WHATSAPP_API_URL?.trim().replace(/\/+$/, ''), adminToken = env.WHATSAPP_ADMIN_TOKEN?.trim();
  return url && adminToken ? { url, adminToken } : null;
}

/** A conexão nem abriu: o pedido com certeza não chegou. */
const NEVER_SENT = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'ConnectionRefused', 'FailedToOpenSocket']);
/** Falhas que o WuzAPI devolve quando a mensagem pode ter saído. */
const MAYBE_SENT = /timed out|timeout|deadline|disconnected before|EOF/i;

type Request = { method?: 'GET' | 'POST' | 'DELETE'; headers: Record<string, string>; body?: unknown; timeoutMs?: number };

async function call(config: WuzapiConfig, path: string, { method = 'GET', headers, body, timeoutMs = WUZAPI_TIMEOUTS.read }: Request): Promise<Record<string, unknown>> {
  let response: Response;
  let payload: { data?: unknown; error?: unknown } | null;
  try {
    response = await fetch(`${config.url}${path}`, {
      method,
      headers: { ...headers, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(timeoutMs),
      redirect: 'error',
    });
    payload = await response.json().catch(() => null) as typeof payload;
  } catch (error) {
    const { name, code, cause } = error as { name?: string; code?: unknown; cause?: { code?: unknown } };
    if (NEVER_SENT.has(String(cause?.code ?? code))) throw new WuzapiError('unreachable');
    throw new WuzapiError(name === 'TimeoutError' ? 'timeout' : 'unreachable', true);
  }
  if (response.ok) return (payload?.data ?? {}) as Record<string, unknown>;
  if (response.status === 401) throw new WuzapiError('unauthorized');
  if (response.status === 404) throw new WuzapiError('not_found');
  if ([408, 502, 503, 504].includes(response.status)) throw new WuzapiError('unreachable', true);
  if (MAYBE_SENT.test(String(payload?.error ?? ''))) throw new WuzapiError('timeout', true);
  throw new WuzapiError('rejected');
}

const admin = (config: WuzapiConfig) => ({ authorization: config.adminToken });
const session = (token: string) => ({ token });

/** Sem webhook, sem eventos e sem histórico: o WuzAPI não guarda conversa nenhuma. */
export async function createInstance(config: WuzapiConfig, name: string, token: string) {
  const data = await call(config, '/admin/users', { method: 'POST', headers: admin(config), body: { name, token, webhook: '', events: '', history: 0, days_to_sync_history: 0 } });
  if (typeof data.id !== 'string' || !data.id) throw new WuzapiError('rejected');
  return data.id;
}

/** Apaga a instância, a sessão e as credenciais. Instância que já não existe conta como apagada. */
export async function deleteInstance(config: WuzapiConfig, instanceId: string) {
  try {
    await call(config, `/admin/users/${encodeURIComponent(instanceId)}/full`, { method: 'DELETE', headers: admin(config), timeoutMs: WUZAPI_TIMEOUTS.slow });
  } catch (error) {
    if (!(error instanceof WuzapiError && error.reason === 'not_found')) throw error;
  }
}

export async function connectSession(config: WuzapiConfig, token: string) {
  await call(config, '/session/connect', { method: 'POST', headers: session(token), body: { Subscribe: [], Immediate: true } });
}

export async function sessionStatus(config: WuzapiConfig, token: string) {
  const data = await call(config, '/session/status', { headers: session(token) });
  return { connected: data.connected === true, loggedIn: data.loggedIn === true, passkeyPending: data.passkeyPending === true, jid: typeof data.jid === 'string' ? data.jid : '' };
}

/** `data:image/png;base64,…`, ou `null` enquanto o QR não está pronto. */
export async function sessionQr(config: WuzapiConfig, token: string) {
  const { QRCode } = await call(config, '/session/qr', { headers: session(token) });
  return typeof QRCode === 'string' && QRCode.startsWith('data:image/png;base64,') ? QRCode : null;
}

export async function logoutSession(config: WuzapiConfig, token: string) {
  await call(config, '/session/logout', { method: 'POST', headers: session(token), timeoutMs: WUZAPI_TIMEOUTS.slow });
}

/** Um celular com e sem o nono dígito: contas antigas ainda respondem só pela forma curta. */
const brazilianForms = (phone: string) => (/^55\d{2}9[6-9]\d{7}$/.test(phone) ? [phone, phone.slice(0, 4) + phone.slice(5)] : [phone]);

/** O destinatário que o WhatsApp reconhece para o número (`55DDNNNNNNNNN`), ou `null` se ele não tem conta. */
export async function findRecipient(config: WuzapiConfig, token: string, phone: string) {
  const forms = brazilianForms(phone);
  const { Users } = await call(config, '/user/check', { method: 'POST', headers: session(token), body: { Phone: forms.map((form) => `+${form}`) }, timeoutMs: WUZAPI_TIMEOUTS.slow });
  // Sem a lista não houve resposta; `null` é a lista vazia do WuzAPI.
  if (Users !== null && !Array.isArray(Users)) throw new WuzapiError('rejected');
  const found = ((Users ?? []) as Array<{ IsInWhatsapp?: unknown; JID?: unknown }>)
    .filter((user) => user.IsInWhatsapp === true).map((user) => String(user.JID));
  // A forma do cadastro, depois a outra e, por último, o identificador que o WhatsApp dá no lugar do número.
  return forms.map((form) => `${form}@s.whatsapp.net`).find((jid) => found.includes(jid))
    ?? found.find((jid) => /@(s\.whatsapp\.net|lid)$/.test(jid)) ?? null;
}

export async function sendText(config: WuzapiConfig, token: string, recipient: string, text: string) {
  await call(config, '/chat/send/text', { method: 'POST', headers: session(token), body: { Phone: recipient, Body: text }, timeoutMs: WUZAPI_TIMEOUTS.send });
}
