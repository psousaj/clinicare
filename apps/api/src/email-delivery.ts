import { logger } from './logger';

/** Endereço de uma página do app, usado nos links enviados por e-mail ou copiados. */
export const appUrl = (path: string) => new URL(path, process.env.PUBLIC_APP_URL || process.env.BETTER_AUTH_URL || 'http://localhost:3000');

/**
 * Envia pelo Resend e devolve `false` quando o e-mail não saiu. Nenhum log leva endereço, assunto ou link.
 */
export async function deliverEmail(kind: 'invitation' | 'password_reset', to: string, message: { subject: string; html: string; text: string }) {
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.EMAIL_FROM;
  if (!apiKey || !from) {
    logger.error(`email.${kind}.configuration_missing`);
    return false;
  }
  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({ from, to, subject: message.subject, html: message.html, text: message.text }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) logger.error(`email.${kind}.delivery_failed`, { provider: 'resend', status: response.status });
    return response.ok;
  } catch (error) {
    logger.error(`email.${kind}.delivery_failed`, { provider: 'resend', errorName: error instanceof Error ? error.name : 'UnknownError' });
    return false;
  }
}
