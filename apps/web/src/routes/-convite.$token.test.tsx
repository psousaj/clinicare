import '@testing-library/jest-dom/vitest';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderAt, reply, stubSession, type Routes } from '@/test-session';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); localStorage.clear(); });

const TOKEN = 'token-secreto-do-convite';
const base = `/public/invitations/${TOKEN}`;
const invitation = (accountExists: boolean) => ({ clinicName: 'Clínica Essenza', email: 'nova@example.com', role: 'reception', expiresAt: '2027-01-10T12:00:00Z', accountExists });
const sessionOf = (email: string) => ({ user: { id: 'u9', tenantId: null, name: 'Nova', email } });
const accepted = (extra = {}) => reply(201, { accepted: true, email: 'nova@example.com', role: 'reception', emailConfirmationRequired: false, verificationEmailSent: false, ...extra });
const open = (routes: Routes) => { const session = stubSession('reception', { 'GET /api/auth/get-session': () => null, ...routes }); return { ...session, router: renderAt(`/convite/${TOKEN}`) }; };

describe('convite para a equipe', () => {
  it('conta nova pelo link copiado: cria a conta e orienta a confirmar o e-mail', async () => {
    const { called } = open({ [`GET ${base}`]: () => invitation(false), [`POST ${base}/accept`]: () => accepted({ emailConfirmationRequired: true, verificationEmailSent: true }) });
    const user = userEvent.setup();
    expect(await screen.findByRole('heading', { name: 'Convite para a equipe de Clínica Essenza' })).toBeInTheDocument();
    expect(screen.getByLabelText('E-mail')).toHaveAttribute('readonly');
    const terms = screen.getByText(/^Ao criar uma conta/);
    expect(terms).toHaveTextContent('Ao criar uma conta, você concorda com os Termos de Uso e a Política de Privacidade.');
    expect(within(terms).getAllByRole('link').map((link) => [link.getAttribute('href'), link.getAttribute('target')])).toEqual([['/termos', '_blank'], ['/privacidade', '_blank']]);
    await user.type(screen.getByLabelText('Nome'), 'Nova Pessoa');
    await user.type(screen.getByLabelText('Senha'), 'senha-segura');
    await user.click(screen.getByRole('button', { name: 'Criar conta e entrar na equipe' }));
    expect(await screen.findByRole('heading', { name: 'Falta confirmar o e-mail' })).toBeInTheDocument();
    expect(called('POST', `${base}/accept`)[0]!.body).toEqual({ name: 'Nova Pessoa', password: 'senha-segura' });
    expect(called('POST', '/api/auth/sign-in/email')).toHaveLength(0);
  });

  it('conta nova pelo e-mail já sai confirmada e entra direto', async () => {
    const { router } = open({ [`GET ${base}`]: () => invitation(false), [`POST ${base}/accept`]: () => accepted(), 'POST /api/auth/sign-in/email': () => ({}) });
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('Nome'), 'Nova Pessoa');
    await user.type(screen.getByLabelText('Senha'), 'senha-segura');
    await user.click(screen.getByRole('button', { name: 'Criar conta e entrar na equipe' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/'));
  });

  it('logado com o mesmo e-mail só precisa aceitar', async () => {
    const { called, router } = open({ [`GET ${base}`]: () => invitation(true), 'GET /api/auth/get-session': () => sessionOf('NOVA@example.com'), [`POST ${base}/accept`]: () => accepted() });
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Aceitar convite' }).then((button) => { expect(screen.queryByText(/^Ao criar uma conta/)).not.toBeInTheDocument(); return button; }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/'));
    expect(called('POST', `${base}/accept`)[0]!.body).toEqual({});
  });

  it('conta existente deslogada entra e aceita sem sair da página', async () => {
    const { called, router } = open({ [`GET ${base}`]: () => invitation(true), 'POST /api/auth/sign-in/email': () => ({}), [`POST ${base}/accept`]: () => accepted() });
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('Senha'), 'minha-senha');
    expect(screen.queryByText(/^Ao criar uma conta/)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Entrar e aceitar o convite' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/'));
    expect(called('POST', '/api/auth/sign-in/email')[0]!.body).toEqual({ email: 'nova@example.com', password: 'minha-senha' });
  });

  it('logado com outro e-mail sai e continua no convite', async () => {
    let email: string | null = 'outra@example.com';
    open({ [`GET ${base}`]: () => invitation(true), 'GET /api/auth/get-session': () => email ? sessionOf(email) : null, 'POST /api/auth/sign-out': () => { email = null; return { success: true }; } });
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Sair e continuar' }));
    expect(await screen.findByRole('button', { name: 'Entrar e aceitar o convite' })).toBeInTheDocument();
  });

  it('convite inválido explica o que fazer', async () => {
    open({ [`GET ${base}`]: () => reply(404, { error: 'Convite inválido.', code: 'INVITATION_INVALID' }) });
    expect(await screen.findByRole('heading', { name: 'Este convite não vale mais' })).toBeInTheDocument();
  });

  it('sem equipe no plano, avisa antes do formulário e relê ao tentar de novo', async () => {
    let teamAvailable = false;
    const { called } = open({ [`GET ${base}`]: () => ({ ...invitation(false), teamAvailable }) });
    expect(await screen.findByRole('heading', { name: 'A clínica não pode receber pessoas agora' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Senha')).not.toBeInTheDocument();
    teamAvailable = true;
    await userEvent.setup().click(screen.getByRole('button', { name: 'Tentar novamente' }));
    expect(await screen.findByLabelText('Senha')).toBeInTheDocument();
    expect(called('GET', base)).toHaveLength(2);
  });

  it.each([
    [403, 'SAAS_CAPABILITY_REQUIRED', 'A clínica não pode receber pessoas agora'],
    [409, 'INVITATION_ACCOUNT_HAS_CLINIC', 'Sua conta já está em outra clínica'],
    [409, 'TEAM_ALREADY_MEMBER', 'Você já faz parte desta equipe'],
  ])('recusa %i %s ao aceitar tem tela própria', async (status, code, title) => {
    open({ [`GET ${base}`]: () => invitation(true), 'GET /api/auth/get-session': () => sessionOf('nova@example.com'), [`POST ${base}/accept`]: () => reply(status, { error: 'Recusado.', code }) });
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Aceitar convite' }));
    expect(await screen.findByRole('heading', { name: title })).toBeInTheDocument();
  });

  it('mantém o token fora do título e pede noindex e no-referrer enquanto está aberta', async () => {
    const log = vi.spyOn(console, 'log'), error = vi.spyOn(console, 'error');
    const { router } = open({ [`GET ${base}`]: () => invitation(true) });
    await screen.findByLabelText('Senha');
    expect(document.title).not.toContain(TOKEN);
    expect(document.querySelector('meta[name="robots"]')).toHaveAttribute('content', 'noindex, nofollow');
    expect(document.querySelector('meta[name="referrer"]')).toHaveAttribute('content', 'no-referrer');
    expect(JSON.stringify([...log.mock.calls, ...error.mock.calls])).not.toContain(TOKEN);
    await router.navigate({ to: '/cadastro' });
    await waitFor(() => expect(document.querySelector('meta[name="robots"]')).toBeNull());
  });
});
