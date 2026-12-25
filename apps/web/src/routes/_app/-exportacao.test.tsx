import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderAt, stubSession } from '@/test-session';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const patient = { id: 'p1', fullName: 'Marina Alves', phone: null };
const routes = { 'GET /api/patients/p1/history': () => ({ patient, events: [], pending: [] }), 'GET /api/patients/p1': () => patient };
const frame = () => screen.getByTitle<HTMLIFrameElement>('Exportação dos dados');
function answer(body: string, url = 'http://localhost/api/patients/p1/export') {
  const page = document.implementation.createHTMLDocument();
  page.body.textContent = body;
  Object.defineProperty(page, 'URL', { value: url });
  Object.defineProperty(frame(), 'contentDocument', { value: page, configurable: true });
  fireEvent.load(frame());
}

describe('Exportar dados (LGPD)', () => {
  it('explica o conteúdo antes e baixa direto da API, sem passar pela página', async () => {
    const { calls } = stubSession('admin', routes);
    const user = userEvent.setup();
    renderAt('/pacientes/p1');
    await user.click(await screen.findByRole('button', { name: 'Mais ações' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Exportar dados (LGPD)' }));
    const dialog = await screen.findByRole('dialog', { name: 'Exportar dados de Marina Alves' });
    expect(within(dialog).getByRole('note')).toHaveTextContent('Contém dados de saúde');
    expect(screen.queryByTitle('Exportação dos dados')).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Baixar arquivo' }));
    expect(frame()).toHaveAttribute('src', '/api/patients/p1/export');
    expect(calls.some((call) => call.url.includes('/export'))).toBe(false);
    answer('', 'about:blank');
    expect(within(dialog).getByRole('status')).toHaveTextContent('Preparando o arquivo');
    // Fechar o diálogo não pode cancelar o download em andamento.
    await user.click(within(dialog).getByRole('button', { name: 'Fechar' }));
    expect(frame()).toBeInTheDocument();
    // Nem trocar de aba.
    await user.click(screen.getByRole('tab', { name: 'Cadastro' }));
    expect(await screen.findByRole('heading', { name: 'Dados cadastrais' })).toBeInTheDocument();
    expect(frame()).toBeInTheDocument();
  });

  it('mostra o motivo quando a API recusa', async () => {
    stubSession('admin', routes);
    const user = userEvent.setup();
    renderAt('/pacientes/p1');
    await user.click(await screen.findByRole('button', { name: 'Mais ações' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Exportar dados (LGPD)' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Baixar arquivo' }));
    answer(JSON.stringify({ error: 'Não foi possível ler um dado protegido deste paciente. A exportação não foi gerada.' }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent('A exportação não foi gerada');
    await user.click(within(dialog).getByRole('button', { name: 'Baixar de novo' }));
    answer('<html>502</html>');
    expect(within(dialog).getByRole('alert')).toHaveTextContent('O arquivo não foi gerado. O servidor não respondeu como esperado.');
  });

  it.each(['professional', 'reception'] as const)('%s não vê a exportação', async (role) => {
    stubSession(role, routes);
    const user = userEvent.setup();
    renderAt('/pacientes/p1?aba=cadastro');
    expect(await screen.findByRole('heading', { name: 'Dados cadastrais' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Exportar dados/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Mais ações' }));
    expect(await screen.findByRole('menuitem', { name: 'Editar paciente' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: /Exportar dados/ })).not.toBeInTheDocument();
  });
});
