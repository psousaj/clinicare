import '@testing-library/jest-dom/vitest';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderAt, reply, stubSession } from '@/test-session';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const NAME = 'Dra. Paula, Clínica Essenza: menu da conta';

describe('menu da conta', () => {
  it('abre pelo teclado, leva à conta e devolve o foco ao fechar', async () => {
    stubSession('reception');
    const user = userEvent.setup(), router = renderAt('/agenda');
    const trigger = await screen.findByRole('button', { name: NAME });
    expect(screen.queryByText('Sair')).not.toBeInTheDocument();
    trigger.focus();
    await user.keyboard('{Enter}');
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    expect((await screen.findAllByRole('menuitem')).map((item) => item.textContent?.trim())).toEqual(['Minha conta', 'Sair']);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(trigger).toHaveFocus());
    await user.keyboard('{Enter}');
    await user.click(await screen.findByRole('menuitem', { name: 'Minha conta' }));
    await waitFor(() => expect(router.state.location).toMatchObject({ pathname: '/configuracoes', search: { tab: 'account' } }));
  });

  it('sai da conta', async () => {
    const { called } = stubSession('admin', { 'POST /api/auth/sign-out': () => ({ success: true }) });
    const user = userEvent.setup();
    renderAt('/agenda');
    await user.click(await screen.findByRole('button', { name: NAME }));
    await user.click(await screen.findByRole('menuitem', { name: 'Sair' }));
    expect(await screen.findByRole('heading', { name: 'Entrar na sua clínica' })).toBeInTheDocument();
    expect(called('POST', '/api/auth/sign-out')).toHaveLength(1);
  });

  it('se não conseguir sair, diz ali mesmo', async () => {
    stubSession('admin', { 'POST /api/auth/sign-out': () => reply(500, {}) });
    const user = userEvent.setup();
    renderAt('/agenda');
    await user.click(await screen.findByRole('button', { name: NAME }));
    await user.click(await screen.findByRole('menuitem', { name: 'Sair' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Não foi possível encerrar a sessão');
    expect(screen.getByRole('button', { name: NAME })).toBeEnabled();
  });

  it('no celular, está no menu lateral', async () => {
    const { called } = stubSession('professional', { 'POST /api/auth/sign-out': () => ({ success: true }) });
    const user = userEvent.setup();
    renderAt('/agenda');
    await user.click(await screen.findByRole('button', { name: 'Abrir menu' }));
    const sheet = await screen.findByRole('dialog', { name: 'Menu principal' });
    await user.click(within(sheet).getByRole('button', { name: NAME }));
    await user.click(await screen.findByRole('menuitem', { name: 'Sair' }));
    await waitFor(() => expect(called('POST', '/api/auth/sign-out')).toHaveLength(1));
  });
});
