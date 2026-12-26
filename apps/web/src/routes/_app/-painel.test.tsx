import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ClinicRole } from '../../lib/permissions';
import { renderAt, reply, stubSession, type Routes } from '../../test-session';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const TODAY = '/api/dashboard/today';
const at = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
const slot = (id: string, name: string, start: number, extra: object = {}) => ({
  appointmentId: id, startsAt: at(start), endsAt: at(start + 30), time: '10:00', patient: { id: `p-${id}`, name }, professional: { userId: 'u2', name: 'Dr. Caio' },
  procedures: [{ name: 'Limpeza', quantity: 2 }], status: 'planned', patientConfirmedAt: null, ...extra,
});
const todo = [
  { type: 'appointment_confirmations', count: 3, target: { area: 'appointments', view: 'confirmations' }, date: '2026-03-10', isTomorrow: true },
  { type: 'site_opportunities', count: 1, target: { area: 'opportunities', stage: 'new', origin: 'site' } },
  { type: 'overdue_appointments', count: 2, target: { area: 'appointments', view: 'overdue', from: '2026-02-01' } },
  { type: 'expenses_due', count: 2, target: { area: 'expenses', status: 'open' } },
  { type: 'overdue_installments', count: 3, target: { area: 'receivables', status: 'overdue' }, amountCents: 45_000 },
  { type: 'radar_open_balance', count: 4, target: { area: 'recovery', list: 'open_balance' } },
  { type: 'tipo_do_futuro', count: 9, target: {} },
];
const day = (data: object = {}) => ({ date: '2026-03-09', timeZone: 'America/Sao_Paulo', agenda: [], todo: [], unavailable: [], ...data });
const used: Routes = {
  'GET /api/patients': () => [{ id: 'p1', fullName: 'Marina Alves' }],
  'GET /api/procedures': () => [{ id: 'pr1', name: 'Limpeza', durationMinutes: 30, priceCents: 100 }],
  'GET /api/appointments': () => [{ id: 'a1', patientId: 'p1', startsAt: at(-3000), endsAt: at(-2970), status: 'confirmed', items: [] }],
};
const open = (data: object, role: ClinicRole = 'admin', routes: Routes = {}) => { const session = stubSession(role, { ...used, [`GET ${TODAY}`]: () => day(data), ...routes }); renderAt('/'); return session; };

describe('Painel do dia', () => {
  it('lista o que fazer na ordem da API, cada um com o destino já filtrado', async () => {
    open({ todo });
    const section = await screen.findByRole('region', { name: 'O que fazer agora' });
    expect((await within(section).findAllByRole('link')).map((link) => link.getAttribute('href'))).toEqual([
      '/agenda?aba=confirmar', '/oportunidades?etapa=new&origem=site', '/agenda?vencidos=2026-02-01', '/financeiro?tab=expenses&scope=open', '/financeiro?tab=receivables&due=overdue', '/radar?lista=open_balance',
    ]);
    expect(section).toHaveTextContent('3horários de amanhã para confirmar');
    expect(section).toHaveTextContent('1pessoa pediu contato pelo site');
    expect(section).toHaveTextContent(/3parcelas atrasadas.*Faltam R\$\s450,00\./);
    expect(section).toHaveTextContent('O mais antigo é de 1 de fevereiro.');
  });

  it('destaca agora e o próximo, com quem atende, procedimento e confirmação', async () => {
    open({ agenda: [slot('1', 'Ana', -10, { patientConfirmedAt: at(-600) }), slot('2', 'Bia', 40), slot('3', 'Caio', 100, { status: 'cancelled' })] });
    const agenda = await screen.findByRole('region', { name: 'Agenda de hoje' });
    const [now, next, off] = await within(agenda).findAllByRole('listitem');
    expect(now).toHaveAttribute('aria-current', 'time');
    expect(now).toHaveTextContent(/Agora.*Ana.*Limpeza ×2, com Dr\. Caio.*Confirmou presença/);
    expect(next).toHaveTextContent(/Próximo, em 40 min.*Bia.*Não confirmou/);
    expect(off).toHaveTextContent('Cancelado');
  });

  it('nada a fazer é um estado bom', async () => {
    open({ agenda: [slot('2', 'Bia', 40)] });
    expect(await screen.findByText('Tudo em dia')).toBeInTheDocument();
    expect(screen.getByText('Nada pendente. O próximo horário é às 10:00, com Bia.')).toBeInTheDocument();
  });

  it('a recepção vê quem deve, sem totais; o profissional não vê dinheiro', async () => {
    open({ payments: { receivables: [{ patientId: 'p1', name: 'Marina Alves', balanceCents: 34_000 }] } }, 'reception');
    const money = await screen.findByRole('region', { name: 'A receber de quem foi atendido hoje' });
    expect(money).not.toHaveTextContent('Recebido hoje');
    expect(within(money).getByRole('link', { name: 'Cobrar Marina Alves' })).toHaveAttribute('href', '/financeiro?q=Marina+Alves&filter=pending');
    cleanup();
    open({}, 'professional');
    await screen.findByText('Tudo em dia');
    expect(screen.queryByText(/Recebido hoje|A receber/)).not.toBeInTheDocument();
  });

  it('diz o que não carregou, mantém o resto e tenta de novo', async () => {
    let failing = true;
    open({}, 'admin', { [`GET ${TODAY}`]: () => failing ? day({ todo: todo.slice(0, 1), unavailable: ['payments', 'radar'] }) : day({ todo: todo.slice(0, 1) }) });
    expect(await screen.findByText(/Não foi possível carregar os valores de hoje e o radar\. O resto está certo\./)).toBeInTheDocument();
    expect(screen.getByText('horários de amanhã para confirmar')).toBeInTheDocument();
    failing = false;
    await userEvent.setup().click(screen.getByRole('button', { name: 'Tentar de novo' }));
    await waitFor(() => expect(screen.queryByText(/Não foi possível carregar/)).not.toBeInTheDocument());
  });

  it('com falha e nada a mostrar, não diz que está tudo em dia', async () => {
    open({ unavailable: ['agenda'], agenda: undefined });
    expect(await screen.findByText(/Pode haver algo a fazer que não aparece aqui/)).toBeInTheDocument();
    expect(screen.queryByText('Tudo em dia')).not.toBeInTheDocument();
    expect(screen.getByText(/Não foi possível carregar os horários de hoje/)).toBeInTheDocument();
  });

  it('se o painel inteiro falhar, a agenda continua a um toque', async () => {
    open({}, 'admin', { [`GET ${TODAY}`]: () => reply(500, { error: 'Falhou.' }) });
    const agenda = await screen.findByRole('region', { name: 'Agenda de hoje' }, { timeout: 5000 });
    expect(await within(agenda).findByRole('link', { name: 'Abrir agenda' }, { timeout: 5000 })).toHaveAttribute('href', '/agenda');
  });

  it('clínica nova começa pelos primeiros passos', async () => {
    open({}, 'admin', { 'GET /api/patients': () => [], 'GET /api/procedures': () => [], 'GET /api/appointments': () => [] });
    const steps = await screen.findByRole('region', { name: 'Comece por aqui' });
    expect(within(steps).getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual(['/procedimentos/novo', '/pacientes/novo', '/agenda']);
    expect(screen.queryByText('Tudo em dia')).not.toBeInTheDocument();
  });
});

describe('Navegação', () => {
  it('põe o uso diário primeiro e agrupa cadastros e clínica', async () => {
    open({});
    const menu = await screen.findByRole('navigation', { name: 'Menu principal' });
    await within(menu).findByRole('link', { name: 'Radar' });
    expect(within(menu).getAllByRole('link').slice(0, 8).map((link) => link.textContent)).toEqual(['Visão geral', 'Pacientes', 'Agenda', 'Recepção', 'Oportunidades', 'Radar', 'Financeiro', 'Documentos']);
    expect(within(within(menu).getByRole('group', { name: 'Clínica' })).getAllByRole('link').map((link) => link.textContent)).toEqual(['Site da clínica', 'Planos Clínicare', 'Configurações']);
    const dock = screen.getByRole('navigation', { name: 'Atalhos principais' });
    expect(within(dock).getAllByRole('link').map((link) => link.getAttribute('aria-label'))).toEqual(['Visão geral', 'Pacientes', 'Agenda', 'Oportunidades', 'Financeiro']);
  });

  it.each([['admin', 'Recebimentos, a receber, visão do mês, despesas e repasse da equipe.'], ['reception', 'Pagamentos de acompanhamentos e avulsos, e quem ainda falta pagar.']] as const)('intitula o Financeiro para %s', async (role, subtitle) => {
    stubSession(role);
    renderAt('/financeiro');
    expect(await screen.findByText(subtitle)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Financeiro', level: 1 })).toBeInTheDocument();
  });
});
