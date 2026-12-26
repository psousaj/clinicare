import { createFileRoute, Link } from '@tanstack/react-router';
import { useState, type FormEvent } from 'react';
import { AuthField, AuthShell } from '@/components/auth/AuthShell';
import { Button } from '@/components/ui/button';
import { requestPasswordReset } from '@/lib/auth';
import { readPendingInvitation } from '@/lib/pendingInvitation';
import { usePrivateLinkPage } from '@/lib/privateLink';

export const Route = createFileRoute('/esqueci-senha')({ component: ForgotPasswordPage });

function ForgotPasswordPage() {
  usePrivateLinkPage();
  // Quem veio de um convite já tem o e-mail definido por ele.
  const [email, setEmail] = useState(() => readPendingInvitation()?.email ?? '');
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      await requestPasswordReset(email.trim());
      setSentTo(email.trim());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Não foi possível enviar o pedido. Tente novamente.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <AuthShell
      title={sentTo ? 'Confira seu e-mail' : 'Esqueci minha senha'}
      description={sentTo ? undefined : 'Informe o e-mail da sua conta e enviaremos um link para criar uma nova senha.'}
      headline="Sua agenda, seus pacientes e seus contratos, onde você deixou."
      footer={<>Lembrou a senha? <Link to="/login" className="font-medium text-primary underline-offset-4 hover:underline">Entrar</Link></>}
    >
      {sentTo ? (
        <div className="grid gap-5">
          {/* A mesma resposta com ou sem conta: a tela não revela quem está cadastrado. */}
          <div role="status" className="grid gap-3 text-[15px] leading-relaxed text-foreground">
            <p className="m-0">Se houver uma conta com <strong className="break-words">{sentTo}</strong>, o link para criar uma nova senha chega em instantes. Ele vale por 1 hora e só pode ser usado uma vez.</p>
            <p className="m-0">Não chegou? Olhe a caixa de spam ou lixo eletrônico e confira se o e-mail está escrito certo.</p>
          </div>
          <Button type="button" variant="outline" size="lg" className="h-11 w-full" onClick={() => setSentTo(null)}>Pedir de novo</Button>
        </div>
      ) : (
        <form onSubmit={(event) => { void submit(event); }} className="grid gap-5">
          <AuthField label="E-mail" id="forgot-email" type="email" value={email} onChange={(event) => setEmail(event.target.value)} required autoComplete="email" />
          {error && <p role="alert" className="m-0 text-sm text-destructive">{error}</p>}
          <Button type="submit" size="lg" className="h-11 w-full" disabled={submitting}>{submitting ? 'Enviando…' : 'Enviar link'}</Button>
        </form>
      )}
    </AuthShell>
  );
}
