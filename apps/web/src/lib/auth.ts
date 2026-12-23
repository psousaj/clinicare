export const authErrorMessages: Record<string, string> = {
  INVALID_EMAIL_OR_PASSWORD: 'E-mail ou senha inválidos.',
  INVALID_EMAIL: 'Informe um e-mail válido.',
  INVALID_PASSWORD: 'E-mail ou senha inválidos.',
  PASSWORD_TOO_SHORT: 'A senha deve ter pelo menos 8 caracteres.',
  PASSWORD_TOO_LONG: 'A senha é longa demais.',
  USER_ALREADY_EXISTS: 'Não foi possível criar a conta com esses dados.',
  USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL: 'Não foi possível criar a conta com esses dados.',
  VERIFICATION_RESEND_LIMIT: 'Aguarde antes de solicitar outra confirmação.',
  EMAIL_DELIVERY_FAILED: 'Não foi possível enviar o link de confirmação. Tente novamente.',
};

export const linkErrorMessages: Record<string, string> = {
  TOKEN_EXPIRED: 'O link de confirmação expirou. Informe seu e-mail e peça um novo abaixo.',
  INVALID_TOKEN: 'Este link de confirmação não é válido. Informe seu e-mail e peça um novo abaixo.',
};

type AuthErrorBody = { message?: string; error?: string; code?: string } | null;

export async function readAuthError(response: Response): Promise<AuthErrorBody> {
  return response.json().catch(() => null) as Promise<AuthErrorBody>;
}

export function authErrorMessage(body: AuthErrorBody, fallback: string) {
  return (body?.code && authErrorMessages[body.code]) || body?.error || fallback;
}

export async function requestVerificationEmail(email: string) {
  const response = await fetch('/api/auth/send-verification-email', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email }),
  });
  if (!response.ok) throw new Error('Não foi possível reenviar agora. Aguarde e tente novamente.');
}

/** Pede o link de nova senha. A API responde igual com ou sem conta; erro aqui é só de formato, limite ou serviço. */
export async function requestPasswordReset(email: string) {
  const response = await fetch('/api/auth/request-password-reset', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email }),
  });
  if (response.ok) return;
  if (response.status === 400) throw new Error('Informe um e-mail válido.');
  if (response.status === 429) throw new Error('Muitos pedidos seguidos. Aguarde um pouco e tente novamente.');
  throw new Error('Não foi possível enviar o pedido agora. Tente novamente.');
}

/** O link de nova senha não serve mais: vencido, já usado ou incompleto (a API não distingue). */
export class InvalidResetLinkError extends Error {}

export async function resetPassword(token: string, newPassword: string) {
  // O token vai no corpo: em caminho ou query ele acabaria nos logs de acesso.
  const response = await fetch('/api/auth/reset-password', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ newPassword, token }),
  });
  if (response.ok) return;
  const data = await readAuthError(response);
  if (data?.code === 'INVALID_TOKEN' || data?.code === 'USER_NOT_FOUND') throw new InvalidResetLinkError();
  throw new Error(authErrorMessage(data, 'Não foi possível alterar a senha. Tente novamente.'));
}
