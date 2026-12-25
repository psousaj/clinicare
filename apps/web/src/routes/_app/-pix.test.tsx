import '@testing-library/jest-dom/vitest';
import { buildPixPayload } from '@clinicare/config/pix';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderAt, reply, stubSession, type Routes } from '@/test-session';
import { subscriptionFor } from '@/test-subscription';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const patient = { id: 'p1', fullName: 'Marina Alves', phone: '(85) 91234-5678' };
const followup = { id: 'f1', patientId: 'p1', offerType: 'plan', offerName: 'Plano Pele', status: 'active', priceCents: 50000, payments: [{ amountCents: 15000 }], items: [], contracts: [], anamneses: [] };
const receiver = { key: '+5585912345678', merchantName: 'Clínica Essenza', merchantCity: 'Fortaleza' };
const payloadOf = (amountCents?: number) => buildPixPayload({ ...receiver, amountCents });
const charge = (body: unknown) => { const { amountCents } = body as { amountCents: number }; return { payload: payloadOf(amountCents), amountCents, merchantName: 'Clinica Essenza' }; };
const base: Routes = {
  'GET /api/patients': () => [patient],
  'GET /api/followups': () => [followup],
  'GET /api/clinic/pix-settings': () => ({ configured: true }),
  'GET /api/message-templates': () => ({ customizable: true, maxLength: 1000, templates: [{ kind: 'charge', body: 'Oi, {paciente}! {clinica}: {valor}\n{pix}', defaultBody: 'x', custom: true }] }),
  'POST /api/payments/pix-charge': charge,
  'POST /api/payments': () => reply(201, { id: 'pay1' }),
};
async function openCharge() {
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Cobrar no Pix: Plano Pele' }));
  const dialog = await screen.findByRole('dialog', { name: 'Cobrar no Pix' });
  return { user, dialog };
}

describe('Cobrar no Pix', () => {
  it('começa no saldo, gera o QR, envia por WhatsApp e registra o valor cobrado', async () => {
    const { called } = stubSession('reception', base);
    renderAt('/financeiro');
    const { user, dialog } = await openCharge();
    expect(await within(dialog).findByLabelText('Valor a cobrar (R$)')).toHaveValue('350,00');
    await user.click(within(dialog).getByRole('button', { name: 'Gerar QR' }));
    expect(await within(dialog).findByRole('img', { name: /QR do Pix de R\$\s350,00 para Clinica Essenza/ })).toBeInTheDocument();
    expect(within(dialog).getByRole('heading', { name: /QR de R\$\s350,00/ })).toHaveFocus();
    expect(called('POST', '/api/payments/pix-charge')[0]!.body).toEqual({ followupId: 'f1', amountCents: 35000 });
    expect(within(dialog).getByLabelText('Pix copia e cola')).toHaveValue(payloadOf(35000));
    expect(within(dialog).getByRole('note')).toHaveTextContent(/não sabe se o Pix caiu, e comprovante pode ser falso/);
    const link = new URL(within(dialog).getByRole('link', { name: 'Enviar por WhatsApp' }).getAttribute('href')!);
    expect(link.origin + link.pathname).toBe('https://wa.me/5585912345678');
    expect(link.searchParams.get('text')).toBe(`Oi, Marina! Clínica Essenza: R$ 350,00\n${payloadOf(35000)}`);
    await user.click(within(dialog).getByRole('button', { name: /^Recebi/ }));
    await waitFor(() => expect(called('POST', '/api/payments')).toHaveLength(1));
    expect(called('POST', '/api/payments')[0]!.body).toEqual({ followupId: 'f1', amountCents: 35000, method: 'pix', idempotencyKey: expect.stringMatching(/.{20,}/) });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('mudar o valor apaga o QR e o Recebi, e o novo QR leva o novo valor em centavos exatos', async () => {
    const { called } = stubSession('reception', base);
    renderAt('/financeiro');
    const { user, dialog } = await openCharge();
    await user.click(await within(dialog).findByRole('button', { name: 'Gerar QR' }));
    await within(dialog).findByRole('img');
    const amount = within(dialog).getByLabelText('Valor a cobrar (R$)');
    await user.clear(amount);
    await user.type(amount, '1,15');
    expect(within(dialog).queryByRole('img')).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: /^Recebi/ })).not.toBeInTheDocument();
    await user.keyboard('{Enter}');
    await user.click(await within(dialog).findByRole('button', { name: /^Recebi R\$\s1,15/ }));
    await waitFor(() => expect(called('POST', '/api/payments')[0]?.body).toMatchObject({ amountCents: 115 }));
  });

  it('uma resposta que chega depois de o valor mudar não vira QR', async () => {
    let answer: () => void = () => {};
    stubSession('reception', base);
    const original = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (url === '/api/payments/pix-charge') await new Promise<void>((resolve) => { answer = resolve; });
      return original(url, init);
    });
    renderAt('/financeiro');
    const { user, dialog } = await openCharge();
    await user.click(await within(dialog).findByRole('button', { name: 'Gerar QR' }));
    await user.type(within(dialog).getByLabelText('Valor a cobrar (R$)'), '{Backspace}1');
    answer();
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Gerar QR' })).toBeEnabled());
    expect(within(dialog).queryByRole('img')).not.toBeInTheDocument();
  });

  it('recusa valor vazio ou acima do saldo sem chamar a API', async () => {
    const { called } = stubSession('reception', base);
    renderAt('/financeiro');
    const { user, dialog } = await openCharge();
    const amount = await within(dialog).findByLabelText('Valor a cobrar (R$)');
    await user.clear(amount);
    await user.click(within(dialog).getByRole('button', { name: 'Gerar QR' }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent('maior que zero');
    expect(amount).toHaveFocus();
    await user.type(amount, '350,01');
    await user.keyboard('{Enter}');
    expect(within(dialog).getByRole('alert')).toHaveTextContent(/passa do que falta receber/);
    expect(amount).toHaveAccessibleDescription(/passa do que falta receber/);
    expect(called('POST', '/api/payments/pix-charge')).toHaveLength(0);
  });

  it('se a resposta do Recebi se perder, repetir usa a mesma chave de idempotência', async () => {
    let attempts = 0;
    const { called } = stubSession('reception', { ...base, 'POST /api/payments': () => ++attempts === 1 ? reply(502, null) : reply(201, { id: 'pay1' }) });
    renderAt('/financeiro');
    const { user, dialog } = await openCharge();
    await user.click(await within(dialog).findByRole('button', { name: 'Gerar QR' }));
    await user.click(await within(dialog).findByRole('button', { name: /^Recebi/ }));
    expect(await within(dialog).findByText(/ele não entra duas vezes/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: /^Recebi/ }));
    await waitFor(() => expect(called('POST', '/api/payments')).toHaveLength(2));
    const [first, second] = called('POST', '/api/payments').map((call) => (call.body as { idempotencyKey: string }).idempotencyKey);
    expect(second).toBe(first);
  });

  it('a chave do Recebi sobrevive a fechar o diálogo; depois do sucesso, o próximo leva outra', async () => {
    let attempts = 0;
    const { called } = stubSession('reception', { ...base, 'POST /api/payments': () => { if (++attempts === 1) throw new TypeError('Failed to fetch'); return reply(201, { id: `pay${attempts}` }); } });
    renderAt('/financeiro');
    async function receive() {
      const opened = await openCharge();
      await opened.user.click(await within(opened.dialog).findByRole('button', { name: 'Gerar QR' }));
      await opened.user.click(await within(opened.dialog).findByRole('button', { name: /^Recebi/ }));
      return opened;
    }
    const closed = () => waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    const { user, dialog } = await receive();
    expect(await within(dialog).findByText(/ele não entra duas vezes/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Fechar' }));
    await closed();
    await receive();
    await closed();
    await receive();
    await closed();
    const [first, again, next] = called('POST', '/api/payments').map((call) => (call.body as { idempotencyKey: string }).idempotencyKey);
    expect(again).toBe(first);
    expect(next).not.toBe(first);
  });

  it.each([
    ['admin', /Cadastre uma vez/, true], ['reception', /Peça a um administrador/, false],
  ] as const)('sem chave, %s é orientado', async (role, text, link) => {
    stubSession(role, { ...base, 'GET /api/clinic/pix-settings': () => ({ configured: false }) });
    renderAt('/financeiro');
    const { dialog } = await openCharge();
    expect(await within(dialog).findByText(text)).toBeInTheDocument();
    const target = within(dialog).queryByRole('link', { name: 'Cadastrar chave Pix' });
    if (link) expect(target).toHaveAttribute('href', '/configuracoes?tab=pix');
    else expect(target).toBeNull();
  });

  it('telefone inválido desabilita o WhatsApp e explica, e o código ainda pode ser copiado', async () => {
    stubSession('reception', { ...base, 'GET /api/patients': () => [{ ...patient, phone: '1234' }] });
    renderAt('/financeiro');
    const { user, dialog } = await openCharge();
    await user.click(await within(dialog).findByRole('button', { name: 'Gerar QR' }));
    const send = await within(dialog).findByRole('button', { name: 'Enviar por WhatsApp' });
    expect(send).toBeDisabled();
    expect(send).toHaveAccessibleDescription(/Confira o DDD/);
    await user.click(within(dialog).getByRole('button', { name: 'Copiar código Pix' }));
    expect(await within(dialog).findByText('Copiado!')).toBeInTheDocument();
    expect(await navigator.clipboard.readText()).toBe(payloadOf(35000));
  });

  it('sem o recurso no plano, o Financeiro avisa e não oferece a cobrança', async () => {
    stubSession('reception', { ...base, 'GET /api/followups': () => [{ ...followup, offerType: 'procedure' }], 'GET /api/saas/subscription': () => subscriptionFor('free') });
    renderAt('/financeiro');
    expect(await screen.findByText(/Cobrar no Pix com QR e copia e cola está disponível no Standard/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Registrar pagamento' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Cobrar no Pix/ })).not.toBeInTheDocument();
  });

  it('aparece no acompanhamento para quem recebe, e não para o profissional', async () => {
    stubSession('reception', { ...base, 'GET /api/patients/p1': () => patient });
    renderAt('/pacientes/p1?aba=acompanhamentos');
    expect(await screen.findByRole('group', { name: 'Pagamento de Plano Pele' })).toHaveTextContent(/Falta receber R\$\s350,00/);
    expect(screen.getByRole('button', { name: 'Cobrar no Pix' })).toBeInTheDocument();
    cleanup();
    const { payments: _omitted, ...withoutPayments } = followup;
    stubSession('professional', { ...base, 'GET /api/followups': () => [withoutPayments], 'GET /api/patients/p1/history': () => ({ patient, events: [], pending: [] }) });
    renderAt('/pacientes/p1?aba=acompanhamentos');
    expect(await screen.findByRole('article', { name: /Plano Pele/ })).toBeInTheDocument();
    expect(screen.queryByText(/Falta receber/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cobrar no Pix' })).not.toBeInTheDocument();
  });
});

describe('Configurações > Pix', () => {
  const configured = { configured: true, keyType: 'phone', key: receiver.key, merchantName: receiver.merchantName, merchantCity: receiver.merchantCity, qrMerchantName: 'Clinica Essenza', qrMerchantCity: 'Fortaleza', testPayload: payloadOf(), updatedAt: '2026-12-23T10:00:00Z' };
  function stubSettings(initial: unknown, extra: Routes = {}) {
    let settings = initial;
    return stubSession('admin', {
      'GET /api/clinic/pix-settings': () => settings,
      'PUT /api/clinic/pix-settings': () => (settings = configured),
      'DELETE /api/clinic/pix-settings': () => (settings = { configured: false }),
      ...extra,
    });
  }

  it('mostra como nome e cidade saem no QR, valida por campo e cadastra', async () => {
    const { called } = stubSettings({ configured: false });
    const user = userEvent.setup();
    renderAt('/configuracoes?tab=pix');
    await user.selectOptions(await screen.findByLabelText('Tipo da chave'), 'phone');
    await user.type(screen.getByLabelText('Chave Pix'), '123');
    await user.type(screen.getByLabelText('Nome do recebedor'), 'Clínica de Estética São José Ltda');
    expect(screen.getByLabelText('Nome do recebedor')).toHaveAccessibleDescription('No QR: Clinica de Estetica Sao J (25 de 25)');
    await user.click(screen.getByRole('button', { name: 'Salvar chave Pix' }));
    expect(screen.getByLabelText('Chave Pix')).toHaveAccessibleDescription(/celular brasileiro/);
    expect(screen.getByLabelText('Cidade do recebedor')).toHaveAccessibleDescription(/Informe a cidade/);
    await waitFor(() => expect(screen.getByLabelText('Chave Pix')).toHaveFocus());
    expect(called('PUT', '/api/clinic/pix-settings')).toHaveLength(0);
    await user.clear(screen.getByLabelText('Chave Pix'));
    await user.type(screen.getByLabelText('Chave Pix'), '(85) 91234-5678');
    await user.type(screen.getByLabelText('Cidade do recebedor'), 'São José do Rio Preto');
    expect(screen.getByLabelText('Cidade do recebedor')).toHaveAccessibleDescription('No QR: Sao Jose do Rio (15 de 15)');
    await user.click(screen.getByRole('button', { name: 'Salvar chave Pix' }));
    expect(await screen.findByRole('img', { name: /QR de teste, sem valor/ })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'QR de teste' })).toHaveTextContent(/Não pague/);
    expect(called('PUT', '/api/clinic/pix-settings')[0]!.body).toMatchObject({ keyType: 'phone', key: '(85) 91234-5678' });
  });

  it('trocar e remover pedem confirmação', async () => {
    const { called } = stubSettings(configured);
    const user = userEvent.setup();
    renderAt('/configuracoes?tab=pix');
    await user.click(await screen.findByRole('button', { name: 'Trocar chave ou dados' }));
    await user.selectOptions(screen.getByLabelText('Tipo da chave'), 'email');
    await user.clear(screen.getByLabelText('Chave Pix'));
    await user.type(screen.getByLabelText('Chave Pix'), 'caixa@essenza.com');
    await user.click(screen.getByRole('button', { name: 'Salvar chave Pix' }));
    let dialog = await screen.findByRole('dialog', { name: 'Trocar os dados do Pix?' });
    expect(dialog).toHaveTextContent('caixa@essenza.com');
    expect(called('PUT', '/api/clinic/pix-settings')).toHaveLength(0);
    await user.click(within(dialog).getByRole('button', { name: 'Trocar' }));
    await waitFor(() => expect(called('PUT', '/api/clinic/pix-settings')).toHaveLength(1));
    await user.click(await screen.findByRole('button', { name: 'Remover chave' }));
    dialog = await screen.findByRole('dialog', { name: 'Remover a chave Pix?' });
    expect(called('DELETE', '/api/clinic/pix-settings')).toHaveLength(0);
    await user.click(within(dialog).getByRole('button', { name: 'Remover chave' }));
    expect(await screen.findByText('Não cadastrada')).toBeInTheDocument();
  });

  it('a recusa da API aparece no campo', async () => {
    stubSettings({ configured: false }, { 'PUT /api/clinic/pix-settings': () => reply(400, { error: 'Cidade recusada.', code: 'PIX_MERCHANT_CITY_INVALID' }) });
    const user = userEvent.setup();
    renderAt('/configuracoes?tab=pix');
    await user.selectOptions(await screen.findByLabelText('Tipo da chave'), 'email');
    await user.type(screen.getByLabelText('Chave Pix'), 'caixa@essenza.com');
    await user.type(screen.getByLabelText('Nome do recebedor'), 'Essenza');
    await user.type(screen.getByLabelText('Cidade do recebedor'), 'Fortaleza');
    await user.click(screen.getByRole('button', { name: 'Salvar chave Pix' }));
    await waitFor(() => expect(screen.getByLabelText('Cidade do recebedor')).toHaveAccessibleDescription(/Cidade recusada\./));
    expect(screen.getByLabelText('Cidade do recebedor')).toHaveFocus();
  });

  it.each(['professional', 'reception'] as const)('%s não tem as abas Pix e Mensagens', async (role) => {
    const { refused } = stubSession(role, {}, [/pix-settings/, /message-templates/]);
    renderAt('/configuracoes?tab=pix');
    expect(await screen.findByRole('tab', { name: 'Minha conta' })).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: 'Pix' })).not.toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: 'Mensagens' })).not.toBeInTheDocument();
    expect(refused).toEqual([]);
  });
});
