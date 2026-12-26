import '@testing-library/jest-dom/vitest';
import { QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAppRouter, createQueryClient } from '../router';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('public account registration', () => {
  it('links the policy and the terms in another tab, and states them before creating the account', async () => {
    const router = createAppRouter(createMemoryHistory({ initialEntries: ['/login'] }));
    render(<QueryClientProvider client={createQueryClient()}><RouterProvider router={router} /></QueryClientProvider>);
    const links = within(await screen.findByRole('navigation', { name: 'Privacidade e termos' }));
    expect(links.getByRole('link', { name: 'Política de Privacidade' })).toHaveAttribute('href', '/privacidade');
    expect(links.getByRole('link', { name: 'Termos de Uso' })).toHaveAttribute('href', '/termos');

    await userEvent.setup().click(screen.getByRole('link', { name: 'Criar conta grátis' }));
    const statement = await screen.findByText(/^Ao criar uma conta/);
    expect(statement).toHaveTextContent('Ao criar uma conta, você concorda com os Termos de Uso e a Política de Privacidade.');
    for (const [name, href] of [['Termos de Uso', '/termos'], ['Política de Privacidade', '/privacidade']] as const) {
      const link = within(statement).getByRole('link', { name });
      expect(link).toHaveAttribute('href', href);
      expect(link).toHaveAttribute('target', '_blank');
    }
    expect(screen.getByRole('navigation', { name: 'Privacidade e termos' })).toBeInTheDocument();
  });

  it('submits identity without clinic data and allows a confirmation resend', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify({
      token: null,
      user: { id: 'user-1', email: 'new@example.test', emailVerified: false },
    }), { status: 200, headers: { 'content-type': 'application/json' } }));
    const router = createAppRouter(createMemoryHistory({ initialEntries: ['/login'] }));
    render(<QueryClientProvider client={createQueryClient()}><RouterProvider router={router} /></QueryClientProvider>);
    const user = userEvent.setup();

    await user.click(await screen.findByRole('link', { name: 'Criar conta grátis' }));
    await user.type(await screen.findByLabelText('Nome'), 'New User');
    await user.type(screen.getByLabelText('E-mail'), 'new@example.test');
    await user.type(screen.getByLabelText('Senha'), 'new-password-123');
    await user.click(screen.getByRole('button', { name: 'Criar conta' }));

    expect(await screen.findByText(/confirmar o e-mail/i)).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledWith('/api/auth/sign-up/email', expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ name: 'New User', email: 'new@example.test', password: 'new-password-123' }),
    }));
    expect(screen.queryByLabelText('CNPJ')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reenviar confirmação' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Reenviar confirmação' }));
    expect(fetch).toHaveBeenLastCalledWith('/api/auth/send-verification-email', expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ email: 'new@example.test' }),
    }));
  });

  it('shows pending confirmation instead of opening a clinical session for an unverified login', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      code: 'EMAIL_NOT_VERIFIED',
      message: 'Email not verified',
    }), { status: 403, headers: { 'content-type': 'application/json' } }));
    const router = createAppRouter(createMemoryHistory({ initialEntries: ['/login'] }));
    render(<QueryClientProvider client={createQueryClient()}><RouterProvider router={router} /></QueryClientProvider>);
    const user = userEvent.setup();

    await user.type(await screen.findByLabelText('E-mail'), 'pending@example.test');
    await user.type(screen.getByLabelText('Senha'), 'pending-password-123');
    await user.click(screen.getByRole('button', { name: 'Entrar' }));

    expect(await screen.findByText(/confira sua caixa de entrada/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reenviar confirmação' })).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledWith('/api/auth/sign-in/email', expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ email: 'pending@example.test', password: 'pending-password-123' }),
    }));
    expect(screen.getByRole('heading', { name: 'Entrar na sua clínica' })).toBeInTheDocument();
  });

  it('explains an expired confirmation link and lets the user request a new one', async () => {
    window.history.replaceState({}, '', '/login?verified=1&error=TOKEN_EXPIRED');
    try {
      const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ status: true }), { status: 200, headers: { 'content-type': 'application/json' } }));
      const router = createAppRouter(createMemoryHistory({ initialEntries: ['/login'] }));
      render(<QueryClientProvider client={createQueryClient()}><RouterProvider router={router} /></QueryClientProvider>);
      const user = userEvent.setup();

      expect(await screen.findByRole('alert')).toHaveTextContent('O link de confirmação expirou.');
      await user.click(screen.getByRole('button', { name: 'Reenviar confirmação' }));
      expect(await screen.findByRole('alert')).toHaveTextContent('Informe seu e-mail para receber um novo link.');
      expect(fetch).not.toHaveBeenCalled();

      await user.type(screen.getByLabelText('E-mail'), 'late@example.test');
      await user.click(screen.getByRole('button', { name: 'Reenviar confirmação' }));
      expect(await screen.findByText(/Enviamos um novo link para late@example.test/)).toBeInTheDocument();
      expect(fetch).toHaveBeenCalledWith('/api/auth/send-verification-email', expect.objectContaining({
        body: JSON.stringify({ email: 'late@example.test' }),
      }));
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    } finally {
      window.history.replaceState({}, '', '/');
    }
  });

  it('shows authentication errors in Portuguese instead of the library message', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      code: 'INVALID_EMAIL_OR_PASSWORD',
      message: 'Invalid email or password',
    }), { status: 401, headers: { 'content-type': 'application/json' } }));
    const router = createAppRouter(createMemoryHistory({ initialEntries: ['/login'] }));
    render(<QueryClientProvider client={createQueryClient()}><RouterProvider router={router} /></QueryClientProvider>);
    const user = userEvent.setup();

    await user.type(await screen.findByLabelText('E-mail'), 'someone@example.test');
    await user.type(screen.getByLabelText('Senha'), 'wrong-password-123');
    await user.click(screen.getByRole('button', { name: 'Entrar' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('E-mail ou senha inválidos.');
    expect(screen.queryByText(/invalid email/i)).not.toBeInTheDocument();
  });
});
