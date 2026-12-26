import { useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { AuthShell } from '@/components/auth/AuthShell';
import { Button } from '@/components/ui/button';
import { useSignOut } from '@/lib/session';

/** Estados de `/api/account/state` em que a pessoa está logada e vinculada, mas não entra na clínica. */
export type BlockedState = { kind: 'member-inactive' } | { kind: 'team-plan-required'; clinicName: string | null };

export function BlockedAccess({ state }: { state: BlockedState }) {
  const router = useRouter();
  const [checking, setChecking] = useState(false);
  const { signOut, signingOut, error } = useSignOut();
  const byPlan = state.kind === 'team-plan-required';

  async function check() {
    setChecking(true);
    try { await router.invalidate(); } finally { setChecking(false); }
  }

  return (
    <AuthShell
      title={byPlan ? 'O plano da clínica não inclui equipe' : 'Seu acesso foi desativado'}
      headline="Os dados da clínica continuam guardados."
    >
      <div className="grid gap-5">
        <div role="status" className="grid gap-3 text-[15px] leading-relaxed text-foreground">
          {byPlan ? (
            <>
              <p className="m-0">Sem um plano com equipe, só o administrador principal, o mais antigo da clínica, entra em {state.clinicName ? <strong>{state.clinicName}</strong> : 'sua clínica'}. Fale com essa pessoa para voltar a ter acesso.</p>
              <p className="m-0">Seu perfil e seu histórico foram preservados. Quando o plano voltar a incluir equipe, seu acesso volta sozinho.</p>
            </>
          ) : (
            <p className="m-0">Um administrador desativou seu acesso a esta clínica. Se você acha que foi engano, peça a ele para reativar.</p>
          )}
        </div>
        {error && <p role="alert" className="m-0 text-sm text-destructive">{error}</p>}
        <div className="grid gap-3">
          <Button type="button" size="lg" className="h-11 w-full" disabled={checking || signingOut} onClick={() => { void check(); }}>{checking ? 'Verificando…' : 'Verificar de novo'}</Button>
          <Button type="button" variant="outline" size="lg" className="h-11 w-full" disabled={signingOut} onClick={() => { void signOut(); }}>{signingOut ? 'Saindo…' : 'Sair'}</Button>
        </div>
      </div>
    </AuthShell>
  );
}
