import '@testing-library/jest-dom/vitest';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderAt, reply, stubSession, type Routes } from '@/test-session';
import { subscriptionFor } from '@/test-subscription';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const LINK = 'https://app.example.com/confirmar/token-do-paciente';
const row = (id: string, patientName: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  id, patientId: `p-${id}`, patientName, patientPhone: '(85) 91234-5678', professionalUserId: 'u2', professionalName: 'Dr. Caio', startsAt: '2026-12-28T12:00:00.000Z', endsAt: '2026-12-28T13:00:00.000Z', status: 'planned', patientConfirmedAt: null,
  confirmation: { status: 'not_requested', linkCreatedAt: null }, autoDelivery: null, ...extra,
});
const waiting = { confirmation: { status: 'pending', linkCreatedAt: '2026-12-26T17:32:00.000Z' } };
const done = { patientConfirmedAt: '2026-12-26T18:00:00.000Z', confirmation: { status: 'confirmed', linkCreatedAt: '2026-12-26T17:32:00.000Z' } };

let tab: { opener: unknown; closed: boolean; document: Document; location: { replace: ReturnType<typeof vi.fn> }; close: ReturnType<typeof vi.fn> };
let popup: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  tab = { opener: window, closed: false, document: document.implementation.createHTMLDocument(), location: { replace: vi.fn() }, close: vi.fn() };
  popup = vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window);
});

function open(rows: Array<ReturnType<typeof row>>, routes: Routes = {}, day: Record<string, unknown> = { date: '2026-12-28', isTomorrow: false }, role: 'admin' | 'professional' | 'reception' = 'reception') {
  let current = rows;
  const session = stubSession(role, {
    'GET /api/appointments/tomorrow-confirmations': () => ({ whatsappAuto: { active: false, dropped: false }, ...day, timeZone: 'America/Sao_Paulo', appointments: current }),
    'GET /api/message-templates': () => ({ customizable: true, maxLength: 1000, templates: [{ kind: 'confirmation', body: 'Oi, {paciente}! {data} às {hora} na {clinica}.\n{link}', defaultBody: '', custom: true }] }),
    'POST /api/appointments/a1/confirmation-link': () => { current = current.map((item) => item.id === 'a1' ? { ...item, ...waiting } : item); return reply(201, { url: LINK, expiresAt: '2026-12-28T12:00:00.000Z', confirmedAt: null }); },
    ...routes,
  });
  renderAt('/agenda?aba=confirmar');
  return session;
}
const item = async (name: string) => (await screen.findByText(name)).closest('li')!;

describe('Agenda > Confirmar próximos', () => {
  it('mostra o dia escolhido pela API, a hora no fuso da clínica e a situação de cada um', async () => {
    open([row('a1', 'Marina Alves'), row('a2', 'Rui Sá', waiting), row('a3', 'Lia Melo', { ...done, professionalName: null })]);
    expect(await screen.findByRole('heading', { name: 'Confirmar segunda, 28 de dezembro' })).toBeInTheDocument();
    expect(screen.getByText(/Ninguém a confirmar amanhã.*1 de 3 pacientes confirmaram/)).toBeInTheDocument();
    expect(await item('Marina Alves')).toHaveTextContent(/09:00.*Dr\. Caio.*Não enviado/);
    expect(await item('Rui Sá')).toHaveTextContent(/Aguardando resposta.*Link gerado às 14:32.*o anterior deixa de valer/);
    const lia = await item('Lia Melo');
    expect(lia).toHaveTextContent(/Sem profissional definido.*Confirmado pelo paciente/);
    expect(within(lia).queryByRole('button')).not.toBeInTheDocument();
  });

  it('amanhã é chamado de amanhã, e a lista vazia explica', async () => {
    open([], {}, { date: '2026-12-24', isTomorrow: true });
    expect(await screen.findByRole('heading', { name: 'Confirmar amanhã' })).toBeInTheDocument();
    expect(await screen.findByText('Nenhum agendamento a confirmar nos próximos 7 dias.')).toBeInTheDocument();
  });

  it('abre a aba no clique, antes da API, e só depois leva ao WhatsApp', async () => {
    let release: () => void = () => {};
    open([row('a1', 'Marina Alves')]);
    const original = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (url.endsWith('/confirmation-link')) await new Promise<void>((resolve) => { release = resolve; });
      return original(url, init);
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Enviar pelo WhatsApp para Marina Alves' }));
    expect(popup).toHaveBeenCalledTimes(1);
    expect(tab.opener).toBeNull();
    expect(tab.location.replace).not.toHaveBeenCalled();
    release();
    await waitFor(() => expect(tab.location.replace).toHaveBeenCalledTimes(1));
    const url = new URL(tab.location.replace.mock.calls[0]![0] as string);
    expect(url.origin + url.pathname).toBe('https://wa.me/5585912345678');
    expect(url.searchParams.get('text')).toBe(`Oi, Marina! segunda, 28 de dezembro às 09:00 na Clínica Essenza.\n${LINK}`);
    expect(await screen.findByRole('button', { name: 'Reenviar pelo WhatsApp para Marina Alves' })).toBeInTheDocument();
    expect(await screen.findByLabelText('Mensagem para Marina Alves')).toHaveDisplayValue(new RegExp(LINK));
  });

  it('com a aba barrada, oferece um link comum com a mensagem pronta', async () => {
    popup.mockReturnValue(null);
    open([row('a1', 'Marina Alves')]);
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Enviar pelo WhatsApp para Marina Alves' }));
    expect(await screen.findByText(/não deixou abrir o WhatsApp sozinho/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Abrir no WhatsApp' })).toHaveAttribute('href', expect.stringContaining(encodeURIComponent(LINK)));
  });

  it('se a API recusar, fecha a aba reservada e mostra o motivo', async () => {
    open([row('a1', 'Marina Alves')], { 'POST /api/appointments/a1/confirmation-link': () => reply(409, { error: 'Este agendamento é de outro dia.', code: 'APPOINTMENT_NOT_IN_CONFIRMATION_DAY' }) });
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Enviar pelo WhatsApp para Marina Alves' }));
    expect(await screen.findByText('Este agendamento é de outro dia.')).toBeInTheDocument();
    expect(tab.close).toHaveBeenCalled();
    expect(tab.location.replace).not.toHaveBeenCalled();
  });

  it.each([[null, /Sem telefone no cadastro/], ['1234', /Confira o DDD/]])('telefone %s desabilita o envio, explica e ainda deixa copiar', async (patientPhone, reason) => {
    const { called } = open([row('a1', 'Marina Alves', { patientPhone })]);
    const send = await screen.findByRole('button', { name: 'Enviar pelo WhatsApp para Marina Alves' });
    expect(send).toBeDisabled();
    expect(send).toHaveAccessibleDescription(reason);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Copiar mensagem para Marina Alves' }));
    await waitFor(() => expect(called('POST', '/api/appointments/a1/confirmation-link')).toHaveLength(1));
    expect(await navigator.clipboard.readText()).toContain(LINK);
    expect(popup).not.toHaveBeenCalled();
  });

  it('sem o recurso, avisa do plano e mantém a lista com o WhatsApp simples, sem link', async () => {
    const { called } = open([row('a1', 'Marina Alves')], { 'GET /api/saas/subscription': () => subscriptionFor('free'), 'GET /api/message-templates': () => reply(500, { error: 'x' }) }, undefined, 'admin');
    expect(await screen.findByText(/O link para o paciente confirmar a presença está disponível no Standard/)).toBeInTheDocument();
    const text = new URL((await screen.findByRole('link', { name: 'Lembrar pelo WhatsApp' })).getAttribute('href')!).searchParams.get('text')!;
    expect(text).toContain('Seu horário está marcado para segunda, 28 de dezembro, às 09:00.');
    expect(text).not.toMatch(/link|http/);
    expect(screen.queryByText('Não enviado')).not.toBeInTheDocument();
    expect(called('POST', '/api/appointments/a1/confirmation-link')).toHaveLength(0);
  });

  const day = (whatsappAuto: unknown) => ({ date: '2026-12-28', isTomorrow: false, whatsappAuto });

  it('com o envio automático ligado, avisa e mostra o que saiu e o que falhou, sem tirar o envio manual', async () => {
    open([row('a1', 'Marina Alves'), row('a2', 'Rui Sá', { ...waiting, autoDelivery: 'sent' }), row('a3', 'Lia Melo', { autoDelivery: 'failed' }), row('a4', 'Ana Reis', { ...done, autoDelivery: 'sent' })], {}, day({ active: true, dropped: false }));
    expect(await screen.findByText('As confirmações são enviadas automaticamente pelo WhatsApp na véspera.')).toBeInTheDocument();
    expect(await item('Marina Alves')).not.toHaveTextContent(/automátic/);
    expect(await item('Rui Sá')).toHaveTextContent(/Enviado automaticamente.*Aguardando resposta/);
    const lia = await item('Lia Melo');
    expect(lia).toHaveTextContent('Envio automático falhou');
    expect(lia).not.toHaveTextContent('Não enviado');
    expect(within(lia).getByRole('button', { name: 'Enviar pelo WhatsApp para Lia Melo' })).toBeEnabled();
    expect(await item('Ana Reis')).toHaveTextContent(/Enviado automaticamente.*Confirmado pelo paciente/);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('conexão perdida: quem gerencia recebe o caminho para reconectar', async () => {
    open([row('a1', 'Marina Alves')], {}, day({ active: false, dropped: true }), 'admin');
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('O WhatsApp da clínica desconectou.');
    expect(await within(alert).findByRole('link', { name: 'Reconectar em Configurações > WhatsApp' })).toHaveAttribute('href', '/configuracoes?tab=whatsapp');
    expect(await screen.findByRole('button', { name: 'Enviar pelo WhatsApp para Marina Alves' })).toBeEnabled();
  });

  it('conexão perdida: a recepção é orientada a avisar um administrador, sem link', async () => {
    open([row('a1', 'Marina Alves')], {}, day({ active: false, dropped: true }));
    const alert = await screen.findByRole('alert');
    await waitFor(() => expect(alert).toHaveTextContent('Avise um administrador da clínica para reconectar.'));
    expect(within(alert).queryByRole('link')).not.toBeInTheDocument();
  });

  it('uma API sem os campos do envio automático não derruba a lista', async () => {
    open([row('a1', 'Marina Alves', { autoDelivery: undefined })], {}, day(undefined));
    expect(await item('Marina Alves')).toHaveTextContent('Não enviado');
  });
});

describe('Confirmado pelo paciente na agenda', () => {
  const start = new Date();
  // A semana da agenda só mostra dias úteis.
  if (start.getDay() === 0) start.setDate(start.getDate() - 2);
  if (start.getDay() === 6) start.setDate(start.getDate() - 1);
  start.setHours(14, 0, 0, 0);
  const appointment = { id: 'a1', patientId: 'p1', professionalUserId: 'u9', professionalName: 'Dra. Antiga', patientConfirmedAt: '2026-12-22T15:00:00.000Z', startsAt: start.toISOString(), endsAt: new Date(start.getTime() + 3_600_000).toISOString(), status: 'planned', items: [] };
  const routes = (extra = {}): Routes => ({ 'GET /api/appointments': () => [{ ...appointment, ...extra }], 'GET /api/patients': () => [{ id: 'p1', fullName: 'Marina Alves' }], 'GET /api/professionals': () => [{ id: 'u1', name: 'Dra. Paula' }] });

  it('tem texto próprio no calendário e no detalhe, e mostra quem atende mesmo fora da equipe', async () => {
    stubSession('professional', routes());
    renderAt('/agenda');
    const event = await screen.findByTitle('Marina Alves · Agendado · Confirmado pelo paciente');
    expect(event).toHaveTextContent('Confirmado pelo paciente');
    await userEvent.setup().click(event);
    const dialog = await screen.findByRole('dialog', { name: 'Editar agendamento' });
    expect(within(dialog).getByRole('group', { name: 'Situação do agendamento' })).toHaveTextContent(/Agendado.*Confirmado pelo paciente.*em 22\/12\/2026/);
    expect(within(dialog).getByRole('combobox', { name: 'Quem atende (opcional)' })).toHaveTextContent('Dra. Antiga');
  });

  it('depois do atendimento, o que aparece é "Atendimento realizado"', async () => {
    stubSession('professional', routes({ status: 'confirmed' }));
    renderAt('/agenda');
    const event = await screen.findByTitle('Marina Alves · Atendimento realizado');
    expect(event).not.toHaveTextContent('Confirmado pelo paciente');
  });
});
