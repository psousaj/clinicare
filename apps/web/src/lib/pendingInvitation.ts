// Quem abre um convite e esqueceu a senha recebe o link de redefinição por e-mail, que abre em outra aba e não sabe do
// convite. Este lembrete, só neste navegador e por pouco tempo, leva a pessoa de volta ao convite depois de entrar.
const KEY = 'clinicare:pending-invitation';
const TTL_MS = 2 * 60 * 60 * 1000;

type PendingInvitation = { token: string; email: string; until: number };
const normalize = (email: string) => email.trim().toLowerCase();

export function rememberInvitation(token: string, email: string) {
  try { localStorage.setItem(KEY, JSON.stringify({ token, email: normalize(email), until: Date.now() + TTL_MS } satisfies PendingInvitation)); } catch { /* sem storage: a pessoa reabre o convite pelo e-mail */ }
}

export function readPendingInvitation(): PendingInvitation | null {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<PendingInvitation> | null;
    if (!saved) return null;
    if (typeof saved.token === 'string' && typeof saved.email === 'string' && typeof saved.until === 'number' && saved.until > Date.now()) return saved as PendingInvitation;
    localStorage.removeItem(KEY);
  } catch { /* storage bloqueado ou valor estragado */ }
  return null;
}

export function forgetInvitation() {
  try { localStorage.removeItem(KEY); } catch { /* nada a limpar */ }
}

/** Token do convite que esperava este e-mail, uma única vez. Outra conta entrando no navegador não é desviada. */
export function takeInvitationFor(email: string): string | null {
  const pending = readPendingInvitation();
  if (!pending || pending.email !== normalize(email)) return null;
  forgetInvitation();
  return pending.token;
}
