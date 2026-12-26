import '@testing-library/jest-dom/vitest';
import { DEFAULT_MESSAGE_TEMPLATES } from '@clinicare/config/whatsapp';
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ComponentProps } from 'react';
import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ContractSignatureHistory } from '@/components/ContractSignatureHistory';
import { deliveryText } from '@/lib/contractDelivery';
import type { ClinicRole } from '@/lib/permissions';
import { createQueryClient } from '@/router';
import { renderAt, reply, stubSession, type Routes } from '@/test-session';
import { subscriptionFor } from '@/test-subscription';

const SENT_AT = '2026-12-26T13:29:00.000Z';
const SEND = '/api/followup-contracts/c1/whatsapp', REFRESH = '/api/signature-participants/pat1/refresh', REPROCESS = '/api/followup-contracts/c1/reprocess';
const PHONE_CHANGED = 'O telefone mudou depois que o paciente começou a assinar. Reprocesse o PDF e depois envie de novo.';

let patientSigned = false;
let tab: { opener: unknown; closed: boolean; close: ReturnType<typeof vi.fn>; location: { replace: ReturnType<typeof vi.fn> }; document: { title: string; body: { textContent: string } } };
const openWindow = vi.fn();
beforeEach(() => {
  // Só a data: os temporizadores da tela seguem de verdade.
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-26T15:00:00.000Z') });
  patientSigned = false;
  tab = { opener: window, closed: false, close: vi.fn(), location: { replace: vi.fn() }, document: { title: '', body: { textContent: '' } } };
  openWindow.mockReset().mockImplementation(() => tab);
  vi.stubGlobal('open', openWindow);
});
// O Sonner repete no próximo `Toaster` os avisos ainda ativos: sem dispensar, um teste veria os do anterior.
afterEach(() => { cleanup(); toast.dismiss(); vi.useRealTimers(); vi.unstubAllGlobals(); });

const history = () => ({
  process: { id: 'proc1', status: 'pending', statusLabel: 'Pendente', followupContractId: 'c1' },
  contract: { id: 'c1', title: 'Contrato de botox', version: 1, required: true, status: 'ready' },
  document: { id: 'd1', currentRevisionId: 'r1', revisions: [{ id: 'r1', version: 1, originLabel: 'Original', hash: 'a'.repeat(64), createdAt: '2026-12-26T12:00:00.000Z', downloadUrl: '/r1.pdf' }] },
  participants: [
    { id: 'pat1', role: 'patient', roleLabel: 'Paciente', status: patientSigned ? 'signed' : 'pending', statusLabel: 'x', signedAt: null },
    { id: 'prof1', role: 'professional', roleLabel: 'Representante da clínica', status: 'pending', statusLabel: 'x', signedAt: null },
  ],
});
const connection = (state = 'connected') => ({ configured: true, state, qrCode: null, phone: state === 'connected' ? '5585999990000' : null, autoConfirm: false, autoContract: false });
const patient = (phone: string | null = '(85) 91234-5678') => ({ id: 'p1', fullName: 'Marina Alves', phone });
const routes = (extra: Routes = {}): Routes => ({
  'GET /api/signature-history': history,
  'GET /api/patients': () => [patient()],
  'GET /api/whatsapp': () => connection(),
  'GET /api/message-templates': () => ({ customizable: true, maxLength: 1000, templates: [{ kind: 'contract', body: 'Oi, {paciente}! Da {clinica}: {link}', defaultBody: DEFAULT_MESSAGE_TEMPLATES.contract, custom: true }] }),
  [`POST ${SEND}`]: () => ({ status: 'sent', sentAt: SENT_AT }),
  [`POST ${REFRESH}`]: () => ({ participantId: 'pat1', token: 'tok123' }),
  ...extra,
});
type Props = Partial<ComponentProps<typeof ContractSignatureHistory>>;
function card(extra: Routes = {}, props: Props = {}, role: ClinicRole = 'admin') {
  const session = stubSession(role, routes(extra), role === 'admin' ? [] : [/ \/api\/whatsapp$/]);
  render(<QueryClientProvider client={createQueryClient()}><ContractSignatureHistory followupContractId="c1" patientId="p1" title="Contrato de botox" {...props} /></QueryClientProvider>);
  return { ...session, user: userEvent.setup() };
}
/** O botão só libera com telefone, texto e nome da clínica lidos. */
async function sendButton(name = 'Enviar pelo WhatsApp: Contrato de botox') {
  const button = await screen.findByRole('button', { name });
  await waitFor(() => expect(button).toBeEnabled());
  return button;
}
/** A leitura da conexão decide antes do clique. */
const settled = (called: ReturnType<typeof stubSession>['called']) => waitFor(() => expect(called('GET', '/api/whatsapp').length).toBeGreaterThan(0)).then(() => new Promise((resolve) => setTimeout(resolve, 20)));
const message = `https://wa.me/5585912345678?text=${encodeURIComponent(`Oi, Marina! Da Clínica Essenza: ${location.origin}/assinatura/tok123`)}`;
const toasts = () => document.querySelectorAll('[data-sonner-toast]');

describe('situação do envio', () => {
  it.each([
    [null, null],
    [{ status: 'sent' as const, sentAt: SENT_AT }, 'Enviado pelo WhatsApp às 10:29'],
    [{ status: 'sent' as const, sentAt: '2026-12-24T13:29:00.000Z' }, 'Enviado pelo WhatsApp em 24/12, às 10:29'],
    [{ status: 'failed' as const, sentAt: null }, 'Não foi enviado pelo WhatsApp'],
    [{ status: 'failed' as const, sentAt: SENT_AT }, 'O último envio pelo WhatsApp falhou; o anterior saiu às 10:29'],
    [{ status: 'unconfirmed' as const, sentAt: null }, 'Envio sem confirmação. Confira no celular da clínica.'],
    [{ status: 'unconfirmed' as const, sentAt: SENT_AT }, 'Envio sem confirmação. Confira no celular da clínica.'],
    [{ status: 'sent' as const, sentAt: SENT_AT, linkRevoked: false }, 'Enviado pelo WhatsApp às 10:29'],
    [{ status: 'sent' as const, sentAt: SENT_AT, linkRevoked: true }, 'O telefone mudou e o link antigo foi cancelado. Envie de novo.'],
    [{ status: 'unconfirmed' as const, sentAt: SENT_AT, linkRevoked: true }, 'O telefone mudou e o link antigo foi cancelado. Envie de novo.'],
    // Passado o prazo do link, pode ter sido só isso.
    [{ status: 'sent' as const, sentAt: '2026-12-19T13:29:00.000Z', linkRevoked: true }, 'O link enviado não funciona mais. Envie de novo.'],
    [{ status: 'unconfirmed' as const, sentAt: null, linkRevoked: true }, 'O link enviado não funciona mais. Envie de novo.'],
    [{ status: 'failed' as const, sentAt: null, linkRevoked: true }, 'Não foi enviado pelo WhatsApp'],
    [{ status: 'failed' as const, sentAt: SENT_AT, linkRevoked: false }, 'O último envio pelo WhatsApp falhou; o anterior saiu às 10:29'],
    [{ status: 'failed' as const, sentAt: '2026-12-24T13:29:00.000Z', linkRevoked: true }, 'O último envio pelo WhatsApp falhou; o anterior saiu em 24/12, às 10:29, e o link dele não funciona mais. Envie de novo.'],
  ])('%j', (delivery, text) => { expect(deliveryText(delivery)).toBe(text); });
});

describe('contrato no acompanhamento', () => {
  it('conectado: um clique envia pelo número da clínica, sem abrir nada', async () => {
    let finish: (value: unknown) => void = () => undefined;
    const { called, user } = card();
    const original = fetch;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => { const response = await original(url, init); if (url === SEND) await new Promise((resolve) => { finish = resolve; }); return response; }));
    await user.click(await sendButton());
    expect(await screen.findByRole('button', { name: 'Enviando…' })).toBeDisabled();
    const reads = called('GET', '/api/signature-history').length;
    finish(null);
    await sendButton();
    expect(called('POST', SEND)).toHaveLength(1);
    expect(called('POST', REFRESH)).toHaveLength(0);
    expect(openWindow).not.toHaveBeenCalled();
    await waitFor(() => expect(called('GET', '/api/signature-history').length).toBeGreaterThan(reads));
  });

  it('já enviado: mostra a hora, deixa enviar de novo e avisa o que copiar faz', async () => {
    const { called, user } = card({}, { delivery: { status: 'sent', sentAt: SENT_AT } });
    expect(await screen.findByText('Enviado pelo WhatsApp às 10:29')).toBeVisible();
    await user.click(await screen.findByRole('button', { name: 'Mais ações de Contrato de botox' }));
    expect(await screen.findByRole('menuitem', { name: /Copiar link.*O link já enviado deixa de valer/ })).toBeVisible();
    await user.keyboard('{Escape}');
    await user.click(await sendButton('Enviar de novo: Contrato de botox'));
    await waitFor(() => expect(called('POST', SEND)).toHaveLength(1));
  });

  it('telefone mudou: diz que o link foi cancelado, e enviar de novo é a ação em destaque', async () => {
    const { called, user } = card({}, { delivery: { status: 'sent', sentAt: SENT_AT, linkRevoked: true } });
    expect(await screen.findByText('O telefone mudou e o link antigo foi cancelado. Envie de novo.')).toBeVisible();
    expect(screen.queryByText(/Enviado pelo WhatsApp/)).not.toBeInTheDocument();
    const again = await sendButton('Enviar de novo: Contrato de botox');
    expect(again).toHaveAttribute('data-variant', 'default');
    await user.click(screen.getByRole('button', { name: 'Mais ações de Contrato de botox' }));
    expect(await screen.findByRole('menuitem', { name: 'Copiar link' })).toBeVisible();
    await user.keyboard('{Escape}');
    await user.click(again);
    await waitFor(() => expect(called('POST', SEND)).toHaveLength(1));
  });

  it('sem confirmação: pede para conferir, e enviar de novo fica à mão sem ser o destaque', async () => {
    const { called, user } = card({}, { delivery: { status: 'unconfirmed', sentAt: null } });
    expect(await screen.findByText('Envio sem confirmação. Confira no celular da clínica.')).toBeVisible();
    expect(screen.queryByText('Não foi enviado pelo WhatsApp')).not.toBeInTheDocument();
    const again = await sendButton('Enviar de novo: Contrato de botox');
    expect(again).toHaveAttribute('data-variant', 'outline');
    await user.click(screen.getByRole('button', { name: 'Mais ações de Contrato de botox' }));
    expect(await screen.findByRole('menuitem', { name: /Copiar link.*O link já enviado deixa de valer/ })).toBeVisible();
    await user.keyboard('{Escape}');
    await user.click(again);
    await waitFor(() => expect(called('POST', SEND)).toHaveLength(1));
  });

  it('falhou e o link anterior foi cancelado: diz as duas coisas, e copiar não avisa de um link que já não vale', async () => {
    const { user } = card({}, { delivery: { status: 'failed', sentAt: SENT_AT, linkRevoked: true } });
    expect(await screen.findByText('O último envio pelo WhatsApp falhou; o anterior saiu às 10:29, e o link dele não funciona mais. Envie de novo.')).toBeVisible();
    expect(await sendButton('Enviar de novo: Contrato de botox')).toHaveAttribute('data-variant', 'default');
    await user.click(screen.getByRole('button', { name: 'Mais ações de Contrato de botox' }));
    expect(await screen.findByRole('menuitem', { name: 'Copiar link' })).toBeVisible();
    expect(screen.queryByText('O link já enviado deixa de valer')).not.toBeInTheDocument();
  });

  it('falhou, mas o link anterior ainda vale: copiar avisa que ele deixa de valer', async () => {
    const { user } = card({}, { delivery: { status: 'failed', sentAt: SENT_AT, linkRevoked: false } });
    await sendButton();
    await user.click(screen.getByRole('button', { name: 'Mais ações de Contrato de botox' }));
    expect(await screen.findByRole('menuitem', { name: /Copiar link.*O link já enviado deixa de valer/ })).toBeVisible();
  });

  describe('CONTRACT_PHONE_CHANGED: o caminho é reprocessar o PDF, ali mesmo', () => {
    const changed = () => reply(409, { error: 'x', code: 'CONTRACT_PHONE_CHANGED' });
    const reprocessed = { [`POST ${REPROCESS}`]: () => ({}) };

    it('ao enviar pela clínica', async () => {
      const confirm = vi.fn(() => true);
      vi.stubGlobal('confirm', confirm);
      const { called, user } = card({ [`POST ${SEND}`]: changed, ...reprocessed }, { reprocessable: true });
      await user.click(await sendButton());
      const notice = await screen.findByRole('alert');
      expect(notice).toHaveTextContent(PHONE_CHANGED);
      expect(screen.queryByRole('button', { name: 'Enviar pelo meu WhatsApp' })).not.toBeInTheDocument();
      expect(called('POST', REFRESH)).toHaveLength(0);
      await user.click(within(notice).getByRole('button', { name: 'Reprocessar PDF' }));
      expect(confirm).toHaveBeenCalledOnce();
      await waitFor(() => expect(called('POST', REPROCESS)).toHaveLength(1));
    });

    it('ao seguir pelo WhatsApp da pessoa, fechando a aba', async () => {
      const { user } = card({ [`POST ${SEND}`]: () => reply(409, { error: 'x', code: 'WHATSAPP_NOT_CONNECTED' }), [`POST ${REFRESH}`]: changed }, { reprocessable: true });
      await user.click(await sendButton());
      expect(await screen.findByRole('alert')).toHaveTextContent(PHONE_CHANGED);
      expect(tab.close).toHaveBeenCalled();
      expect(tab.location.replace).not.toHaveBeenCalled();
    });

    it('ao copiar o link; tentar enviar depois limpa o aviso', async () => {
      const { user } = card({ [`POST ${REFRESH}`]: changed }, { reprocessable: true });
      await sendButton();
      await user.click(screen.getByRole('button', { name: 'Mais ações de Contrato de botox' }));
      await user.click(await screen.findByRole('menuitem', { name: 'Copiar link' }));
      const notice = await screen.findByRole('alert');
      expect(notice).toHaveTextContent(PHONE_CHANGED);
      expect(within(notice).getByRole('button', { name: 'Reprocessar PDF' })).toBeEnabled();
      expect(toasts()).toHaveLength(0);
      await user.click(await sendButton());
      await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    });

    it('com a assinatura da clínica já feita, diz que não dá, sem oferecer o botão', async () => {
      const { user } = card({ [`POST ${SEND}`]: changed }, { reprocessable: false });
      await user.click(await sendButton());
      expect(await screen.findByRole('alert')).toHaveTextContent('Como o contrato já tem uma assinatura, o PDF não pode ser reprocessado');
      expect(screen.queryByRole('button', { name: 'Reprocessar PDF' })).not.toBeInTheDocument();
    });
  });

  it('falhou: diz que não foi enviado; depois de assinado, o envio não aparece mais', async () => {
    card({}, { delivery: { status: 'failed', sentAt: null } });
    expect(await screen.findByText('Não foi enviado pelo WhatsApp')).toBeVisible();
    cleanup();
    patientSigned = true;
    card({}, { delivery: { status: 'failed', sentAt: null } });
    expect(await screen.findByRole('link', { name: /Baixar PDF/ })).toBeVisible();
    expect(screen.queryByText('Não foi enviado pelo WhatsApp')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /WhatsApp/ })).not.toBeInTheDocument();
  });

  it.each([
    ['sem número conectado', { 'GET /api/whatsapp': () => connection('disconnected') }],
    ['com o serviço fora do ar', { 'GET /api/whatsapp': () => connection('unavailable') }],
    ['sem o recurso no plano', { 'GET /api/saas/subscription': () => subscriptionFor('standard') }],
  ] as [string, Routes][])('%s: abre o WhatsApp com a mensagem e o link, sem tentar o envio', async (name, extra) => {
    const { called, user } = card(extra);
    const button = await sendButton();
    if (!name.includes('plano')) await settled(called);
    await user.click(button);
    await waitFor(() => expect(tab.location.replace).toHaveBeenCalledWith(message));
    expect(openWindow).toHaveBeenCalledTimes(1);
    expect(called('POST', SEND)).toHaveLength(0);
    expect(await screen.findByText(/Abrimos o seu WhatsApp com a mensagem pronta/)).toHaveTextContent(/^Abrimos/);
  });

  it.each([
    [409, 'WHATSAPP_NOT_CONNECTED', 'O WhatsApp da clínica não está conectado.'],
    [403, 'SAAS_CAPABILITY_REQUIRED', 'não está disponível no plano.'],
  ])('%i %s: explica e segue pelo WhatsApp da pessoa', async (status, code, why) => {
    // O profissional não lê a conexão: só descobre ao enviar.
    const { called, refused, user } = card({ [`POST ${SEND}`]: () => reply(status, { error: 'x', code }) }, {}, 'professional');
    await user.click(await sendButton());
    expect(await screen.findByText(new RegExp(`${why}.*Abrimos o seu WhatsApp`))).toBeVisible();
    expect(tab.location.replace).toHaveBeenCalledWith(message);
    expect(called('POST', SEND)).toHaveLength(1);
    expect(refused).toEqual([]);
  });

  it('WHATSAPP_UNAVAILABLE: não gera outro link sozinho, porque a mensagem pode ter saído, e oferece o WhatsApp da pessoa', async () => {
    const reason = 'O WhatsApp não confirmou o envio. Confira no celular da clínica antes de enviar de novo.';
    const { called, user } = card({ [`POST ${SEND}`]: () => reply(503, { error: reason, code: 'WHATSAPP_UNAVAILABLE' }) });
    await user.click(await sendButton());
    expect(await screen.findByRole('alert')).toHaveTextContent(reason);
    expect(called('POST', REFRESH)).toHaveLength(0);
    expect(openWindow).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Enviar pelo meu WhatsApp' }));
    await waitFor(() => expect(tab.location.replace).toHaveBeenCalledWith(message));
    expect(called('POST', SEND)).toHaveLength(1);
  });

  it('aba barrada pelo navegador: a mensagem fica pronta num botão', async () => {
    openWindow.mockReturnValue(null);
    const { user } = card({ [`POST ${SEND}`]: () => reply(409, { error: 'x', code: 'WHATSAPP_NOT_CONNECTED' }) });
    await user.click(await sendButton());
    expect(await screen.findByRole('link', { name: 'Abrir no WhatsApp' })).toHaveAttribute('href', message);
  });

  it.each([
    ['NO_WHATSAPP', /telefone do cadastro não tem WhatsApp/],
    ['PATIENT_PHONE_MISSING', /não tem um telefone que sirva/],
  ])('%s: explica ao lado do contrato e não abre o WhatsApp', async (code, text) => {
    const { called, user } = card({ [`POST ${SEND}`]: () => reply(409, { error: 'x', code }) });
    await user.click(await sendButton());
    expect(await screen.findByRole('alert')).toHaveTextContent(text);
    expect(openWindow).not.toHaveBeenCalled();
    expect(called('POST', REFRESH)).toHaveLength(0);
  });

  it('CONTRACT_NOT_PENDING: relê o contrato, que passa a mostrar a assinatura', async () => {
    const { user } = card({ [`POST ${SEND}`]: () => { patientSigned = true; return reply(409, { error: 'x', code: 'CONTRACT_NOT_PENDING' }); } });
    await user.click(await sendButton());
    expect(await screen.findByText('Falta assinar: Representante da clínica')).toBeVisible();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('se nem o link sai, fecha a aba e mostra o motivo', async () => {
    const { user } = card({ 'GET /api/saas/subscription': () => subscriptionFor('standard'), [`POST ${REFRESH}`]: () => reply(500, { error: 'Não deu para gerar o link.' }) });
    await user.click(await sendButton());
    expect(await screen.findByRole('alert')).toHaveTextContent('Não deu para gerar o link.');
    expect(tab.close).toHaveBeenCalled();
  });

  it('sem telefone que sirva, o destaque é copiar o link', async () => {
    card({ 'GET /api/patients': () => [patient(null)] });
    expect(await screen.findByRole('button', { name: 'Copiar link de assinatura de Contrato de botox' })).toBeEnabled();
    expect(screen.getByText('Sem telefone no cadastro.')).toBeVisible();
    expect(screen.queryByRole('button', { name: /Enviar/ })).not.toBeInTheDocument();
  });

  it.each([['congelado', { frozen: true }], ['só consulta', { readOnly: true }]])('%s: não envia nem consulta a conexão', async (_, props) => {
    const { called } = card({}, props);
    expect(await screen.findByRole('link', { name: /Baixar PDF/ })).toBeVisible();
    expect(screen.queryByRole('button', { name: /WhatsApp/ })).not.toBeInTheDocument();
    expect(called('GET', '/api/whatsapp')).toHaveLength(0);
  });
});

describe('Documentos', () => {
  const followup = (whatsapp: unknown) => ({ id: 'f1', patientId: 'p1', offerType: 'plan', offerName: 'Plano', priceCents: 0, items: [], contracts: [{ id: 'c1', title: 'Contrato de botox', whatsapp }] });
  const pending = (hasSignature: boolean) => ({ participantId: 'pat1', role: 'patient', status: 'pending', followupId: 'f1', contractId: 'c1', title: 'Contrato de botox', blocking: true, hasSignature, patient: { id: 'p1', fullName: 'Marina Alves' } });
  const open = (extra: Routes = {}, role: ClinicRole = 'admin') => {
    const session = stubSession(role, routes({
      'GET /api/signature-pending': () => [pending(true)],
      ...extra,
    }), role === 'admin' ? [] : [/ \/api\/whatsapp$/]);
    renderAt('/documentos');
    return { ...session, user: userEvent.setup() };
  };

  it.each(['admin', 'professional'] as const)('%s envia da fila, vê a hora e avisa uma vez', async (role) => {
    let delivery: unknown = null;
    const { user } = open({ 'GET /api/followups': () => [followup(delivery)], [`POST ${SEND}`]: () => { delivery = { status: 'sent', sentAt: SENT_AT }; return delivery; } }, role);
    await user.click(await sendButton());
    expect(await screen.findByText('Enviado pelo WhatsApp às 10:29')).toBeVisible();
    expect(await screen.findByText('Contrato enviado pelo WhatsApp para Marina.')).toBeInTheDocument();
    expect([...toasts()].map((item) => item.textContent)).toEqual(['Contrato enviado pelo WhatsApp para Marina.']);
    expect(screen.getByRole('button', { name: 'Enviar de novo: Contrato de botox' })).toBeEnabled();
  });

  it('link cancelado aparece na fila, com o envio em destaque, até sair um novo', async () => {
    let delivery: unknown = { status: 'sent', sentAt: SENT_AT, linkRevoked: true };
    const { user } = open({ 'GET /api/followups': () => [followup(delivery)], [`POST ${SEND}`]: () => { delivery = { status: 'sent', sentAt: SENT_AT, linkRevoked: false }; return delivery; } });
    expect(await screen.findByText('O telefone mudou e o link antigo foi cancelado. Envie de novo.')).toBeVisible();
    const again = await sendButton('Enviar de novo: Contrato de botox');
    expect(again).toHaveAttribute('data-variant', 'default');
    await user.click(again);
    expect(await screen.findByText('Enviado pelo WhatsApp às 10:29')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Enviar de novo: Contrato de botox' })).toHaveAttribute('data-variant', 'outline');
  });

  it('guarda no menu copiar o link e reprocessar, com o motivo do bloqueio', async () => {
    const { called, user } = open();
    await sendButton();
    await user.click(screen.getByRole('button', { name: 'Mais ações de Contrato de botox, de Marina Alves' }));
    const menu = within(await screen.findByRole('menu'));
    expect(menu.getByRole('menuitem', { name: /Reprocessar PDF.*Já possui assinatura/ })).toHaveAttribute('aria-disabled', 'true');
    await user.click(menu.getByRole('menuitem', { name: 'Copiar link' }));
    expect(await screen.findByRole('textbox', { name: 'Link de assinatura' })).toHaveValue(`${location.origin}/assinatura/tok123`);
    expect(called('POST', SEND)).toHaveLength(0);
  });

  it('envio sem confirmação aparece na fila', async () => {
    open({ 'GET /api/followups': () => [followup({ status: 'unconfirmed', sentAt: null })] });
    expect(await screen.findByText('Envio sem confirmação. Confira no celular da clínica.')).toBeVisible();
    await sendButton('Enviar de novo: Contrato de botox');
  });

  it.each(['enviar', 'copiar'])('telefone mudou depois de começar a assinar: ao %s, oferece reprocessar na própria linha', async (gesture) => {
    vi.stubGlobal('confirm', () => true);
    const changed = () => reply(409, { error: 'x', code: 'CONTRACT_PHONE_CHANGED' });
    const { called, user } = open({
      'GET /api/signature-pending': () => [pending(false)],
      [`POST ${SEND}`]: changed, [`POST ${REFRESH}`]: changed, [`POST ${REPROCESS}`]: () => ({}),
    });
    const send = await sendButton();
    if (gesture === 'enviar') await user.click(send);
    else {
      await user.click(screen.getByRole('button', { name: 'Mais ações de Contrato de botox, de Marina Alves' }));
      await user.click(await screen.findByRole('menuitem', { name: 'Copiar link' }));
    }
    const notice = await screen.findByRole('alert');
    expect(notice).toHaveTextContent(PHONE_CHANGED);
    expect(screen.queryByRole('textbox', { name: 'Link de assinatura' })).not.toBeInTheDocument();
    await user.click(within(notice).getByRole('button', { name: 'Reprocessar PDF' }));
    await waitFor(() => expect(called('POST', REPROCESS)).toHaveLength(1));
  });

  it('telefone mudou e o contrato já tem assinatura: diz que não dá para reprocessar', async () => {
    const { user } = open({ [`POST ${SEND}`]: () => reply(409, { error: 'x', code: 'CONTRACT_PHONE_CHANGED' }) });
    await user.click(await sendButton());
    expect(within(await screen.findByRole('alert')).queryByRole('button')).not.toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Como o contrato já tem uma assinatura, o PDF não pode ser reprocessado');
  });

  it('a recepção não abre Documentos nem lê a fila', async () => {
    const { called } = open({}, 'reception');
    await waitFor(() => expect(called('GET', '/api/auth/me').length).toBeGreaterThan(0));
    expect(await screen.findByRole('heading', { name: 'Seu perfil não abre esta tela' })).toBeInTheDocument();
    expect(called('GET', '/api/signature-pending')).toHaveLength(0);
  });
});
