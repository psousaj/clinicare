import { createFileRoute, Link } from '@tanstack/react-router';
import { FormEvent, useState } from 'react';
import { AuthField, AuthShell, PasswordField } from '@/components/auth/AuthShell';
import { SignUpTerms } from '@/components/LegalPage';
import { Button } from '@/components/ui/button';
import { authErrorMessage, readAuthError, requestVerificationEmail } from '@/lib/auth';

export const Route = createFileRoute('/cadastro')({ component: SignUpPage });

function SignUpPage() {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [resentTo, setResentTo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const response = await fetch('/api/auth/sign-up/email', {
        method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name, email, password }),
      });
      if (!response.ok) throw new Error(authErrorMessage(await readAuthError(response), 'Não foi possível criar a conta.'));
      setSentTo(email.trim());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Não foi possível criar a conta.');
    } finally {
      setSubmitting(false);
    }
  }

  async function resend() {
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

  if (sentTo) {
    return (
      <AuthShell
        step="Etapa 1 de 2 · Sua conta"
        title="Confira seu e-mail"
        headline="Falta pouco: confirme o e-mail e cadastre sua clínica."
        footer={<>Digitou o e-mail errado? <button type="button" className="cursor-pointer border-0 bg-transparent p-0 font-medium text-primary underline-offset-4 hover:underline" onClick={() => { setSentTo(null); setResentTo(null); setError(null); }}>Voltar e corrigir</button></>}
      >
        <div className="grid gap-5">
          <p role="status" className="m-0 text-[15px] leading-relaxed text-foreground">Enviamos um link para <strong>{sentTo}</strong>. Abra-o para confirmar o e-mail e continuar o cadastro da clínica.</p>
          {resentTo && <p role="status" className="m-0 rounded-lg bg-accent px-3 py-2.5 text-sm text-accent-foreground">Enviamos um novo link para {resentTo}. Ele expira em 24 horas.</p>}
          {error && <p role="alert" className="m-0 text-sm text-destructive">{error}</p>}
          <Button type="button" variant="outline" size="lg" className="h-11 w-full" disabled={submitting} onClick={resend}>Reenviar confirmação</Button>
        </div>
      </AuthShell>
    );
  }

  return (
    <AuthShell
      step="Etapa 1 de 2 · Sua conta"
      title="Crie sua conta"
      description="Depois de confirmar o e-mail, você cadastra os dados da clínica e começa no plano Free."
      headline="Pacientes, agenda e contratos da sua clínica, num só lugar."
      footer={<>Já tem conta? <Link to="/login" className="font-medium text-primary underline-offset-4 hover:underline">Entrar</Link></>}
    >
      <form onSubmit={submit} className="grid gap-5">
        <AuthField label="Nome" id="signup-name" value={name} onChange={(event) => setName(event.target.value)} required autoComplete="name" />
        <AuthField label="E-mail" id="signup-email" type="email" value={email} onChange={(event) => setEmail(event.target.value)} required autoComplete="email" />
        <PasswordField id="signup-password" hint="Pelo menos 8 caracteres." value={password} onChange={(event) => setPassword(event.target.value)} required minLength={8} autoComplete="new-password" />
        {error && <p role="alert" className="m-0 text-sm text-destructive">{error}</p>}
        <SignUpTerms />
        <Button type="submit" size="lg" className="h-11 w-full" disabled={submitting}>{submitting ? 'Aguarde…' : 'Criar conta'}</Button>
      </form>
    </AuthShell>
  );
}
