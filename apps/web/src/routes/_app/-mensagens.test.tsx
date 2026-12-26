import '@testing-library/jest-dom/vitest';
import { DEFAULT_MESSAGE_TEMPLATES, MESSAGE_TEMPLATE_KINDS } from '@clinicare/config/whatsapp';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderAt, reply, stubSession, type Routes } from '@/test-session';
import { subscriptionFor } from '@/test-subscription';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function open(routes: Routes = {}, customizable = true, stored: Record<string, string> = {}) {
  const template = (kind: (typeof MESSAGE_TEMPLATE_KINDS)[number]) => ({ kind, body: stored[kind] ?? DEFAULT_MESSAGE_TEMPLATES[kind], defaultBody: DEFAULT_MESSAGE_TEMPLATES[kind], custom: kind in stored });
  const session = stubSession('admin', {
    'GET /api/message-templates': () => ({ customizable, maxLength: 1000, templates: MESSAGE_TEMPLATE_KINDS.map(template) }),
    'PUT /api/message-templates/return': (body) => { stored.return = (body as { body: string }).body; return template('return'); },
    'DELETE /api/message-templates/return': () => { delete stored.return; return template('return'); },
    ...routes,
  });
  renderAt('/configuracoes?tab=messages');
  return session;
}
const editor = (name: string) => screen.findByRole('region', { name });

describe('Configurações > Mensagens', () => {
  it('insere a variável no cursor, atualiza a prévia e o contador, e salva', async () => {
    const { called } = open();
    const user = userEvent.setup();
    const section = await editor('Retorno');
    const field = within(section).getByLabelText<HTMLTextAreaElement>('Texto da mensagem');
    await user.clear(field);
    await user.type(field, 'Oi, ! Volte logo.');
    field.setSelectionRange(4, 4);
    await user.click(within(section).getByRole('button', { name: 'Primeiro nome do paciente' }));
    expect(field).toHaveValue('Oi, {paciente}! Volte logo.');
    expect(field).toHaveFocus();
    expect(field.selectionStart).toBe('Oi, {paciente}'.length);
    expect(within(section).getByRole('figure')).toHaveTextContent('Oi, Marina! Volte logo.');
    expect(within(section).getByText('27 de 1000 caracteres')).toBeInTheDocument();
    await user.click(within(section).getByRole('button', { name: 'Salvar mensagem' }));
    await waitFor(() => expect(called('PUT', '/api/message-templates/return')[0]?.body).toEqual({ body: 'Oi, {paciente}! Volte logo.' }));
    expect(await within(section).findByText('Texto da clínica')).toBeInTheDocument();
  });

  it('sem tocar no campo, a variável entra no fim', async () => {
    open();
    const section = await editor('Retorno');
    await userEvent.setup().click(within(section).getByRole('button', { name: 'Nome da clínica' }));
    expect(within(section).getByLabelText('Texto da mensagem')).toHaveValue(`${DEFAULT_MESSAGE_TEMPLATES.return}{clinica}`);
  });

  it('o orçamento tem o próprio link na prévia e no botão de inserir', async () => {
    open();
    const section = within(await editor('Orçamento'));
    expect(section.getByRole('button', { name: 'Link do orçamento (obrigatório)' })).toBeInTheDocument();
    expect(section.getByRole('figure')).toHaveTextContent('https://…/orcamento/exemplo');
  });

  it('o contrato tem as próprias variáveis, com o link de assinar', async () => {
    open();
    const section = within(await editor('Contrato para assinar'));
    expect(within(section.getByRole('group', { name: 'Inserir em Contrato para assinar' })).getAllByRole('button').map((button) => button.textContent)).toEqual(['Primeiro nome do paciente', 'Nome da clínica', 'Link para assinar (obrigatório)']);
    expect(section.getByRole('figure')).toHaveTextContent('https://…/assinatura/exemplo');
  });

  it('avisa que falta a variável obrigatória antes de chamar a API', async () => {
    const { called } = open();
    const user = userEvent.setup();
    const section = await editor('Cobrança no Pix');
    const field = within(section).getByLabelText('Texto da mensagem');
    await user.clear(field);
    await user.type(field, 'Pague por favor');
    await user.click(within(section).getByRole('button', { name: 'Salvar mensagem' }));
    expect(within(section).getByRole('alert')).toHaveTextContent('precisa conter {pix}');
    expect(called('PUT', '/api/message-templates/charge')).toHaveLength(0);
  });

  it('mostra o erro da API junto do campo e mantém o texto', async () => {
    open({ 'PUT /api/message-templates/return': () => reply(400, { error: 'Texto recusado pela API.', code: 'MESSAGE_TEMPLATE_VARIABLE_UNKNOWN' }) });
    const user = userEvent.setup();
    const section = await editor('Retorno');
    const field = within(section).getByLabelText('Texto da mensagem');
    await user.type(field, ' Até!');
    await user.click(within(section).getByRole('button', { name: 'Salvar mensagem' }));
    expect(await within(section).findByRole('alert')).toHaveTextContent('Texto recusado pela API.');
    expect(field).toHaveValue(`${DEFAULT_MESSAGE_TEMPLATES.return} Até!`);
  });

  it('volta ao padrão só depois de confirmar', async () => {
    const { called } = open({}, true, { return: 'Texto nosso' });
    const user = userEvent.setup();
    const section = await editor('Retorno');
    await user.click(within(section).getByRole('button', { name: 'Voltar ao padrão' }));
    const dialog = await screen.findByRole('dialog');
    expect(called('DELETE', '/api/message-templates/return')).toHaveLength(0);
    await user.click(within(dialog).getByRole('button', { name: 'Voltar ao padrão' }));
    await waitFor(() => expect(within(section).getByLabelText('Texto da mensagem')).toHaveValue(DEFAULT_MESSAGE_TEMPLATES.return));
  });

  it('sem o recurso, só leitura com o aviso de plano', async () => {
    open({ 'GET /api/saas/subscription': () => subscriptionFor('free') }, false);
    expect(await screen.findByText(/Escrever as próprias mensagens está disponível no Standard/)).toBeInTheDocument();
    const section = await editor('Retorno');
    expect(within(section).getByLabelText('Texto da mensagem')).toHaveAttribute('readonly');
    expect(within(section).queryByRole('button')).not.toBeInTheDocument();
  });
});
