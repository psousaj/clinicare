export type VerificationEmailPurpose = 'signup' | 'resend' | 'email-change';

type VerificationEmailInput = {
  name: string;
  url: string;
  purpose: VerificationEmailPurpose;
  expiresInHours: number;
};

const colors = {
  background: '#f7f8f5',
  card: '#ffffff',
  border: '#e3eae4',
  ink: '#25312d',
  muted: '#5f6b66',
  primary: '#26785f',
};
const fontStack = "'DM Sans', -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";

const copy = {
  signup: {
    subject: 'Confirme seu e-mail — Clínicare',
    heading: 'Confirme seu e-mail',
    intro: 'Falta só um passo para ativar sua conta na Clínicare.',
    button: 'Confirmar e-mail',
    reason: 'Você recebeu esta mensagem porque este e-mail foi usado para criar uma conta na Clínicare. Se não foi você, ignore: nada será alterado.',
  },
  resend: {
    subject: 'Confirme seu e-mail — Clínicare',
    heading: 'Confirme seu e-mail',
    intro: 'Aqui está o novo link para confirmar seu e-mail na Clínicare.',
    button: 'Confirmar e-mail',
    reason: 'Você recebeu esta mensagem porque pediu um novo link de confirmação. Se não foi você, ignore: nada será alterado.',
  },
  'email-change': {
    subject: 'Confirme seu novo e-mail — Clínicare',
    heading: 'Confirme seu novo e-mail',
    intro: 'Recebemos um pedido para trocar o e-mail de acesso da sua conta na Clínicare para este endereço. O e-mail atual continua valendo até você confirmar.',
    button: 'Confirmar novo e-mail',
    reason: 'Se você não pediu essa troca, ignore esta mensagem: o e-mail de acesso não será alterado.',
  },
} satisfies Record<VerificationEmailPurpose, Record<string, string>>;

export function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!);
}

const honorifics = /^(dr|dra|sr|sra|prof|profa)\.?$/i;
const firstName = (name: string) => {
  const tokens = name.trim().split(/\s+/).filter(Boolean);
  const given = tokens.find((token) => !honorifics.test(token)) ?? tokens[0] ?? '';
  return given.replace(/[.,;:]+$/, '');
};

export function renderVerificationEmail({ name, url, purpose, expiresInHours }: VerificationEmailInput) {
  const text = copy[purpose];
  const greeting = firstName(name) ? `Olá, ${firstName(name)}.` : 'Olá.';
  const expiry = `O link expira em ${expiresInHours} ${expiresInHours === 1 ? 'hora' : 'horas'}.`;
  return renderActionEmail({ ...text, greeting, expiry, url });
}

export function renderPasswordResetEmail({ name, url }: { name: string; url: string }) {
  return renderActionEmail({
    subject: 'Redefinir sua senha — Clínicare',
    heading: 'Redefinir senha',
    greeting: firstName(name) ? `Olá, ${firstName(name)}.` : 'Olá.',
    intro: 'Recebemos um pedido para redefinir a senha da sua conta na Clínicare.',
    expiry: 'O link expira em 1 hora e só pode ser usado uma vez.',
    button: 'Redefinir senha',
    url,
    reason: 'Se você não fez este pedido, ignore esta mensagem: a senha continua a mesma.',
  });
}

const invitationRoles = { admin: 'administração', professional: 'profissional', reception: 'recepção' } as const;

/** Convite de equipe. Não há nome de quem é convidado: a conta pode ainda não existir. */
export function renderInvitationEmail({ clinicName, role, url, expiresInDays }: { clinicName: string; role: keyof typeof invitationRoles; url: string; expiresInDays: number }) {
  // O nome da clínica é texto livre: sem quebras de linha, para não sair do assunto.
  const clinic = clinicName.replace(/\s+/g, ' ').trim();
  return renderActionEmail({
    subject: `Convite para a equipe de ${clinic} — Clínicare`,
    heading: 'Você foi convidado para uma equipe',
    greeting: 'Olá.',
    intro: `A clínica ${clinic} convidou este e-mail para entrar na equipe na Clínicare, com o perfil ${invitationRoles[role]}.`,
    expiry: `O link expira em ${expiresInDays} dias e só pode ser usado uma vez.`,
    button: 'Aceitar convite',
    url,
    reason: 'Se você não esperava este convite, ignore esta mensagem: nenhuma conta será criada.',
  });
}

type ActionEmail = { subject: string; heading: string; greeting: string; intro: string; expiry: string; button: string; url: string; reason: string };

function renderActionEmail(content: ActionEmail) {
  const { greeting, expiry, url, ...text } = content;
  const safeUrl = escapeHtml(url);

  const html = `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<title>${escapeHtml(text.subject)}</title>
</head>
<body style="margin:0;padding:0;background:${colors.background};">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${escapeHtml(text.intro)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${colors.background};">
<tr><td align="center" style="padding:32px 16px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:${colors.card};border:1px solid ${colors.border};border-radius:10px;">
<tr><td style="padding:32px;font-family:${fontStack};color:${colors.ink};">
<p style="margin:0 0 28px;font-size:20px;font-weight:600;line-height:1.2;color:${colors.ink};">clínicare<span style="color:${colors.primary};">.</span></p>
<h1 style="margin:0 0 12px;font-size:22px;font-weight:600;line-height:1.25;color:${colors.ink};">${escapeHtml(text.heading)}</h1>
<p style="margin:0 0 8px;font-size:15px;line-height:1.6;color:${colors.ink};">${escapeHtml(greeting)} ${escapeHtml(text.intro)}</p>
<p style="margin:0 0 24px;font-size:15px;line-height:1.6;color:${colors.ink};">${escapeHtml(expiry)}</p>
<p style="margin:0 0 28px;"><a href="${safeUrl}" style="display:inline-block;padding:12px 24px;background:${colors.primary};border-radius:8px;font-size:15px;font-weight:600;line-height:1.2;color:#ffffff;text-decoration:none;">${escapeHtml(text.button)}</a></p>
<p style="margin:0 0 4px;font-size:13px;line-height:1.5;color:${colors.muted};">Se o botão não funcionar, copie e cole este endereço no navegador:</p>
<p style="margin:0 0 24px;font-size:13px;line-height:1.5;color:${colors.muted};word-break:break-all;">${safeUrl}</p>
<p style="margin:0;padding-top:20px;border-top:1px solid ${colors.border};font-size:13px;line-height:1.5;color:${colors.muted};">${escapeHtml(text.reason)}</p>
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;

  const plain = [
    text.heading,
    '',
    `${greeting} ${text.intro}`,
    expiry,
    '',
    `${text.button}: ${url}`,
    '',
    text.reason,
  ].join('\n');

  return { subject: text.subject, html, text: plain };
}
