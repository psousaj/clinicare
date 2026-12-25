import '@testing-library/jest-dom/vitest';
import { cleanup, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderAt, reply, stubSession } from '@/test-session';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); localStorage.clear(); });

describe('esqueci minha senha', () => {
  it('parte do login e responde sem revelar se a conta existe', async () => {
    const { called } = stubSession('admin', { 'POST /api/auth/request-password-reset': () => ({ status: true }) });
    const user = userEvent.setup();
    renderAt('/login');
    await user.click(await screen.findByRole('link', { name: 'Esqueci minha senha' }));
    await screen.findByRole('heading', { name: 'Esqueci minha senha' });
    await user.type(screen.getByLabelText('E-mail'), 'alguem@example.com');
    await user.click(screen.getByRole('button', { name: 'Enviar link' }));
    const message = (await screen.findByText(/Se houver uma conta com/)).parentElement!;
    expect(message).toHaveAttribute('role', 'status');
    expect(message).toHaveTextContent('Se houver uma conta com alguem@example.com');
    expect(message).toHaveTextContent('caixa de spam');
    expect(called('POST', '/api/auth/request-password-reset')[0]!.body).toEqual({ email: 'alguem@example.com' });
    expect(document.querySelector('meta[name="robots"]')).toHaveAttribute('content', 'noindex, nofollow');
  });

  it.each([[429, /Muitos pedidos seguidos/], [500, /Não foi possível enviar o pedido agora/]])('falha %i mantém o formulário e explica', async (status, message) => {
    stubSession('admin', { 'POST /api/auth/request-password-reset': () => reply(status, {}) });
    const user = userEvent.setup();
    renderAt('/esqueci-senha');
    await user.type(await screen.findByLabelText('E-mail'), 'alguem@example.com');
    await user.click(screen.getByRole('button', { name: 'Enviar link' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(screen.getByLabelText('E-mail')).toHaveValue('alguem@example.com');
  });
});

describe('redefinir senha', () => {
  const fill = async (user: ReturnType<typeof userEvent.setup>, password: string, confirmation = password) => {
    await user.type(await screen.findByLabelText('Nova senha'), password);
    await user.type(screen.getByLabelText('Confirmar nova senha'), confirmation);
    await user.click(screen.getByRole('button', { name: 'Salvar nova senha' }));
  };

  it('salva a nova senha, com o token só no corpo, e leva ao login', async () => {
    const { calls, called, router } = { ...stubSession('admin', { 'POST /api/auth/reset-password': () => ({ status: true }) }), router: renderAt('/redefinir-senha?token=segredo') };
    await fill(userEvent.setup(), 'senha-nova-1');
    expect(await screen.findByRole('heading', { name: 'Entrar na sua clínica' })).toBeInTheDocument();
    expect(router.state.location.href).toBe('/login');
    expect(called('POST', '/api/auth/reset-password')[0]!.body).toEqual({ newPassword: 'senha-nova-1', token: 'segredo' });
    expect(calls.some((call) => call.url.includes('segredo'))).toBe(false);
  });

  it('confere a confirmação antes de enviar', async () => {
    const { called } = stubSession('admin');
    renderAt('/redefinir-senha?token=segredo');
    await fill(userEvent.setup(), 'senha-nova-1', 'senha-nova-2');
    expect(await screen.findByRole('alert')).toHaveTextContent('As duas senhas não são iguais');
    expect(called('POST', '/api/auth/reset-password')).toHaveLength(0);
  });

  it('link vencido ou usado oferece pedir outro', async () => {
    stubSession('admin', { 'POST /api/auth/reset-password': () => reply(400, { code: 'INVALID_TOKEN', message: 'Invalid token' }) });
    renderAt('/redefinir-senha?token=vencido');
    await fill(userEvent.setup(), 'senha-nova-1');
    expect(await screen.findByRole('heading', { name: 'Este link não vale mais' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Pedir outro link' })).toHaveAttribute('href', '/esqueci-senha');
  });

  it('sem token já abre como link inválido', async () => {
    stubSession('admin');
    renderAt('/redefinir-senha');
    expect(await screen.findByRole('heading', { name: 'Este link não vale mais' })).toBeInTheDocument();
  });
});

describe('volta ao convite depois de recuperar a senha', () => {
  const invitation = { clinicName: 'Clínica Essenza', email: 'nova@example.com', role: 'reception', expiresAt: '2027-01-10T12:00:00Z', accountExists: true };
  const routes = { 'GET /api/auth/get-session': () => null, 'GET /public/invitations/abc': () => invitation, 'POST /api/auth/sign-in/email': () => ({}) };
  const signIn = async (user: ReturnType<typeof userEvent.setup>, email: string) => {
    await user.type(await screen.findByLabelText('E-mail'), email);
    await user.type(screen.getByLabelText('Senha'), 'senha-nova-1');
    await user.click(screen.getByRole('button', { name: 'Entrar' }));
  };

  it('quem saiu do convite para recuperar a senha volta a ele ao entrar', async () => {
    stubSession('reception', routes);
    const user = userEvent.setup();
    renderAt('/convite/abc');
    await user.click(await screen.findByRole('link', { name: 'Esqueci minha senha' }));
    await screen.findByRole('heading', { name: 'Esqueci minha senha' });
    expect(screen.getByLabelText('E-mail')).toHaveValue('nova@example.com');
    cleanup();
    // O link do e-mail abre outra aba: a volta não pode depender da navegação anterior.
    const router = renderAt('/login');
    await signIn(user, 'Nova@example.com');
    await waitFor(() => expect(router.state.location.pathname).toBe('/convite/abc'));
    expect(localStorage).toHaveLength(0);
  });

  it('outra conta que entra no mesmo navegador não é levada ao convite', async () => {
    stubSession('reception', routes);
    const user = userEvent.setup();
    renderAt('/convite/abc');
    await user.click(await screen.findByRole('link', { name: 'Esqueci minha senha' }));
    await screen.findByRole('heading', { name: 'Esqueci minha senha' });
    cleanup();
    const router = renderAt('/login');
    await signIn(user, 'outra@example.com');
    await waitFor(() => expect(router.state.location.pathname).toBe('/'));
  });
});
