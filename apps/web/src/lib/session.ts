import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useState } from 'react';

const SIGN_OUT_ERROR = 'Não foi possível encerrar a sessão. Tente novamente.';

export async function requestSignOut() {
  const response = await fetch('/api/auth/sign-out', { method: 'POST', credentials: 'include' });
  if (!response.ok) throw new Error(SIGN_OUT_ERROR);
}

/** Encerra a sessão, limpa os dados em memória e leva ao login. */
export function useSignOut(onSignedOut?: () => void) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [signingOut, setSigningOut] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function signOut() {
    if (signingOut) return;
    // A tela com algo por salvar segura a saída da página: pergunta antes de encerrar a sessão, enquanto ainda dá para salvar.
    const leaving = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(leaving);
    if (leaving.defaultPrevented && !window.confirm('Há alterações não salvas nesta página. Sair da conta mesmo assim?')) return;
    setSigningOut(true);
    setError(null);
    try {
      await requestSignOut();
      queryClient.clear();
      onSignedOut?.();
      await navigate({ to: '/login', ignoreBlocker: true });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : SIGN_OUT_ERROR);
    } finally {
      setSigningOut(false);
    }
  }
  return { signOut, signingOut, error };
}
