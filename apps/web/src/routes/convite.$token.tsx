import { useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router';
import { useState, type FormEvent, type ReactNode } from 'react';
import { AuthField, AuthShell, PasswordField } from '@/components/auth/AuthShell';
import { ClinicLogo } from '@/components/ClinicLogo';
import { SignUpTerms } from '@/components/LegalPage';
import { Button } from '@/components/ui/button';
import { ApiError } from '@/lib/api';
import { authErrorMessage, readAuthError, requestVerificationEmail } from '@/lib/auth';
import { shortDate } from '@/lib/format';
import { roleDescriptions, roleLabels } from '@/lib/permissions';
import { forgetInvitation, rememberInvitation } from '@/lib/pendingInvitation';
import { usePrivateLinkPage } from '@/lib/privateLink';
import { acceptInvitation, invitationSessionQuery, publicInvitationQuery } from '@/lib/queries';
import type { AcceptedInvitation, PublicInvitation } from '@/lib/schemas';
import { requestSignOut } from '@/lib/session';

export const Route = createFileRoute('/convite/$token')({ component: InvitationPage });

/** Fim da linha para este convite ou pausa que a pessoa não resolve sozinha. */
type Outcome =
  | { kind: 'invalid' | 'no-plan' | 'other-clinic' | 'already-member' }
  | { kind: 'accepted'; result: AcceptedInvitation };

const outcomeByCode: Record<string, Exclude<Outcome['kind'], 'accepted'>> = {
  INVITATION_INVALID: 'invalid',
  SAAS_CAPABILITY_REQUIRED: 'no-plan',
  INVITATION_ACCOUNT_HAS_CLINIC: 'other-clinic',
  TEAM_ALREADY_MEMBER: 'already-member',
};
const notice = 'm-0 text-[15px] leading-relaxed text-foreground';
const highlight = 'm-0 rounded-lg bg-accent px-3 py-2.5 text-sm text-accent-foreground';
const HEADLINE = 'Agenda, pacientes e contratos da clínica, com o acesso certo para cada pessoa.';
const sameEmail = (a: string | null | undefined, b: string) => a?.trim().toLowerCase() === b.trim().toLowerCase();

function InvitationPage() {
  usePrivateLinkPage();
  const { token } = Route.useParams();
  const invitation = useQuery(publicInvitationQuery(token));
  const session = useQuery(invitationSessionQuery);
  const [outcome, setOutcome] = useState<Outcome | null>(null);

  // Quem volta de uma recusa relê o convite: o plano da clínica pode ter mudado nesse meio-tempo.
  const retry = () => { setOutcome(null); void invitation.refetch(); };

  if (outcome) return <OutcomeScreen outcome={outcome} onRetry={retry} />;
  if (invitation.isError && invitation.error instanceof ApiError && invitation.error.status === 404) return <OutcomeScreen outcome={{ kind: 'invalid' }} onRetry={() => undefined} />;
  const failed = invitation.isError ? invitation : session.isError ? session : null;
  if (failed) {
    return (
      <AuthShell title="Não foi possível abrir o convite" headline={HEADLINE}>
        <div className="grid gap-5">
          <p role="alert" className="m-0 text-sm text-destructive">{failed.error?.message}</p>
          <Button type="button" size="lg" className="h-11 w-full" onClick={() => { void failed.refetch(); }}>Tentar novamente</Button>
        </div>
      </AuthShell>
    );
  }
  if (!invitation.data || session.data === undefined) return <AuthShell title="Convite para a equipe" headline={HEADLINE}><p role="status" className={notice}>Carregando convite…</p></AuthShell>;
  // Sem equipe no plano o aceite seria recusado: avisa antes de pedir nome e senha.
  if (!invitation.data.teamAvailable) return <OutcomeScreen outcome={{ kind: 'no-plan' }} retrying={invitation.isFetching} onRetry={retry} />;
  return <OpenInvitation token={token} invitation={invitation.data} sessionEmail={session.data ? session.data.user.email ?? '' : null} onOutcome={setOutcome} />;
}

function OpenInvitation({ token, invitation, sessionEmail, onOutcome }: { token: string; invitation: PublicInvitation; sessionEmail: string | null; onOutcome: (outcome: Outcome) => void }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [unverified, setUnverified] = useState(false);
  const [resent, setResent] = useState(false);
  const [busy, setBusy] = useState(false);
  const loggedIn = sessionEmail !== null;
  const matches = loggedIn && sameEmail(sessionEmail, invitation.email);
  const mode = loggedIn && !matches ? 'other-account' : !invitation.accountExists ? 'new-account' : matches ? 'accept' : 'sign-in';

  // O estado da conta pode ter mudado noutra aba: relê quem está logado e se o e-mail já tem conta.
  const refresh = () => Promise.all([
    queryClient.invalidateQueries({ queryKey: invitationSessionQuery.queryKey }),
    queryClient.invalidateQueries({ queryKey: publicInvitationQuery(token).queryKey }),
  ]);

  /** Entra com a senha digitada aqui; `false` quando falta confirmar o e-mail. */
  async function signIn() {
    const response = await fetch('/api/auth/sign-in/email', {
      method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: invitation.email, password }),
    });
    if (response.ok) return true;
    const data = await readAuthError(response);
    if (data?.code === 'EMAIL_NOT_VERIFIED') return false;
    throw new Error(authErrorMessage(data, 'E-mail ou senha inválidos.'));
  }

  async function enterClinic() {
    // Nada de outra conta usada nesta aba pode sobrar em memória.
    queryClient.clear();
    await navigate({ to: '/', replace: true });
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setResent(false);
    try {
      if (mode === 'other-account') {
        await requestSignOut();
        await refresh();
        return;
      }
      if (mode === 'sign-in' && !(await signIn())) {
        setUnverified(true);
        return;
      }
      forgetInvitation();
      const result = await acceptInvitation(token, mode === 'new-account' ? { name: name.trim(), password } : undefined);
      // Conta nova já confirmada (link do e-mail): entra direto. Se o login falhar, a tela final leva ao login.
      if (!result.emailConfirmationRequired && (mode !== 'new-account' || await signIn().catch(() => false))) return await enterClinic();
      onOutcome({ kind: 'accepted', result });
    } catch (cause) {
      const code = cause instanceof ApiError ? cause.code : undefined;
      const next = code ? outcomeByCode[code] : undefined;
      if (next) return onOutcome({ kind: next });
      setError(cause instanceof Error ? cause.message : 'Não foi possível aceitar o convite.');
      // Entrou, mas o aceite falhou, ou a conta mudou no meio do caminho: a tela volta ao passo certo.
      if (mode === 'sign-in' || code === 'INVITATION_LOGIN_REQUIRED' || code === 'INVITATION_EMAIL_MISMATCH') await refresh();
    } finally {
      setBusy(false);
    }
  }

  async function resend() {
    setBusy(true);
    setError(null);
    try {
      await requestVerificationEmail(invitation.email);
      setResent(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Não foi possível reenviar o e-mail.');
    } finally {
      setBusy(false);
    }
  }

  const action = { 'other-account': 'Sair e continuar', 'new-account': 'Criar conta e entrar na equipe', 'sign-in': 'Entrar e aceitar o convite', accept: 'Aceitar convite' }[mode];
  return (
    <AuthShell identity={invitation.logoUrl && <ClinicLogo name={invitation.clinicName} src={invitation.logoUrl} className="[--logo-height:56px]" />} title={`Convite para a equipe de ${invitation.clinicName}`} headline={HEADLINE}>
      <form onSubmit={(event) => { void submit(event); }} className="grid gap-5">
        <div className="grid gap-1 rounded-lg border border-border p-4 text-sm">
          <strong>Perfil: {roleLabels[invitation.role]}</strong>
          <span className="text-foreground-quiet">{roleDescriptions[invitation.role]}</span>
          <span className="text-foreground-quiet">Convite válido até {shortDate(invitation.expiresAt)}.</span>
        </div>
        {mode === 'other-account' && (
          <p role="status" className={notice}>Você está conectado como <strong>{sessionEmail}</strong>, mas o convite é para <strong>{invitation.email}</strong>. Saia desta conta para continuar; o convite permanece aberto aqui.</p>
        )}
        {mode === 'accept' && <p role="status" className={notice}>Você está conectado como <strong>{sessionEmail}</strong>. Aceite para entrar na equipe.</p>}
        {mode === 'sign-in' && <p className={notice}>Já existe uma conta com este e-mail. Entre com a senha dela para aceitar o convite.</p>}
        {mode === 'new-account' && <p className={notice}>Defina seu nome e uma senha para criar a conta. O e-mail é o do convite.</p>}
        {(mode === 'new-account' || mode === 'sign-in') && (
          <>
            {mode === 'new-account' && <AuthField label="Nome" id="invite-name" value={name} onChange={(event) => setName(event.target.value)} required minLength={2} maxLength={200} autoComplete="name" />}
            <AuthField label="E-mail" id="invite-email" type="email" value={invitation.email} readOnly autoComplete="username" className="bg-muted" />
            <PasswordField id="invite-password" value={password} onChange={(event) => setPassword(event.target.value)} required {...(mode === 'new-account' ? { minLength: 8, maxLength: 128, hint: 'Pelo menos 8 caracteres.', autoComplete: 'new-password' } : { autoComplete: 'current-password' })} />
            {mode === 'sign-in' && <Link to="/esqueci-senha" onClick={() => rememberInvitation(token, invitation.email)} className="-mt-2 justify-self-start text-sm font-medium text-primary underline-offset-4 hover:underline">Esqueci minha senha</Link>}
          </>
        )}
        {unverified && <p role="status" className={highlight}>Esta conta ainda não confirmou o e-mail. Abra o link de confirmação que enviamos para {invitation.email} e depois volte a este convite.</p>}
        {resent && <p role="status" className={highlight}>Enviamos um novo link para {invitation.email}. Ele expira em 24 horas.</p>}
        {error && <p role="alert" className="m-0 text-sm text-destructive">{error}</p>}
        {mode === 'new-account' && <SignUpTerms />}
        <div className="grid gap-3">
          <Button type="submit" size="lg" className="h-11 w-full" disabled={busy}>{busy ? 'Aguarde…' : action}</Button>
          {unverified && <Button type="button" variant="outline" size="lg" className="h-11 w-full" disabled={busy} onClick={() => { void resend(); }}>Reenviar confirmação</Button>}
        </div>
      </form>
    </AuthShell>
  );
}

function OutcomeScreen({ outcome, retrying = false, onRetry }: { outcome: Outcome; retrying?: boolean; onRetry: () => void }) {
  if (outcome.kind === 'accepted') return <AcceptedScreen result={outcome.result} />;
  const screens: Record<Exclude<Outcome['kind'], 'accepted'>, { title: string; body: ReactNode; action?: ReactNode }> = {
    invalid: {
      title: 'Este convite não vale mais',
      body: 'O link pode ter vencido, sido cancelado, trocado por um mais novo ou já ter sido usado. Peça um novo convite ao administrador da clínica. Se você já aceitou, é só entrar.',
      action: <Button asChild variant="outline" size="lg" className="h-11 w-full"><Link to="/login">Entrar</Link></Button>,
    },
    'no-plan': {
      title: 'A clínica não pode receber pessoas agora',
      body: 'O plano da clínica não inclui equipe no momento, então o convite não pode ser aceito agora. Fale com o administrador da clínica: enquanto estiver na validade, o convite volta a funcionar quando o plano for reativado.',
      action: <Button type="button" size="lg" className="h-11 w-full" disabled={retrying} onClick={onRetry}>{retrying ? 'Verificando…' : 'Tentar novamente'}</Button>,
    },
    'other-clinic': {
      title: 'Sua conta já está em outra clínica',
      body: 'Cada conta participa de uma clínica. Para entrar nesta equipe, peça ao administrador um convite para outro e-mail seu.',
      action: <Button asChild variant="outline" size="lg" className="h-11 w-full"><Link to="/">Abrir minha clínica</Link></Button>,
    },
    'already-member': {
      title: 'Você já faz parte desta equipe',
      body: 'Não é preciso aceitar de novo. Se não conseguir entrar, peça ao administrador da clínica para reativar o seu acesso.',
      action: <Button asChild size="lg" className="h-11 w-full"><Link to="/">Abrir a clínica</Link></Button>,
    },
  };
  const { title, body, action } = screens[outcome.kind];
  return (
    <AuthShell title={title} headline={HEADLINE}>
      <div className="grid gap-5"><p role="alert" className={notice}>{body}</p>{action}</div>
    </AuthShell>
  );
}

function AcceptedScreen({ result }: { result: AcceptedInvitation }) {
  const [sent, setSent] = useState(result.verificationEmailSent);
  const [again, setAgain] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function resend() {
    setBusy(true);
    setError(null);
    try {
      await requestVerificationEmail(result.email);
      setSent(true);
      setAgain(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Não foi possível reenviar o e-mail.');
    } finally {
      setBusy(false);
    }
  }

  if (!result.emailConfirmationRequired) {
    return (
      <AuthShell title="Convite aceito" headline={HEADLINE}>
        <div className="grid gap-5">
          <p role="status" className={notice}>Sua conta está pronta. Entre com <strong>{result.email}</strong> e a senha que você acabou de criar.</p>
          <Button asChild size="lg" className="h-11 w-full"><Link to="/login">Entrar</Link></Button>
        </div>
      </AuthShell>
    );
  }
  return (
    <AuthShell title="Falta confirmar o e-mail" headline={HEADLINE} footer={<>Já confirmou? <Link to="/login" className="font-medium text-primary underline-offset-4 hover:underline">Entrar</Link></>}>
      <div className="grid gap-5">
        <p role="status" className={notice}>
          Convite aceito e conta criada. {sent
            ? <>Enviamos um link para <strong>{result.email}</strong>: abra-o para confirmar o e-mail e depois entre na clínica.</>
            : <>Não conseguimos enviar o link de confirmação para <strong>{result.email}</strong>. Peça um novo abaixo para poder entrar.</>}
        </p>
        {again && <p role="status" className={highlight}>Enviamos um novo link para {result.email}. Ele expira em 24 horas.</p>}
        {error && <p role="alert" className="m-0 text-sm text-destructive">{error}</p>}
        <Button type="button" variant={sent ? 'outline' : 'default'} size="lg" className="h-11 w-full" disabled={busy} onClick={() => { void resend(); }}>{busy ? 'Enviando…' : 'Reenviar confirmação'}</Button>
      </div>
    </AuthShell>
  );
}
