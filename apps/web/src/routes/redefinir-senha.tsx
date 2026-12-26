import { useQueryClient } from '@tanstack/react-query';
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router';
import { useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { z } from 'zod';
import { AuthShell, PasswordField } from '@/components/auth/AuthShell';
import { Button } from '@/components/ui/button';
import { InvalidResetLinkError, resetPassword } from '@/lib/auth';
import { usePrivateLinkPage } from '@/lib/privateLink';

export const Route = createFileRoute('/redefinir-senha')({
  validateSearch: z.object({ token: z.string().optional().catch(undefined) }),
  component: ResetPasswordPage,
});

const HEADLINE = 'Sua agenda, seus pacientes e seus contratos, onde você deixou.';

function ResetPasswordPage() {
  usePrivateLinkPage();
  const { token } = Route.useSearch();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [invalid, setInvalid] = useState(!token);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!token) return;
    if (password !== confirmation) {
      setError('As duas senhas não são iguais. Digite a mesma nos dois campos.');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await resetPassword(token, password);
      // Todas as sessões da conta foram encerradas, inclusive a desta aba, se havia.
      queryClient.clear();
      toast.success('Senha alterada. Entre com a nova senha.');
      await navigate({ to: '/login', replace: true });
    } catch (cause) {
      if (cause instanceof InvalidResetLinkError) setInvalid(true);
      else setError(cause instanceof Error ? cause.message : 'Não foi possível alterar a senha. Tente novamente.');
    } finally {
      setSubmitting(false);
    }
  }

  if (invalid) {
    return (
      <AuthShell title="Este link não vale mais" headline={HEADLINE}>
        <div className="grid gap-5">
          <p role="alert" className="m-0 text-[15px] leading-relaxed text-foreground">O link pode ter vencido, já ter sido usado ou estar incompleto. Ele vale por 1 hora e só funciona uma vez. Nada foi alterado agora.</p>
          <div className="grid gap-3">
            <Button asChild size="lg" className="h-11 w-full"><Link to="/esqueci-senha">Pedir outro link</Link></Button>
            <Button asChild variant="outline" size="lg" className="h-11 w-full"><Link to="/login">Entrar</Link></Button>
          </div>
        </div>
      </AuthShell>
    );
  }
  return (
    <AuthShell title="Criar nova senha" description="Ao salvar, sua conta é desconectada de todos os aparelhos e você entra com a senha nova." headline={HEADLINE}>
      <form onSubmit={(event) => { void submit(event); }} className="grid gap-5">
        <PasswordField label="Nova senha" id="reset-password" value={password} onChange={(event) => setPassword(event.target.value)} required minLength={8} maxLength={128} hint="Pelo menos 8 caracteres." autoComplete="new-password" />
        <PasswordField label="Confirmar nova senha" id="reset-confirmation" value={confirmation} onChange={(event) => setConfirmation(event.target.value)} required minLength={8} maxLength={128} autoComplete="new-password" />
        {error && <p role="alert" className="m-0 text-sm text-destructive">{error}</p>}
        <Button type="submit" size="lg" className="h-11 w-full" disabled={submitting}>{submitting ? 'Salvando…' : 'Salvar nova senha'}</Button>
      </form>
    </AuthShell>
  );
}
