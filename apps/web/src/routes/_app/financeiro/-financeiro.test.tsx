import '@testing-library/jest-dom/vitest';
import { onlineManager, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ClinicRole } from '@/lib/permissions';
import { commissionSummaryQuery, useCancelAttendance, useCancelFollowup, useConfirmAppointment, useCreateAttendance, useCreatePayment } from '@/lib/queries';
import { createQueryClient } from '@/router';
import { renderAt, reply, stubSession, type Routes } from '@/test-session';
import { subscriptionFor } from '@/test-subscription';

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-23T15:00:00Z') }); });
afterEach(() => { cleanup(); onlineManager.setOnline(true); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const money = (text: string) => new RegExp(text.replace(/[.$]/g, '\\$&').replace(' ', '\\s'));
const payment = (id: string, amountCents: number, day: string, extra = {}) => ({ id, amountCents, method: 'pix', installments: 1, receivedAt: `${day}T15:00:00Z`, ...extra });
const followup = (id: string, patientId: string, offerName: string, priceCents: number, payments: unknown[] = [], extra = {}) => ({ id, patientId, offerType: 'plan', offerName, status: 'active', priceCents, payments, items: [], contracts: [], anamneses: [], ...extra });
const followups = [
  followup('f1', 'p1', 'Plano Pele', 50000, [payment('pay1', 10000, '2026-11-10'), payment('pay2', 5000, '2026-12-12', { method: 'credit_card', installments: 3 })]),
  followup('f2', 'p2', 'Combo Verão', 30000, [payment('pay3', 30000, '2026-12-01')]),
  followup('f3', 'p2', 'Plano Antigo', 77700, [], { status: 'cancelled' }),
];
const group = (attendances: number, valueCents: number, releasedCents: number, pendingCents: number, withoutValue = 0) => ({ attendances, valueCents, releasedCents, pendingCents, withoutValue });
const totals = (receivedCents: number, expensesCents: number) => ({ receivedCents, expensesCents, balanceCents: receivedCents - expensesCents });
const change = (currentCents: number, previousCents: number, percent: number | null) => ({ currentCents, previousCents, changeCents: currentCents - previousCents, percent });
const months = ['2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12'];
const report = {
  month: '2026-12', ...totals(120000, 40000),
  periods: { inProgress: true, current: { from: '2026-12-01', to: '2026-12-23' }, previous: { from: '2026-11-01', to: '2026-11-23' } },
  comparison: { received: change(120000, 100000, 20), expenses: change(40000, 0, null), balance: change(80000, 100000, -20) },
  series: months.map((month) => ({ month, ...(month === '2026-12' ? totals(120000, 40000) : month === '2026-11' ? totals(150000, 0) : totals(0, 0)) })),
  receivableCents: 35000, openExpenses: { count: 3, amountCents: 90000, overdueCount: 1, overdueCents: 20000 },
};
const expense = (id: string, description: string, amountCents: number, dueOn: string, paidOn: string | null = null) => ({ id, description, category: 'rent', amountCents, dueOn, paidOn, overdue: !paidOn && dueOn < '2026-12-23', createdAt: '2026-12-01T10:00:00Z', updatedAt: '2026-12-01T10:00:00Z' });
const rent = expense('e1', 'Aluguel da sala', 150000, '2026-12-10'), gloves = expense('e2', 'Luvas', 8000, '2026-12-28'), light = expense('e3', 'Energia', 20000, '2026-12-05', '2026-12-04'), old = expense('e4', 'Contador', 30000, '2026-11-20');
const summary = {
  month: '2026-12', totals: [{ userId: 'u1', name: 'Ana Souza', ...group(4, 80000, 50000, 30000, 1), commissionCents: 20000 }],
  withoutRate: [{ userId: 'u2', name: 'Caio Lima', ...group(2, 30000, 10000, 20000) }], withoutProfessional: group(3, 45000, 0, 45000),
};
const rates = [
  { userId: 'u1', name: 'Ana Souza', role: 'professional', active: true, rates: [{ startsOn: '2026-06-01', basisPoints: 3750 }, { startsOn: '2026-12-01', basisPoints: 4000 }] },
  { userId: 'u2', name: 'Caio Lima', role: 'professional', active: true, rates: [] },
];
const base: Routes = {
  'GET /api/patients': () => [{ id: 'p1', fullName: 'Marina Álves', phone: '85912345678' }, { id: 'p2', fullName: 'João Dias', phone: '85987654321' }],
  'GET /api/followups': () => followups,
  'GET /api/finance/report': () => report,
  'GET /api/finance/expenses': () => [light, rent, gloves],
  'GET /api/finance/commissions': () => summary,
  'GET /api/finance/commission-rates': () => rates,
};
const deniedToReception = [/ \/api\/finance/, / \/api\/clinic\/profile/];
const stub = (role: ClinicRole, routes: Routes = {}) => stubSession(role, { ...base, ...routes }, role === 'reception' ? deniedToReception : []);
/** Como a API: sem mês, só as em aberto. */
function serveExpenses(byScope: Record<string, unknown[]>) {
  const original = globalThis.fetch;
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const response = await original(url, init);
    if (!url.startsWith('/api/finance/expenses?')) return response;
    const search = new URLSearchParams(url.split('?')[1]);
    return new Response(JSON.stringify(byScope[search.get('month') ?? 'open'] ?? []), { status: 200 });
  });
}

describe('Recebimentos', () => {
  it('a recepção vê o saldo de cada um, sem os totais da clínica nem as abas do financeiro completo', async () => {
    const { refused, called } = stub('reception');
    renderAt('/financeiro?tab=overview');
    const row = await screen.findByRole('article', { name: 'Marina Álves' });
    expect(row).toHaveTextContent(/Falta receberR\$\s350,00/);
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Recebimentos', 'A receber']);
    // 350,00 é o único saldo; o recebido de todos somaria 450,00, e o contratado, 800,00 ou 1.577,00.
    expect(document.body.textContent).not.toMatch(/450,00|800,00|1\.577,00/);
    expect(screen.queryByText(/A receber hoje|Já recebido/)).not.toBeInTheDocument();
    expect(refused).toEqual([]);
    expect(called('GET', '/api/finance/report')).toHaveLength(0);
  });

  it('o administrador vê os totais e as cinco abas; cancelado não conta como a receber', async () => {
    stub('admin');
    renderAt('/financeiro');
    expect(await screen.findByText('A receber hoje')).toBeInTheDocument();
    expect(screen.getByText('A receber hoje').parentElement).toHaveTextContent(money('R$ 350,00'));
    expect(screen.getByText('Já recebido, em todos os meses').parentElement).toHaveTextContent(money('R$ 450,00'));
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Recebimentos', 'A receber', 'Visão do mês', 'Despesas', 'Repasse']);
    const cancelled = screen.getByText('Plano: Plano Antigo').closest('article')!;
    expect(cancelled).toHaveTextContent('Cancelado');
    expect(within(cancelled).queryByRole('button', { name: 'Registrar pagamento' })).not.toBeInTheDocument();
  });

  it('busca sem acento e por telefone, e combina com o filtro', async () => {
    stub('reception');
    const user = userEvent.setup(), router = renderAt('/financeiro');
    const search = await screen.findByRole('searchbox', { name: 'Buscar paciente' });
    await screen.findByRole('article', { name: 'Marina Álves' });
    await user.type(search, 'alves');
    expect(await screen.findByRole('article', { name: 'Marina Álves' })).toBeInTheDocument();
    expect(screen.queryByRole('article', { name: 'João Dias' })).not.toBeInTheDocument();
    expect(router.state.location.search).toEqual({ q: 'alves' });
    await user.clear(search);
    await user.type(search, '98765');
    expect(await screen.findAllByRole('article', { name: 'João Dias' })).toHaveLength(2);
    await user.click(screen.getByRole('button', { name: 'Em aberto' }));
    expect(screen.getByText(/Nada encontrado para “98765” neste filtro/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Ver todos' }));
    expect(await screen.findByRole('article', { name: 'Marina Álves' })).toBeInTheDocument();
  });

  it('cada pagamento leva ao próprio recibo', async () => {
    stub('reception');
    renderAt('/financeiro');
    const list = await screen.findByRole('list', { name: 'Pagamentos de Plano Pele' });
    expect(within(list).getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      expect.stringMatching(/50,00 em 12\/12\/2026, Cartão de crédito em 3 parcelas/), expect.stringMatching(/100,00 em 10\/11\/2026, Pix/),
    ]);
    expect(within(list).getAllByRole('link')[0]).toHaveAttribute('href', '/financeiro/recibo/pay2');
  });
});

describe('plano sem o financeiro completo', () => {
  it.each(['overview', 'expenses', 'commissions'])('a aba %s mostra o aviso e não consulta a API', async (tab) => {
    const { calls } = stub('admin', { 'GET /api/saas/subscription': () => subscriptionFor('standard') });
    const user = userEvent.setup();
    renderAt(`/financeiro?tab=${tab}`);
    expect(await screen.findByRole('heading', { name: 'Recurso Pró' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Conheça os planos' })).toBeInTheDocument();
    expect(calls.filter(({ url }) => url.startsWith('/api/finance'))).toEqual([]);
    await user.click(screen.getByRole('tab', { name: 'Recebimentos' }));
    expect(await screen.findAllByRole('button', { name: 'Registrar pagamento' })).not.toHaveLength(0);
  });
});

describe('Visão do mês', () => {
  it('separa o mês da posição de hoje e explica a comparação', async () => {
    stub('admin');
    renderAt('/financeiro?tab=overview');
    const result = await screen.findByRole('region', { name: 'Resultado do mês' });
    expect(await within(result).findByText(/Dezembro ainda não terminou: a comparação é de 1 a 23 de dezembro com 1 a 23 de novembro/)).toBeInTheDocument();
    expect(result).toHaveTextContent(/200,00 a mais que no mesmo trecho de novembro \(20%\)/);
    expect(result).toHaveTextContent(/400,00 a mais: não houve despesa paga no mesmo trecho de novembro\./);
    expect(result).not.toHaveTextContent(/Infinity|∞|\(0%\)/);
    expect(result).not.toHaveTextContent('A receber');
    const today = screen.getByRole('region', { name: 'Como está hoje' });
    expect(today).toHaveTextContent(/23 de dezembro de 2026\. Não muda com o mês escolhido/);
    expect(today).toHaveTextContent(/3 contas a pagar\. 1 vencida, R\$\s200,00/);
    expect(within(today).getByRole('link', { name: 'Ver despesas em aberto' })).toHaveAttribute('href', '/financeiro?tab=expenses&scope=open');
    expect(within(result).getByRole('img', { name: /Os mesmos valores estão na tabela/ })).toBeInTheDocument();
    expect(within(within(result).getByRole('table', { hidden: true })).getAllByRole('row', { hidden: true })).toHaveLength(13);
  });

  it('navega para trás e não passa do mês atual', async () => {
    const { calls } = stub('admin');
    const user = userEvent.setup();
    renderAt('/financeiro?tab=overview');
    expect(await screen.findByRole('button', { name: 'Próximo mês: janeiro de 2027' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Mês anterior: novembro de 2026' }));
    expect(await screen.findByRole('heading', { name: 'Novembro de 2026' })).toBeInTheDocument();
    await waitFor(() => expect(calls.some(({ url }) => url === '/api/finance/report?month=2026-11')).toBe(true));
    await user.click(screen.getByRole('button', { name: 'Ir para o mês atual' }));
    expect(await screen.findByRole('heading', { name: 'Dezembro de 2026' })).toBeInTheDocument();
  });

  it('no primeiro uso orienta; em falha deixa tentar de novo', async () => {
    const nothing = { ...report, ...totals(0, 0), series: months.map((month) => ({ month, ...totals(0, 0) })), receivableCents: 0, openExpenses: { count: 0, amountCents: 0, overdueCount: 0, overdueCents: 0 } };
    stub('admin', { 'GET /api/finance/report': () => nothing });
    renderAt('/financeiro?tab=overview');
    expect(await screen.findByRole('link', { name: 'Registrar uma despesa' })).toHaveAttribute('href', '/financeiro?tab=expenses');
    cleanup();
    stub('admin', { 'GET /api/finance/report': () => reply(500, { error: 'Ocorreu um erro inesperado.' }) });
    renderAt('/financeiro?tab=overview');
    expect(await screen.findByRole('alert')).toHaveTextContent('Ocorreu um erro inesperado.');
    expect(screen.getByRole('button', { name: 'Tentar novamente' })).toBeInTheDocument();
  });
});

describe('Despesas', () => {
  it('filtra o mês, destaca vencidas e avisa das vencidas de outros meses', async () => {
    stub('admin');
    serveExpenses({ '2026-12': [light, rent, gloves], open: [old, rent, gloves] });
    const user = userEvent.setup();
    renderAt('/financeiro?tab=expenses');
    const list = await screen.findByRole('list', { name: 'Lista de despesas' });
    const rows = () => within(screen.getByRole('list', { name: 'Lista de despesas' })).getAllByRole('listitem').map((row) => row.textContent);
    expect(within(list).getAllByRole('listitem')).toHaveLength(3);
    expect(rows()[0]).toContain('Paga em 04/12/2026');
    expect(rows()[1]).toContain('Vencida há 13 dias');
    expect(rows()[2]).toContain('Vence em 5 dias');
    expect(await screen.findByText('1 conta vencida')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Pagas' }));
    await waitFor(() => expect(rows()).toHaveLength(1));
    await user.click(screen.getByRole('button', { name: 'Ver todas em aberto' }));
    await waitFor(() => expect(rows().map((row) => /Contador|Aluguel|Luvas/.exec(row!)?.[0])).toEqual(['Contador', 'Aluguel', 'Luvas']));
  });

  it('cria com centavos exatos, mostrando os erros em cada campo', async () => {
    const { called } = stub('admin', { 'POST /api/finance/expenses': () => reply(201, gloves) });
    const user = userEvent.setup();
    renderAt('/financeiro?tab=expenses');
    await user.click(await screen.findByRole('button', { name: 'Nova despesa' }));
    const dialog = await screen.findByRole('dialog', { name: 'Nova despesa' });
    await user.click(within(dialog).getByRole('button', { name: 'Registrar despesa' }));
    expect(within(dialog).getByLabelText('Descrição')).toHaveAccessibleDescription('Diga o que é a despesa.');
    await waitFor(() => expect(within(dialog).getByLabelText('Descrição')).toHaveFocus());
    expect(within(dialog).getByLabelText('Categoria')).toBeInvalid();
    expect(called('POST', '/api/finance/expenses')).toHaveLength(0);
    await user.type(within(dialog).getByLabelText('Descrição'), 'Luvas');
    await user.selectOptions(within(dialog).getByLabelText('Categoria'), 'supplies');
    await user.type(within(dialog).getByLabelText('Valor (R$)'), '1.150,15');
    await user.click(within(dialog).getByRole('checkbox', { name: 'Já foi paga' }));
    await user.click(within(dialog).getByRole('button', { name: 'Registrar despesa' }));
    await waitFor(() => expect(called('POST', '/api/finance/expenses')[0]?.body).toEqual({ description: 'Luvas', category: 'supplies', amountCents: 115015, dueOn: '2026-12-23', paidOn: '2026-12-23', id: expect.stringMatching(/^[\da-f-]{36}$/) }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('marca paga com data, desfaz e exclui com motivo', async () => {
    const { called } = stub('admin', {
      'PATCH /api/finance/expenses/e1/payment': () => rent, 'PATCH /api/finance/expenses/e3/payment': () => light, 'DELETE /api/finance/expenses/e2': () => ({ id: 'e2', deletedAt: '2026-12-23T15:00:00Z' }),
    });
    const user = userEvent.setup();
    renderAt('/financeiro?tab=expenses');
    await user.click(await screen.findByRole('button', { name: 'Marcar como paga: Aluguel da sala' }));
    let dialog = await screen.findByRole('dialog', { name: 'Marcar como paga' });
    const date = within(dialog).getByLabelText('Paga em');
    await user.clear(date);
    await user.type(date, '2026-12-24');
    await user.click(within(dialog).getByRole('button', { name: 'Marcar como paga' }));
    expect(date).toHaveAccessibleDescription(/não pode ser no futuro/);
    await user.clear(date);
    await user.type(date, '2026-12-11');
    await user.click(within(dialog).getByRole('button', { name: 'Marcar como paga' }));
    await waitFor(() => expect(called('PATCH', '/api/finance/expenses/e1/payment')[0]?.body).toEqual({ paid: true, paidOn: '2026-12-11' }));

    await user.click(await screen.findByRole('button', { name: 'Desfazer pagamento de Energia' }));
    dialog = await screen.findByRole('dialog', { name: 'Desfazer o pagamento?' });
    await user.click(within(dialog).getByRole('button', { name: 'Desfazer pagamento' }));
    await waitFor(() => expect(called('PATCH', '/api/finance/expenses/e3/payment')[0]?.body).toEqual({ paid: false }));

    await user.click(await screen.findByRole('button', { name: 'Excluir Luvas' }));
    dialog = await screen.findByRole('dialog', { name: 'Excluir despesa' });
    await user.click(within(dialog).getByRole('button', { name: 'Excluir despesa' }));
    expect(within(dialog).getByLabelText('Motivo')).toHaveAccessibleDescription('Diga por que está excluindo.');
    expect(called('DELETE', '/api/finance/expenses/e2')).toHaveLength(0);
    await user.type(within(dialog).getByLabelText('Motivo'), 'duplicada');
    await user.click(within(dialog).getByRole('button', { name: 'Excluir despesa' }));
    await waitFor(() => expect(called('DELETE', '/api/finance/expenses/e2')[0]?.body).toEqual({ reason: 'duplicada' }));
  });
});

describe('Repasse', () => {
  it('mostra recebido, falta pagar e repasse por pessoa, e o que entrou sem gerar repasse', async () => {
    stub('admin');
    renderAt('/financeiro?tab=commissions');
    const table = await screen.findByRole('table', { name: 'Repasse por pessoa em dezembro de 2026' });
    const row = within(table).getByRole('rowheader', { name: /Ana Souza/ }).closest('tr')!;
    expect(row).toHaveTextContent(/4 sessões no valor de R\$\s800,00 \(1 sem preço\)/);
    expect(within(row).getAllByRole('cell').slice(0, 3).map((cell) => cell.textContent)).toEqual([expect.stringMatching(/500,00/), expect.stringMatching(/300,00/), expect.stringMatching(/200,00/)]);
    expect(screen.getByText(/recebe conforme o paciente paga: se ele pagou metade, conta metade/)).toHaveTextContent(/atrasado entra no mês em que chega; pagamento adiantado, no mês da sessão.*cálculo para a sua gestão/);
    expect(document.body).not.toHaveTextContent(/mesmo que o paciente ainda não tenha pago/);
    expect(screen.getByText(/os pacientes ainda não pagaram/)).toHaveTextContent(/300,00 destas sessões\. Quando pagarem, a parte de cada pessoa entra no mês do pagamento/);
    const outside = screen.getByRole('region', { name: 'Fora do total acima' });
    expect(outside).toHaveTextContent(/Caio LimaR\$\s100,00 recebidos sem gerar repasse2 sessões no valor de R\$\s300,00, em dias sem percentual/);
    expect(outside).toHaveTextContent(/Sem profissionalNada recebido no mês3 sessões no valor de R\$\s450,00, sem o registro de quem atendeu/);
    expect(screen.getAllByRole('link', { name: 'Ver sessões de Ana Souza' })[0]).toHaveAttribute('href', '/financeiro/repasse/u1?month=2026-12');
    const own = await screen.findByRole('list', { name: 'Percentuais de Ana Souza' });
    expect(within(own).getAllByRole('listitem').map((item) => item.textContent)).toEqual(['40% a partir de 01/12/2026', '37,5% de 01/06/2026 a 30/11/2026']);
  });

  it('mudar daqui em diante grava direto; mexer no passado exige confirmação', async () => {
    const { called } = stub('admin', { 'PUT /api/finance/commission-rates/u1/2026-11-15': () => ({}), 'PUT /api/finance/commission-rates/u1/2026-12-23': () => ({}) });
    const user = userEvent.setup();
    renderAt('/financeiro?tab=commissions');
    await user.click(await screen.findByRole('button', { name: 'Mudar percentual de Ana Souza' }));
    let dialog = await screen.findByRole('dialog', { name: 'Mudar percentual' });
    expect(within(dialog).getByLabelText('Vale a partir de')).toHaveValue('2026-12-23');
    await user.type(within(dialog).getByLabelText('Percentual (%)'), '37,555');
    await user.click(within(dialog).getByRole('button', { name: 'Salvar percentual' }));
    expect(within(dialog).getByLabelText('Percentual (%)')).toHaveAccessibleDescription(/até 2 casas/);
    await user.type(within(dialog).getByLabelText('Percentual (%)'), '{Backspace}');
    expect(dialog).toHaveTextContent('As anteriores continuam como estão.');
    await user.click(within(dialog).getByRole('button', { name: 'Salvar percentual' }));
    await waitFor(() => expect(called('PUT', '/api/finance/commission-rates/u1/2026-12-23')[0]?.body).toEqual({ basisPoints: 3755 }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await user.click(await screen.findByRole('button', { name: 'Mudar percentual de Ana Souza' }));
    dialog = await screen.findByRole('dialog', { name: 'Mudar percentual' });
    await user.type(within(dialog).getByLabelText('Percentual (%)'), '35');
    const start = within(dialog).getByLabelText('Vale a partir de');
    await user.clear(start);
    await user.type(start, '2026-11-15');
    expect(within(dialog).getByRole('note')).toHaveTextContent(/desde 15 de novembro de 2026 até 30 de novembro de 2026.*contavam com 37,5%/);
    await user.click(within(dialog).getByRole('button', { name: 'Salvar percentual' }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Isso muda o passado.');
    expect(called('PUT', '/api/finance/commission-rates/u1/2026-11-15')).toHaveLength(0);
    await user.click(within(dialog).getByRole('button', { name: 'Mudar o passado' }));
    await waitFor(() => expect(called('PUT', '/api/finance/commission-rates/u1/2026-11-15')[0]?.body).toEqual({ basisPoints: 3500 }));
  });

  it('o primeiro percentual já sugere o começo do mês', async () => {
    stub('admin');
    const user = userEvent.setup();
    renderAt('/financeiro?tab=commissions');
    const define = (await screen.findAllByRole('button', { name: 'Definir percentual de Caio Lima' }))[0]!;
    await waitFor(() => expect(define).toBeEnabled());
    await user.click(define);
    const dialog = await screen.findByRole('dialog', { name: 'Definir percentual' });
    expect(within(dialog).getByLabelText('Vale a partir de')).toHaveValue('2026-12-01');
    expect(dialog).toHaveTextContent('As que estavam sem percentual nesse período passam a contar.');
  });

  it('mês sem nada a repassar explica os dois motivos, na lista e no detalhe', async () => {
    const nothing = group(0, 0, 0, 0);
    stub('admin', {
      'GET /api/finance/commissions': () => ({ month: '2026-12', totals: [], withoutRate: [], withoutProfessional: nothing }),
      'GET /api/finance/commissions/u1': () => ({ month: '2026-12', userId: 'u1', name: 'Ana Souza', summary: { ...nothing, commissionCents: 0 }, lines: [] }),
    });
    renderAt('/financeiro?tab=commissions');
    expect((await screen.findByRole('heading', { name: 'Nada para repassar em dezembro de 2026' })).parentElement).toHaveTextContent('Nenhuma sessão foi feita no mês e nenhum pagamento de sessão já feita entrou.');
    cleanup();
    renderAt('/financeiro/repasse/u1?month=2026-12');
    expect(await screen.findByRole('heading', { name: 'Nada para repassar em dezembro de 2026' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Imprimir/ })).not.toBeInTheDocument();
  });

  it('explica a diferença quando recebido e falta pagar não somam o valor das sessões', async () => {
    stub('admin', { 'GET /api/finance/commissions': () => ({ ...summary, totals: [{ userId: 'u1', name: 'Ana Souza', ...group(2, 50000, 12500, 7500), commissionCents: 5000 }] }) });
    renderAt('/financeiro?tab=commissions');
    expect(await screen.findByText(/a diferença já tinha sido paga em meses anteriores ou é de sessão sem cobrança/)).toBeInTheDocument();
    cleanup();
    stub('admin');
    renderAt('/financeiro?tab=commissions');
    await screen.findByRole('table');
    expect(screen.queryByText(/a diferença já tinha sido paga/)).not.toBeInTheDocument();
  });

  it('sem ninguém com percentual, o aviso não fala de um total que não existe', async () => {
    stub('admin', { 'GET /api/finance/commissions': () => ({ ...summary, totals: [] }) });
    renderAt('/financeiro?tab=commissions');
    expect(await screen.findByRole('region', { name: 'Sem repasse calculado' })).toHaveTextContent(/100,00 recebidos sem gerar repasse/);
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('o detalhe separa a sessão antiga paga agora e mostra os números como vieram da API', async () => {
    const line = (attendanceId: string, date: string, patientName: string, cents: [number | null, number | null, number | null], basisPoints: number | null, commissionCents: number | null) =>
      ({ attendanceId, date, patientName, procedureName: 'Peeling', valueCents: cents[0], releasedCents: cents[1], pendingCents: cents[2], basisPoints, commissionCents });
    stub('admin', { 'GET /api/finance/commissions/u1': () => ({
      // O resumo difere da soma das linhas em 1 centavo de propósito: a tela não recalcula.
      month: '2026-12', userId: 'u1', name: 'Ana Souza', summary: { ...group(6, 100001, 45001, 35001, 1), commissionCents: 12001 },
      lines: [
        line('a0', '2025-12-30', 'Lia', [20000, 5000, 5000], 4000, 2000), line('a1', '2026-12-03', 'Marina', [20000, 20000, 0], 4000, 8000), line('a2', '2026-12-04', 'João', [null, null, null], 4000, null),
        line('a3', '2026-12-05', 'Rita', [20000, 10000, 10000], null, null), line('a4', '2026-12-06', 'Davi', [20000, 0, 20000], 4000, 0), line('a5', '2026-12-07', 'Nina', [20000, 10000, 10000], 4000, 4000),
      ],
    }) });
    const print = vi.fn();
    vi.stubGlobal('print', print);
    const user = userEvent.setup();
    renderAt('/financeiro/repasse/u1?month=2026-12');
    const sheet = await screen.findByRole('article', { name: 'Repasse de Ana Souza em dezembro de 2026' });
    const figure = (label: string) => within(sheet).getByText(label, { selector: 'dt' }).parentElement;
    expect(figure('Repasse')).toHaveTextContent(money('R$ 120,01'));
    expect(figure('Recebido no mês')).toHaveTextContent(money('R$ 450,01'));
    expect(figure('Falta o paciente pagar')).toHaveTextContent(money('R$ 350,01'));
    expect(figure('Valor das 6 sessões listadas')).toHaveTextContent(money('R$ 1.000,01'));

    const [, earlier, own] = within(sheet).getAllByRole('rowgroup');
    expect(within(earlier!).getByRole('rowheader')).toHaveTextContent('Sessões de meses anteriores, com pagamento em dezembro');
    expect(earlier).toHaveTextContent('30/12/25');
    expect(earlier).toHaveTextContent('Outra parte já tinha sido paga antes.');
    expect(within(own!).getByRole('rowheader')).toHaveTextContent('Sessões feitas em dezembro');
    expect(own).not.toHaveTextContent('Outra parte já tinha sido paga antes.');
    const row = (name: string) => within(sheet).getByText(name).closest('tr');
    expect(row('Marina')).toHaveTextContent(/Paga inteira no mês: R\$\s200,00\./);
    expect(row('Nina')).toHaveTextContent(/Recebido no mês R\$\s100,00, de R\$\s200,00\. Falta pagar R\$\s100,00\./);
    expect(row('Davi')).toHaveTextContent(/Nada recebido no mês\. Falta pagar R\$\s200,00\./);
    expect(row('João')).toHaveTextContent('Sem preço gravado.');
    expect(row('Rita')).toHaveTextContent('sem percentual');
    expect(sheet).toHaveTextContent('“Falta pagar” é só das sessões desta lista, até hoje.');
    expect(sheet).toHaveTextContent('1 sessão não tem preço gravado e não entra no repasse.');
    expect(sheet).toHaveTextContent('1 sessão foi feita em dias sem percentual definido: o que o paciente paga dela não gera repasse.');
    await user.click(screen.getByRole('button', { name: 'Imprimir ou salvar em PDF' }));
    expect(print).toHaveBeenCalledOnce();
  });

  it.each([
    ['registrar pagamento', () => useCreatePayment(), { followupId: 'f1', amountCents: 100, method: 'pix' }],
    ['registrar atendimento', () => useCreateAttendance(), {}],
    ['confirmar agendamento', () => useConfirmAppointment(), { id: 'x' }],
    ['cancelar atendimento', () => useCancelAttendance(), { id: 'x', reason: 'engano' }],
    ['cancelar acompanhamento', () => useCancelFollowup(), { followupId: 'x', reason: 'desistiu' }],
  ] as Array<[string, () => { mutateAsync: (variables: never) => Promise<unknown> }, unknown]>)('%s faz o repasse em cache ser relido', async (_, useAction, variables) => {
    const done = () => ({ id: 'novo' });
    stub('admin', { 'POST /api/payments': done, 'POST /api/attendances': done, 'POST /api/appointments/x/confirm': done, 'PATCH /api/attendances/x/cancel': done, 'POST /api/followups/x/cancel': done });
    const client = createQueryClient(), { queryKey } = commissionSummaryQuery('2026-12');
    client.setQueryData(queryKey, summary);
    const { result } = renderHook(useAction, { wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> });
    await result.current.mutateAsync(variables as never);
    expect(client.getQueryState(queryKey)?.isInvalidated).toBe(true);
  });

  it('a recepção não abre o detalhe do repasse', async () => {
    const { refused } = stub('reception');
    renderAt('/financeiro/repasse/u1');
    expect(await screen.findByRole('status', { name: 'Sem acesso' })).toBeInTheDocument();
    expect(refused).toEqual([]);
  });
});

describe('Recibo', () => {
  const receipt = {
    number: 'PAY1ABCD', paymentId: 'pay1', clinic: { name: 'Clínica Essenza', cnpj: '11222333000181', address: 'Rua das Flores, 10', phone: '8532321010', logoUrl: null },
    patient: { name: 'Marina Alves', cpf: '52998224725' }, offer: { type: 'plan', name: 'Plano Pele' },
    amountCents: 35000, amountInWords: 'trezentos e cinquenta reais', method: 'credit_card', installments: 2, receivedAt: '2026-12-12T15:00:00Z', date: '2026-12-12',
  };

  it('sai com clínica, paciente, valor por extenso, forma, data e número, em qualquer plano', async () => {
    stub('reception', { 'GET /api/payments/pay1/receipt': () => receipt, 'GET /api/saas/subscription': () => subscriptionFor('free') });
    renderAt('/financeiro/recibo/pay1');
    const sheet = await screen.findByRole('article', { name: 'Recibo PAY1ABCD' });
    for (const text of ['CNPJ 11.222.333/0001-81', 'Rua das Flores, 10', '(85) 3232-1010', 'Marina Alves, CPF 529.982.247-25', '(trezentos e cinquenta reais)', 'referente a Plano Pele.', 'Cartão de crédito em 2 parcelas', '12 de dezembro de 2026', 'Nº PAY1ABCD', 'não é documento fiscal']) expect(sheet).toHaveTextContent(text);
    expect(document.title).toBe('Recibo PAY1ABCD');
    expect(screen.queryByText(/vai sair sem/)).not.toBeInTheDocument();
  });

  it.each([['admin', true], ['reception', false]] as const)('faltando dado da clínica, %s é orientado', async (role, link) => {
    stub(role, { 'GET /api/payments/pay1/receipt': () => ({ ...receipt, clinic: { ...receipt.clinic, cnpj: null, phone: null }, patient: { name: 'Marina Alves', cpf: null } }) });
    renderAt('/financeiro/recibo/pay1');
    expect(await screen.findByText(/vai sair sem CNPJ e telefone da clínica/)).toBeInTheDocument();
    expect(screen.getByRole('article')).not.toHaveTextContent(/CPF|CNPJ/);
    const target = screen.queryByRole('link', { name: 'Completar os dados da clínica' });
    if (link) expect(target).toHaveAttribute('href', '/configuracoes?tab=clinic');
    else expect(target).toBeNull();
  });

  it('pagamento excluído e inexistente têm mensagem própria, sem botão de imprimir', async () => {
    stub('reception', { 'GET /api/payments/pay1/receipt': () => reply(409, { error: 'Pagamento excluído não tem recibo.', code: 'PAYMENT_DELETED' }), 'GET /api/payments/nada/receipt': () => reply(404, { error: 'Pagamento não encontrado.' }) });
    renderAt('/financeiro/recibo/pay1');
    expect(await screen.findByRole('alert')).toHaveTextContent('Este pagamento foi excluído');
    expect(screen.queryByRole('button', { name: /Imprimir/ })).not.toBeInTheDocument();
    cleanup();
    renderAt('/financeiro/recibo/nada');
    expect(await screen.findByRole('alert')).toHaveTextContent('Pagamento não encontrado');
  });
});

describe('Configurações > Dados da clínica', () => {
  it('mostra os erros por campo e salva', async () => {
    let profile: Record<string, string | null> = { name: 'Clínica Essenza', cnpj: null, address: null, phone: null };
    const { called } = stub('admin', { 'GET /api/clinic/profile': () => profile, 'PUT /api/clinic/profile': () => (profile = { name: 'Clínica Essenza', cnpj: '11222333000181', address: 'Rua A, 1', phone: '85912345678' }) });
    const user = userEvent.setup();
    renderAt('/configuracoes?tab=clinic');
    const panel = await screen.findByRole('region', { name: 'Dados da clínica' });
    expect(panel).toHaveTextContent('Estes dados aparecem no recibo');
    await user.type(await within(panel).findByLabelText('CNPJ'), '11222333000182');
    await user.click(within(panel).getByRole('button', { name: 'Salvar dados da clínica' }));
    expect(within(panel).getByLabelText('CNPJ')).toHaveAccessibleDescription(/CNPJ inválido/);
    expect(within(panel).getByLabelText('Telefone')).toHaveAccessibleDescription('Informe o telefone.');
    expect(within(panel).getByLabelText('Endereço')).toBeInvalid();
    expect(called('PUT', '/api/clinic/profile')).toHaveLength(0);
    await user.clear(within(panel).getByLabelText('CNPJ'));
    await user.type(within(panel).getByLabelText('CNPJ'), '11222333000181');
    await user.type(within(panel).getByLabelText('Telefone'), '85912345678');
    await user.type(within(panel).getByLabelText('Endereço'), 'Rua A, 1');
    await user.click(within(panel).getByRole('button', { name: 'Salvar dados da clínica' }));
    await waitFor(() => expect(called('PUT', '/api/clinic/profile')[0]?.body).toEqual({ name: 'Clínica Essenza', cnpj: '11.222.333/0001-81', address: 'Rua A, 1', phone: '(85) 91234-5678' }));
    expect(await within(panel).findByText('Completos')).toBeInTheDocument();
  });

  it('a recepção não tem a aba', async () => {
    const { refused } = stub('reception');
    renderAt('/configuracoes?tab=clinic');
    expect(await screen.findByRole('tab', { name: 'Minha conta' })).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: 'Dados da clínica' })).not.toBeInTheDocument();
    expect(refused).toEqual([]);
  });
});

const lost = () => { throw new TypeError('Failed to fetch'); };
const sentIds = (calls: Array<{ body: unknown }>, field: 'idempotencyKey' | 'id') => calls.map((call) => (call.body as Record<string, string>)[field]);

describe('Registrar pagamento uma vez só', () => {
  async function payIn(user: ReturnType<typeof userEvent.setup>, amount: string) {
    await user.click(await screen.findByRole('button', { name: 'Registrar pagamento' }));
    const dialog = await screen.findByRole('dialog', { name: 'Registrar pagamento' });
    await user.clear(within(dialog).getByLabelText('Valor recebido R$'));
    await user.type(within(dialog).getByLabelText('Valor recebido R$'), amount);
    await user.click(within(dialog).getByRole('button', { name: 'Registrar' }));
    return dialog;
  }
  const closed = () => waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  async function close(user: ReturnType<typeof userEvent.setup>, dialog: HTMLElement) {
    await user.click(within(dialog).getByRole('button', { name: 'Cancelar' }));
    await closed();
  }

  it('resposta perdida, fechar, trocar de tela e repetir envia a mesma chave; depois do sucesso, chave nova', async () => {
    let answer: () => unknown = lost;
    const { called } = stub('admin', { 'POST /api/payments': () => answer() });
    const user = userEvent.setup(), router = renderAt('/financeiro');
    const posts = () => called('POST', '/api/payments');
    const sent = (total: number) => waitFor(() => expect(posts()).toHaveLength(total));
    let dialog = await payIn(user, '100');
    await sent(1);
    await close(user, dialog);
    await router.navigate({ to: '/planos-saas' });
    await router.navigate({ to: '/financeiro' });
    dialog = await payIn(user, '100');
    await sent(2);
    await close(user, dialog);
    // Mudar um campo é outra tentativa.
    dialog = await payIn(user, '101');
    await sent(3);
    await close(user, dialog);
    answer = () => reply(201, { id: 'novo' });
    await payIn(user, '100');
    await sent(4);
    await closed();
    // Um segundo pagamento igual, de propósito.
    await payIn(user, '100');
    await sent(5);
    const [first, again, other, success, second] = sentIds(posts(), 'idempotencyKey');
    expect([again, success]).toEqual([first, first]);
    expect(other).not.toBe(first);
    expect(second).not.toBe(first);
  });

  it('sem rede, falha na hora e nada é enviado quando a conexão volta', async () => {
    const { called } = stub('admin', { 'POST /api/payments': lost });
    const user = userEvent.setup();
    renderAt('/financeiro');
    await screen.findByRole('button', { name: 'Registrar pagamento' });
    onlineManager.setOnline(false);
    await payIn(user, '100');
    expect(await screen.findByText('Sem conexão com o servidor. Confira a internet e tente de novo.')).toBeInTheDocument();
    onlineManager.setOnline(true);
    await new Promise((resolve) => queueMicrotask(() => resolve(undefined)));
    expect(called('POST', '/api/payments')).toHaveLength(1);
  });

  it('se o pagamento devolvido já aparecia na tela, diz que não entrou de novo', async () => {
    stub('admin', { 'POST /api/payments': () => reply(201, { id: 'pay1' }) });
    const user = userEvent.setup();
    renderAt('/financeiro');
    await payIn(user, '100');
    expect(await screen.findByText(/já estava registrado e não entrou de novo/)).toBeInTheDocument();
  });

  it('se o pagamento da tentativa foi excluído, avisa e o próximo envio lança outro', async () => {
    let attempts = 0;
    const { called } = stub('admin', { 'POST /api/payments': () => reply(201, ++attempts === 1 ? { id: 'x', deletedAt: '2026-12-23T12:00:00Z' } : { id: 'y' }) });
    const user = userEvent.setup();
    renderAt('/financeiro');
    const dialog = await payIn(user, '100');
    expect(await screen.findByText(/depois excluído, então nada entrou agora/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Registrar' }));
    await closed();
    const [first, second] = sentIds(called('POST', '/api/payments'), 'idempotencyKey');
    expect(second).not.toBe(first);
  });
});

describe('Registrar despesa uma vez só', () => {
  async function newExpense(user: ReturnType<typeof userEvent.setup>, description: string) {
    await user.click(await screen.findByRole('button', { name: 'Nova despesa' }));
    const dialog = await screen.findByRole('dialog', { name: 'Nova despesa' });
    await user.type(within(dialog).getByLabelText('Descrição'), description);
    await user.selectOptions(within(dialog).getByLabelText('Categoria'), 'supplies');
    await user.type(within(dialog).getByLabelText('Valor (R$)'), '50');
    await user.click(within(dialog).getByRole('button', { name: 'Registrar despesa' }));
    return dialog;
  }
  const closed = () => waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

  it('resposta perdida, fechar e repetir envia o mesmo id; depois do sucesso, id novo', async () => {
    let answer: () => unknown = lost;
    const { called } = stub('admin', { 'POST /api/finance/expenses': () => answer() });
    const user = userEvent.setup();
    renderAt('/financeiro?tab=expenses');
    const posts = () => called('POST', '/api/finance/expenses');
    let dialog = await newExpense(user, 'Seringas');
    await waitFor(() => expect(posts()).toHaveLength(1));
    await user.click(within(dialog).getByRole('button', { name: 'Cancelar' }));
    await closed();
    answer = () => reply(201, expense('e9', 'Seringas', 5000, '2026-12-23'));
    dialog = await newExpense(user, 'Seringas');
    await closed();
    await newExpense(user, 'Seringas');
    await closed();
    const [first, again, second] = sentIds(posts(), 'id');
    expect(first).toMatch(/^[\da-f-]{36}$/);
    expect(again).toBe(first);
    expect(second).not.toBe(first);
  });

  it('recusa por id já usado: o próximo envio vai com outro', async () => {
    let attempts = 0;
    const { called } = stub('admin', { 'POST /api/finance/expenses': () => ++attempts === 1 ? reply(409, { error: 'Confira na lista.', code: 'EXPENSE_ID_CONFLICT' }) : reply(201, gloves) });
    const user = userEvent.setup();
    renderAt('/financeiro?tab=expenses');
    const dialog = await newExpense(user, 'Seringas');
    expect(await screen.findByText('Confira na lista.')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Registrar despesa' }));
    await closed();
    const [first, second] = sentIds(called('POST', '/api/finance/expenses'), 'id');
    expect(second).not.toBe(first);
  });
});

describe('Dados da clínica durante o salvamento', () => {
  it('o que é escrito enquanto salva continua, sobre o que o servidor guardou', async () => {
    let profile = { name: 'Clínica Essenza', cnpj: '11222333000181', address: 'Rua A, 1', phone: '85912345678' };
    const { called } = stub('admin', { 'GET /api/clinic/profile': () => profile, 'PUT /api/clinic/profile': (body) => (profile = { ...profile, address: (body as { address: string }).address.toUpperCase() }) });
    let release: () => void = () => {};
    const original = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (init?.method === 'PUT') await new Promise<void>((resolve) => { release = resolve; });
      return original(url, init);
    });
    const user = userEvent.setup();
    renderAt('/configuracoes?tab=clinic');
    const panel = within(await screen.findByRole('region', { name: 'Dados da clínica' }));
    await user.type(await panel.findByLabelText('Endereço'), '0');
    await user.click(panel.getByRole('button', { name: 'Salvar dados da clínica' }));
    await user.type(panel.getByLabelText('Nome da clínica'), ' Norte');
    release();
    await waitFor(() => expect(panel.getByLabelText('Endereço')).toHaveValue('RUA A, 10'));
    expect(panel.getByLabelText('Nome da clínica')).toHaveValue('Clínica Essenza Norte');
    expect(called('PUT', '/api/clinic/profile')).toHaveLength(1);
  });
});
