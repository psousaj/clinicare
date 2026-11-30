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
