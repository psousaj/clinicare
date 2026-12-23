import { and, eq } from 'drizzle-orm';
import { authUsers, getDatabase, tenants, userTenantMemberships } from '@clinicare/db';
import { escapeHtml } from '@clinicare/api/src/email-templates';

export type PlanEmailMessage = { to: string; subject: string; html: string; text: string };
/** Entrega de e-mail; devolve false quando o envio não está configurado. Lança em falha de entrega. */
export type Mailer = (message: PlanEmailMessage) => Promise<boolean>;
/** Resultado mostrado ao operador: o plano já está ativo mesmo quando o aviso não sai. */
export type PlanEmailOutcome = 'sent' | 'not_configured' | 'failed' | 'no_recipient' | 'clinic_blocked';

const planNames: Record<string, string> = { standard: 'Standard', pro: 'Pró' };
const colors = { background: '#f7f8f5', card: '#ffffff', border: '#e3eae4', ink: '#25312d', muted: '#5f6b66', primary: '#26785f' };
const fontStack = "'DM Sans', -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";

function appUrl(env: Record<string, string | undefined>) {
  try {
    const url = new URL(env.PUBLIC_APP_URL ?? '');
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : null;
  } catch {
    return null;
  }
}

export function renderPlanActiveEmail({ name, clinicName, planId, url }: { name: string; clinicName: string; planId: string; url: string | null }) {
  const plan = planNames[planId] ?? planId;
  const subject = `Seu plano ${plan} está ativo — Clínicare`;
  const heading = `Plano ${plan} ativo`;
  const first = name.trim().split(/\s+/)[0] ?? '';
  const intro = `${first ? `Olá, ${first}.` : 'Olá.'} O plano ${plan} da clínica ${clinicName} já está ativo e as funções dele estão liberadas na sua conta.`;
  const reason = 'Você recebeu esta mensagem porque é administrador desta clínica na Clínicare. Se tiver dúvida sobre o plano, responda a este e-mail.';
  const button = url ? `<p style="margin:0 0 28px;"><a href="${escapeHtml(url)}" style="display:inline-block;padding:12px 24px;background:${colors.primary};border-radius:8px;font-size:15px;font-weight:600;line-height:1.2;color:#ffffff;text-decoration:none;">Abrir a Clínicare</a></p>` : '';
  const html = `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<title>${escapeHtml(subject)}</title>
</head>
<body style="margin:0;padding:0;background:${colors.background};">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${colors.background};">
<tr><td align="center" style="padding:32px 16px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:${colors.card};border:1px solid ${colors.border};border-radius:10px;">
<tr><td style="padding:32px;font-family:${fontStack};color:${colors.ink};">
<p style="margin:0 0 28px;font-size:20px;font-weight:600;line-height:1.2;color:${colors.ink};">clínicare<span style="color:${colors.primary};">.</span></p>
<h1 style="margin:0 0 12px;font-size:22px;font-weight:600;line-height:1.25;color:${colors.ink};">${escapeHtml(heading)}</h1>
<p style="margin:0 0 24px;font-size:15px;line-height:1.6;color:${colors.ink};">${escapeHtml(intro)}</p>
${button}
<p style="margin:0;padding-top:20px;border-top:1px solid ${colors.border};font-size:13px;line-height:1.5;color:${colors.muted};">${escapeHtml(reason)}</p>
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;
  const text = [heading, '', intro, ...(url ? ['', `Abrir a Clínicare: ${url}`] : []), '', reason].join('\n');
  return { subject, html, text };
}

/** Envio pelo Resend, com as mesmas variáveis do app comercial (RESEND_API_KEY e EMAIL_FROM). */
export function createResendMailer(env: Record<string, string | undefined> = process.env): Mailer {
  return async (message) => {
    const apiKey = env.RESEND_API_KEY;
    const from = env.EMAIL_FROM;
    if (!apiKey || !from) return false;
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({ from, to: message.to, subject: message.subject, html: message.html, text: message.text }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error(`Resend email delivery failed (${response.status}).`);
    return true;
  };
}

/**
 * Avisa os administradores da clínica, com e-mail confirmado, de que o plano pago está ativo.
 * Clínica bloqueada não recebe: ninguém ali consegue entrar para usar o plano.
 * Roda depois de a mudança comercial estar gravada: falha de e-mail nunca desfaz a ativação.
 */
export async function notifyPlanActive(mailer: Mailer, input: { tenantId: string; planId: string }, env: Record<string, string | undefined> = process.env): Promise<PlanEmailOutcome> {
  try {
    const db = getDatabase();
    const [clinic] = await db.select({ name: tenants.name, active: tenants.active }).from(tenants).where(eq(tenants.id, input.tenantId));
    if (clinic && !clinic.active) return 'clinic_blocked';
    const recipients = await db.select({ name: authUsers.name, email: authUsers.email })
      .from(userTenantMemberships).innerJoin(authUsers, eq(authUsers.id, userTenantMemberships.userId))
      .where(and(eq(userTenantMemberships.tenantId, input.tenantId), eq(userTenantMemberships.role, 'admin'), eq(userTenantMemberships.active, true), eq(authUsers.emailVerified, true)));
    if (!clinic || recipients.length === 0) return 'no_recipient';
    const url = appUrl(env);
    const results = await Promise.allSettled(recipients.map((recipient) =>
      mailer({ to: recipient.email, ...renderPlanActiveEmail({ name: recipient.name, clinicName: clinic.name, planId: input.planId, url }) })));
    const rejected = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected');
    if (rejected.length) {
      console.error('[clinicare-admin] falha ao enviar o aviso de plano ativo', {
        tenantId: input.tenantId, failed: rejected.length, recipients: recipients.length,
        reason: rejected[0]!.reason instanceof Error ? rejected[0]!.reason.message.slice(0, 200) : 'UnknownError',
      });
    }
    if (results.some((result) => result.status === 'fulfilled' && result.value)) return 'sent';
    return rejected.length ? 'failed' : 'not_configured';
  } catch (error) {
    console.error('[clinicare-admin] falha ao preparar o aviso de plano ativo', error instanceof Error ? error.name : 'UnknownError');
    return 'failed';
  }
}
