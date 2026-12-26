import { createFileRoute, Link, useNavigate } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import { FormEvent, useState } from 'react';
import { AuthField, AuthShell, PasswordField } from '@/components/auth/AuthShell';
import { Button } from '@/components/ui/button';
import { takeInvitationFor } from '@/lib/pendingInvitation';
import { authErrorMessage, linkErrorMessages, readAuthError, requestVerificationEmail } from '@/lib/auth';

export const Route = createFileRoute('/login')({ component: LoginPage });

function LoginPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const searchParams = new URLSearchParams(window.location.search);
  const emailWasVerified = searchParams.get('verified') === '1';
  const linkError = linkErrorMessages[searchParams.get('error') ?? ''] ?? null;
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmationPending, setConfirmationPending] = useState(false);
  const [resentTo, setResentTo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(linkError);
  const [submitting, setSubmitting] = useState(false);
  const canResend = confirmationPending || linkError !== null;

  async function submit(event: FormEvent) {
    event.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const response = await fetch('/api/auth/sign-in/email', {
        method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });
      if (!response.ok) {
        const data = await readAuthError(response);
        if (data?.code === 'EMAIL_NOT_VERIFIED' || data?.message?.includes('verify')) {
          setConfirmationPending(true);
          return;
        }
        throw new Error(authErrorMessage(data, 'E-mail ou senha inválidos.'));
      }
      // Outra pessoa pode ter usado esta aba e perdido a sessão sem sair: nada dela pode sobrar em memória.
      queryClient.clear();
      const invitation = takeInvitationFor(email);
      if (invitation) {
        await navigate({ to: '/convite/$token', params: { token: invitation }, replace: true });
        return;
      }
      const stateResponse = await fetch('/api/account/state', { credentials: 'include' });
      const state = stateResponse.ok ? await stateResponse.json() as { kind?: string } : null;
      await navigate({ to: state?.kind === 'onboarding' ? '/onboarding' : '/' });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Não foi possível entrar.');
    } finally {
      setSubmitting(false);
    }
  }

  async function resend() {
    if (!email.trim()) {
      setError('Informe seu e-mail para receber um novo link.');
      return;
    }
    setSubmitting(true);
    setError(null);
    setResentTo(null);
    try {
      await requestVerificationEmail(email.trim());
      setResentTo(email.trim());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Não foi possível reenviar o e-mail.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <AuthShell
      title="Entrar na sua clínica"
      description="Use o e-mail e a senha da sua conta."
      headline="Sua agenda, seus pacientes e seus contratos, onde você deixou."
      footer={<>Ainda não tem conta? <Link to="/cadastro" className="font-medium text-primary underline-offset-4 hover:underline">Criar conta grátis</Link></>}
    >
      <form onSubmit={submit} className="grid gap-5">
        {emailWasVerified && !linkError && <p role="status" className="m-0 rounded-lg bg-accent px-3 py-2.5 text-sm text-accent-foreground">E-mail confirmado. Entre para continuar.</p>}
        <AuthField label="E-mail" id="login-email" type="email" value={email} onChange={(event) => setEmail(event.target.value)} required autoComplete="email" />
        <PasswordField id="login-password" value={password} onChange={(event) => setPassword(event.target.value)} required autoComplete="current-password" />
        <Link to="/esqueci-senha" className="-mt-2 justify-self-start text-sm font-medium text-primary underline-offset-4 hover:underline">Esqueci minha senha</Link>
        {confirmationPending && <p role="status" className="m-0 rounded-lg bg-accent px-3 py-2.5 text-sm text-accent-foreground">Confira sua caixa de entrada para confirmar o e-mail. Você pode pedir um novo link abaixo.</p>}
        {resentTo && <p role="status" className="m-0 rounded-lg bg-accent px-3 py-2.5 text-sm text-accent-foreground">Enviamos um novo link para {resentTo}. Ele expira em 24 horas.</p>}
        {error && <p role="alert" className="m-0 text-sm text-destructive">{error}</p>}
        <div className="grid gap-3">
          <Button type="submit" size="lg" className="h-11 w-full" disabled={submitting}>{submitting ? 'Aguarde…' : 'Entrar'}</Button>
          {canResend && <Button type="button" variant="outline" size="lg" className="h-11 w-full" disabled={submitting} onClick={resend}>Reenviar confirmação</Button>}
        </div>
      </form>
    </AuthShell>
  );
}
