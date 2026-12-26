import '@testing-library/jest-dom/vitest';
import { act, cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderAt, reply, stubSession, type Routes } from '@/test-session';
import { planEntitlements, subscriptionFor } from '@/test-subscription';

afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const QR = 'data:image/png;base64,iVBORw0KGgo=';
const connection = (state: string, extra: Record<string, unknown> = {}) => ({ configured: true, state, qrCode: null, phone: null, autoConfirm: false, autoContract: false, ...extra });
const connected = (extra = {}) => connection('connected', { phone: '5585912345678', ...extra });

/** A API falsa guarda a situação; `set` muda o que a próxima leitura responde. */
function open(initial: unknown, routes: Routes = {}) {
  let current = initial;
  const session = stubSession('admin', {
    'GET /api/whatsapp': () => current,
    'POST /api/whatsapp/connect': () => (current = connection('waiting_qr')),
    'PATCH /api/whatsapp': (body) => (current = { ...(current as object), ...(body as object) }),
    'DELETE /api/whatsapp': () => (current = connection('disconnected')),
    ...routes,
  });
  renderAt('/configuracoes?tab=whatsapp');
  return { ...session, set: (next: unknown) => { current = next; }, reads: () => session.called('GET', '/api/whatsapp').length };
}
const panel = async () => within(await screen.findByRole('region', { name: 'WhatsApp' }));
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

describe('Configurações > WhatsApp', () => {
  it('desconectado: avisa do risco antes, conecta e mostra o código com os passos', async () => {
    const { called, set } = open(connection('disconnected', { autoConfirm: true }));
    const section = await panel();
    expect(await section.findByText(/Ao conectar, só a confirmação já começa ligada; o envio do contrato começa desligado\./)).toBeInTheDocument();
    expect(await section.findByRole('note')).toHaveTextContent(/não é oficial do WhatsApp.*pode bloquear o número/);
    await userEvent.setup().click(section.getByRole('button', { name: 'Conectar WhatsApp' }));
    expect(await section.findByText('Aparelhos conectados')).toBeInTheDocument();
    expect(called('POST', '/api/whatsapp/connect')).toHaveLength(1);
    // Sem imagem ainda: o código está sendo gerado.
    expect(section.queryByRole('img')).not.toBeInTheDocument();
    expect(section.getByText('Gerando o código QR.')).toHaveAttribute('role', 'status');
    expect(screen.getByRole('region', { name: 'WhatsApp' })).toHaveFocus();
    set(connection('waiting_qr', { qrCode: QR }));
    expect(await section.findByRole('img', { name: 'Código QR para conectar o WhatsApp da clínica' })).toHaveAttribute('src', QR);
    expect(section.getByText(/O código QR está na tela/)).toHaveAttribute('role', 'status');
  });

  it('relê a cada 3 s só enquanto espera a leitura e com a página visível', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { set, reads } = open(connection('waiting_qr', { qrCode: QR }));
    const section = await panel();
    await section.findByRole('img');
    const start = reads();
    await pass(3_100);
    expect(reads()).toBe(start + 1);

    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    await pass(10_000);
    expect(reads()).toBe(start + 1);
    visibility.mockReturnValue('visible');

    set(connected());
    await pass(3_100);
    expect(await section.findByText('(85) 91234-5678')).toBeInTheDocument();
    expect(section.getByText('WhatsApp conectado no número (85) 91234-5678.')).toHaveAttribute('role', 'status');
    expect(section.queryByRole('img')).not.toBeInTheDocument();
    const end = reads();
    await pass(10_000);
    expect(reads()).toBe(end);
  });

  it('cancelar desiste do código', async () => {
    const { called } = open(connection('waiting_qr', { qrCode: QR }));
    const section = await panel();
    await userEvent.setup().click(await section.findByRole('button', { name: 'Cancelar' }));
    expect(await section.findByRole('button', { name: 'Conectar WhatsApp' })).toBeInTheDocument();
    expect(called('DELETE', '/api/whatsapp')).toHaveLength(1);
  });

  it('conectado: liga o envio automático, explica quando sai e leva ao texto', async () => {
    const { called } = open(connected());
    const section = await panel();
    const toggle = await section.findByRole('switch', { name: 'Enviar confirmação automática' });
    expect(toggle).not.toBeChecked();
    expect(toggle).toHaveAccessibleDescription(/véspera.*segunda a sábado, das 9h às 18h.*segunda-feira saem no sábado.*ainda não confirmou.*ninguém da equipe enviou/);
    expect(section.getByRole('link', { name: 'Editar o texto da confirmação' })).toHaveAttribute('href', '/configuracoes?tab=messages#mensagem-confirmation');
    await userEvent.setup().click(toggle);
    await waitFor(() => expect(toggle).toBeChecked());
    expect(called('PATCH', '/api/whatsapp')[0]?.body).toEqual({ autoConfirm: true });
    expect(await screen.findByText('Confirmação automática ligada.')).toBeInTheDocument();
  });

  it('contrato: começa desligado, diz quando sai, liga sem mexer na confirmação e leva ao texto', async () => {
    // Uma API anterior ao recurso não manda o campo.
    const { called } = open(connected({ autoConfirm: true, autoContract: undefined }));
    const section = await panel();
    const list = within(await section.findByRole('list', { name: 'Mensagens automáticas' }));
    expect(list.getAllByRole('switch')).toHaveLength(2);
    const toggle = list.getByRole('switch', { name: 'Enviar contrato para assinatura' });
    expect(toggle).not.toBeChecked();
    expect(toggle).toHaveAccessibleDescription(/contrato fica pronto.*link para assinar, entre 8h e 20h.*já estavam prontos antes de ligar não são enviados/);
    await userEvent.setup().click(toggle);
    await waitFor(() => expect(toggle).toBeChecked());
    expect(called('PATCH', '/api/whatsapp').map(({ body }) => body)).toEqual([{ autoContract: true }]);
    expect(list.getByRole('switch', { name: 'Enviar confirmação automática' })).toBeChecked();
    expect(await screen.findByText('Envio automático do contrato ligado.')).toBeInTheDocument();
    expect(list.getByRole('link', { name: 'Editar o texto do contrato' })).toHaveAttribute('href', '/configuracoes?tab=messages#mensagem-contract');
  });

  it('se não salvar, a chave volta e o motivo aparece', async () => {
    open(connected(), { 'PATCH /api/whatsapp': () => reply(503, { error: 'Serviço fora do ar.' }) });
    const section = await panel();
    const toggle = await section.findByRole('switch', { name: 'Enviar confirmação automática' });
    await userEvent.setup().click(toggle);
    expect(await screen.findByText('Serviço fora do ar.')).toBeInTheDocument();
    expect(toggle).not.toBeChecked();
  });

  it('só desconecta depois de confirmar, e devolve o foco ao painel', async () => {
    const { called } = open(connected({ autoConfirm: true }));
    const user = userEvent.setup();
    const section = await panel();
    await user.click(await section.findByRole('button', { name: 'Desconectar' }));
    const dialog = await screen.findByRole('dialog', { name: 'Desconectar o WhatsApp?' });
    expect(called('DELETE', '/api/whatsapp')).toHaveLength(0);
    await user.click(within(dialog).getByRole('button', { name: 'Desconectar' }));
    expect(await section.findByRole('button', { name: 'Conectar WhatsApp' })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole('region', { name: 'WhatsApp' })).toHaveFocus());
  });

  it('com o serviço fora do ar, não finge que desconectou', async () => {
    open(connected(), { 'DELETE /api/whatsapp': () => reply(503, { error: 'Tente de novo em alguns minutos.' }) });
    const user = userEvent.setup();
    await user.click(await (await panel()).findByRole('button', { name: 'Desconectar' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Desconectar' }));
    expect(await screen.findByText('Tente de novo em alguns minutos.')).toBeInTheDocument();
    expect(dialog).toBeInTheDocument();
  });

  it('conexão perdida é um alerta, com reconectar', async () => {
    const { called } = open(connection('dropped', { autoConfirm: true }));
    const section = await panel();
    expect(await section.findByRole('alert')).toHaveTextContent('A conexão com o WhatsApp foi perdida.');
    expect(section.getByRole('button', { name: /^Desconectar/ })).toBeTruthy();
    await userEvent.setup().click(section.getByRole('button', { name: 'Reconectar WhatsApp' }));
    expect(await section.findByText('Aparelhos conectados')).toBeInTheDocument();
    expect(called('POST', '/api/whatsapp/connect')).toHaveLength(1);
  });

  it.each([['sem configuração', connection('disconnected', { configured: false })], ['fora do ar', connection('unavailable')]])('%s: explica com calma e deixa tentar de novo', async (_, initial) => {
    const { set } = open(initial);
    const section = await panel();
    expect(await section.findByText(/indisponível no momento\. Você ainda pode enviar/)).toBeInTheDocument();
    expect(section.queryByRole('alert')).not.toBeInTheDocument();
    expect(section.queryByRole('button', { name: 'Conectar WhatsApp' })).not.toBeInTheDocument();
    set(connection('disconnected'));
    await userEvent.setup().click(section.getByRole('button', { name: 'Tentar novamente' }));
    expect(await section.findByRole('button', { name: 'Conectar WhatsApp' })).toBeInTheDocument();
  });

  it('sem o recurso no plano, mostra o Pró e não deixa conectar', async () => {
    open(connection('disconnected'), { 'GET /api/saas/subscription': () => subscriptionFor('standard') });
    const section = await panel();
    expect(await section.findByRole('note')).toHaveTextContent(/está disponível no Pró.*Conheça os planos/);
    expect(section.queryByRole('button')).not.toBeInTheDocument();
  });

  it('sem o recurso, um número ainda conectado pode ser desconectado, e só isso', async () => {
    const { called } = open(connected({ autoConfirm: true }), { 'GET /api/saas/subscription': () => subscriptionFor('pro', planEntitlements.pro.filter((feature) => feature !== 'whatsapp.automation')) });
    const user = userEvent.setup();
    const section = await panel();
    expect(await section.findByText('(85) 91234-5678')).toBeInTheDocument();
    expect(section.queryByRole('switch')).not.toBeInTheDocument();
    await user.click(section.getByRole('button', { name: 'Desconectar' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Desconectar' }));
    await waitFor(() => expect(section.queryByRole('button', { name: 'Desconectar' })).not.toBeInTheDocument());
    expect(called('DELETE', '/api/whatsapp')).toHaveLength(1);
  });

  it.each(['professional', 'reception'] as const)('%s não tem a aba nem consulta a conexão', async (role) => {
    const { called } = stubSession(role);
    renderAt('/configuracoes?tab=whatsapp');
    expect(await screen.findByRole('tab', { name: 'Minha conta' })).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: 'WhatsApp' })).not.toBeInTheDocument();
    expect(called('GET', '/api/whatsapp')).toHaveLength(0);
  });
});
