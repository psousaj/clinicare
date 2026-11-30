import { describe, expect, it } from 'bun:test';
import { renderVerificationEmail } from './email-templates';

const url = 'https://app.example.test/api/auth/verify-email?token=abc&callbackURL=%2Flogin';

describe('verification email template', () => {
  it('renders Portuguese signup copy with the confirmation link as the primary action', () => {
    const message = renderVerificationEmail({ name: 'Ana Souza', url, purpose: 'signup', expiresInHours: 24 });
    expect(message.subject).toBe('Confirme seu e-mail — Clínicare');
    expect(message.html).toContain('lang="pt-BR"');
    expect(message.html).toContain('Olá, Ana.');
    expect(message.html).toContain('O link expira em 24 horas.');
    expect(message.html).toContain('href="https://app.example.test/api/auth/verify-email?token=abc&amp;callbackURL=%2Flogin"');
    expect(message.text).toContain(`Confirmar e-mail: ${url}`);
  });

  it('explains that the current address stays valid until an email change is confirmed', () => {
    const message = renderVerificationEmail({ name: 'Ana', url, purpose: 'email-change', expiresInHours: 24 });
    expect(message.subject).toBe('Confirme seu novo e-mail — Clínicare');
    expect(message.html).toContain('O e-mail atual continua valendo até você confirmar.');
    expect(message.html).toContain('Confirmar novo e-mail');
  });

  it('skips honorifics so the greeting never ends with a doubled period', () => {
    const message = renderVerificationEmail({ name: 'Dra. Paula Souza', url, purpose: 'signup', expiresInHours: 24 });
    expect(message.html).toContain('Olá, Paula.');
    expect(message.html).not.toContain('..');
  });

  it('escapes user-controlled names', () => {
    const message = renderVerificationEmail({ name: '<script>alert(1)</script>', url, purpose: 'resend', expiresInHours: 1 });
    expect(message.html).not.toContain('<script>');
    expect(message.html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(message.html).toContain('O link expira em 1 hora.');
  });
});
