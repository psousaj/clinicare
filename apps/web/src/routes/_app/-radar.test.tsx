import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderAt, reply, stubSession, type Routes } from '../../test-session';
import { subscriptionFor } from '../../test-subscription';

vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), message: vi.fn() }), Toaster: () => null }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const BASE = '/api/crm/recovery';
const contacted = { id: 'c1', action: 'contacted', valueCents: null, createdAt: '2026-03-02T13:00:00Z', actor: { name: 'Rita' } };
const quote = {
  type: 'stale_quote', key: 'stale_quote:o1', person: { name: 'Lúcia Sá', patientId: null, opportunityId: 'o1' }, phone: '85999990013', referenceDate: '2026-03-01',
  valueCents: 160_000, message: { templateKind: 'recovery' }, lastAction: null, procedureName: 'Preenchimento',
};
const risk = {
  type: 'no_show_risk', key: 'no_show_risk:a1', person: { name: 'Marta Lopes', patientId: 'p1', opportunityId: null }, phone: '85988880003', referenceDate: '2026-03-10', valueCents: null,
  message: { templateKind: 'confirmation', date: '2026-03-10', time: '14:30' }, lastAction: null, appointmentId: 'a1', previousNoShows: 2, procedureNames: ['Limpeza', 'Toxina'],
};
const debt = {
  type: 'open_balance', key: 'open_balance:f1', person: { name: 'Paulo Nunes', patientId: 'p2', opportunityId: null }, phone: null, referenceDate: '2026-03-01', valueCents: 18_000,
  message: { templateKind: 'charge', amountCents: 18_000 }, lastAction: null, offerName: 'Limpeza',
};
const called = { ...debt, key: 'open_balance:f2', person: { ...debt.person, name: 'Joana Ribeiro' }, valueCents: null, lastAction: contacted, contactId: 'c1' };
const late = {
  ...debt, type: 'overdue_installment', key: 'overdue_installment:f3', person: { ...debt.person, name: 'Renato Dias' }, phone: '85988880003', valueCents: 25_000,
  message: { templateKind: 'charge', amountCents: 25_000 }, offerName: 'Plano Corporal', overdueInstallments: 2,
};
type Lists = { late?: unknown[]; extra?: unknown[]; risks?: unknown[]; debts?: unknown[]; quotes?: unknown[]; returns?: unknown[]; recent?: unknown[]; quotesAvailable?: boolean; totalReturns?: number };
const radar = ({ late, extra = [], risks = [], debts = [], quotes = [], returns = [], recent = [], quotesAvailable = true, totalReturns = returns.length }: Lists) => ({
  clinicName: 'Essenza', recovered: { month: '2026-03', count: 1, valueCents: 45_000 },
  lists: [
    { type: 'no_show_risk', available: true, total: risks.length, confirmationLinkAvailable: true, confirmationDay: { date: '2026-03-10', isTomorrow: true }, items: risks },
    { type: 'stale_quote', available: quotesAvailable, total: quotes.length, items: quotes },
    { type: 'overdue_return', available: true, total: totalReturns, items: returns },
    { type: 'open_balance', available: true, total: debts.length, items: debts },
    ...(late ? [{ type: 'overdue_installment', available: true, total: late.length, items: late }] : []), ...extra,
  ],
  recentContacts: { total: recent.length, items: recent },
});
const open = (path: string, lists: Lists, routes: Routes = {}) => {
  const session = stubSession('reception', {
    [`GET ${BASE}`]: () => radar(lists),
    [`POST ${BASE}/actions`]: (body) => ({ id: 'x1', valueCents: null, ...(body as object) }),
    [`DELETE ${BASE}/actions/x1`]: () => ({ id: 'x1' }),
    ...routes,
  });
  renderAt(path);
  return session;
};

describe('Radar de recuperação', () => {
  it('abre na primeira lista com alguém e diz o motivo, o valor em jogo e o recuperado no mês', async () => {
    open('/radar', { quotes: [quote] });
    const row = await screen.findByRole('listitem', { name: 'Lúcia Sá' });
    expect(row).toHaveTextContent('Recebeu orçamento de Preenchimento e a conversa parou');
    expect(row).toHaveTextContent(/R\$\s1\.600,00/);
    expect(screen.getByRole('button', { name: /Orçamento parado/ })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText(/recuperados em/)).toHaveTextContent(/R\$\s450,00/);
  });

  it('só marca Chamei quando a pessoa confirma que enviou', async () => {
    const { called: calledWith } = open('/radar?lista=stale_quote', { quotes: [quote] });
    const user = userEvent.setup();
    const link = await screen.findByRole('link', { name: 'Abrir o WhatsApp de Lúcia Sá' });
    expect(link).toHaveAttribute('href', expect.stringContaining('5585999990013'));
    link.addEventListener('click', (event) => event.preventDefault());
    await user.click(link);
    expect(calledWith('POST', `${BASE}/actions`)).toHaveLength(0);
    await user.click(await screen.findByRole('button', { name: 'Sim, marcar Chamei' }));
    await waitFor(() => expect(calledWith('POST', `${BASE}/actions`).map(({ body }) => body)).toEqual([{ key: quote.key, action: 'contacted' }]));
  });

  it('avisa de quem já faltou e explica a falta de telefone', async () => {
    open('/radar?lista=no_show_risk', { risks: [risk, { ...risk, key: 'no_show_risk:a2', person: { ...risk.person, name: 'Sem Fone' }, phone: null }] });
    const row = await screen.findByRole('listitem', { name: 'Marta Lopes' });
    expect(row).toHaveTextContent('Tem horário amanhã, às 14:30, de Limpeza e Toxina, e ainda não confirmou.');
    expect(row).toHaveTextContent('Já faltou 2 vezes.');
    expect(within(row).getByRole('button', { name: /Enviar o link de confirmação/ })).toBeInTheDocument();
    const without = screen.getByRole('listitem', { name: 'Sem Fone' });
    expect(within(without).queryByRole('button', { name: /WhatsApp/ })).not.toBeInTheDocument();
    expect(within(without).getByRole('link', { name: 'Abrir cadastro' })).toHaveAttribute('href', '/pacientes/p1');
  });

  it('recuperado vem com o valor em jogo, aceita correção em centavos e pode ser desfeito', async () => {
    const { called: calledWith } = open('/radar?lista=stale_quote', { quotes: [quote] });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Marcar Lúcia Sá como recuperado' }));
    const field = await screen.findByLabelText('Valor recuperado (R$)');
    expect(field).toHaveValue('1600,00');
    await user.clear(field);
    await user.click(screen.getByRole('button', { name: 'Marcar recuperado' }));
    expect(field).toHaveAccessibleDescription(/maior que zero/);
    await user.type(field, '1.450,50');
    await user.click(screen.getByRole('button', { name: 'Marcar recuperado' }));
    const done = await screen.findByRole('region', { name: 'Feito agora' });
    expect(calledWith('POST', `${BASE}/actions`)[0]!.body).toEqual({ key: quote.key, action: 'recovered', valueCents: 145_050 });
    await user.click(within(done).getByRole('button', { name: /Desfazer/ }));
    await waitFor(() => expect(calledWith('DELETE', `${BASE}/actions/x1`)).toHaveLength(1));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Feito agora' })).not.toBeInTheDocument());
  });

  it('nos chamados recentes, recuperado e dispensado levam o contactId', async () => {
    const { called: calledWith } = open('/radar?lista=chamados', { recent: [called] });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Dispensar Joana Ribeiro por 30 dias' }));
    await waitFor(() => expect(calledWith('POST', `${BASE}/actions`)).toHaveLength(1));
    await user.click(await screen.findByRole('button', { name: 'Marcar Joana Ribeiro como recuperado' }));
    await user.type(await screen.findByLabelText('Valor recuperado (R$)'), '340');
    await user.click(screen.getByRole('button', { name: 'Marcar recuperado' }));
    await waitFor(() => expect(calledWith('POST', `${BASE}/actions`).map(({ body }) => body)).toEqual([
      { key: called.key, contactId: 'c1', action: 'dismissed' }, { key: called.key, contactId: 'c1', action: 'recovered', valueCents: 34_000 },
    ]));
  });

  it('explica o conflito quando já foi recuperado com outro valor', async () => {
    open('/radar?lista=chamados', { recent: [called] }, { [`POST ${BASE}/actions`]: () => reply(409, { error: 'Já recuperado.', code: 'RECOVERY_ALREADY_RECOVERED' }) });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Marcar Joana Ribeiro como recuperado' }));
    await user.type(await screen.findByLabelText('Valor recuperado (R$)'), '340');
    await user.click(screen.getByRole('button', { name: 'Marcar recuperado' }));
    expect(await screen.findByText(/Alguém já marcou este item como recuperado, com outro valor/)).toBeInTheDocument();
  });

  it('pede mais itens quando o total passa dos que vieram', async () => {
    const back = { ...debt, type: 'overdue_return', key: 'overdue_return:p2:x', procedureName: 'Toxina', dueOn: '2026-03-01' };
    const { calls } = open('/radar?lista=overdue_return', { returns: [back], totalReturns: 24 });
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Ver mais 23' }));
    await waitFor(() => expect(calls.some(({ url }) => url === `${BASE}?limit=100`)).toBe(true));
  });

  it('parcela atrasada diz desde quando, e a mensagem cobra só o valor atrasado', async () => {
    open('/radar?lista=overdue_installment', { late: [late] });
    const row = await screen.findByRole('listitem', { name: 'Renato Dias' });
    expect(row).toHaveTextContent(/Tem 2 parcelas atrasadas de Plano Corporal\. A mais antiga venceu em 01\/03\/2026, há \d+ dias\./);
    expect(row).toHaveTextContent(/R\$\s250,00 em atraso/);
    const link = await within(row).findByRole('link', { name: 'Abrir o WhatsApp de Renato Dias' });
    expect(decodeURIComponent(link.getAttribute('href')!)).toContain('R$ 250,00');
    expect(within(row).getByRole('link', { name: /no Financeiro/ })).toHaveAttribute('href', '/financeiro?tab=receivables&due=overdue');
  });

  it('um tipo de item que esta versão não conhece não derruba a tela', async () => {
    const future = { type: 'tipo_do_futuro', key: 'tipo_do_futuro:1', novo: true };
    open('/radar', { debts: [debt], extra: [{ type: 'tipo_do_futuro', available: true, total: 1, items: [future] }], recent: [future, called] });
    expect(await screen.findByRole('listitem', { name: 'Paulo Nunes' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Chamados recentes/ })).toHaveTextContent('1');
    expect(screen.queryByRole('button', { name: /Parcela atrasada/ })).not.toBeInTheDocument();
  });

  it('retorno vencido vazio diz onde configurar; lista fora do plano explica por quê', async () => {
    const pro = subscriptionFor('pro');
    open('/radar?lista=overdue_return', { quotesAvailable: false }, { 'GET /api/saas/subscription': () => ({ ...pro, entitlements: pro.entitlements.filter((feature) => feature !== 'crm.pipeline') }) });
    expect(await screen.findByText(/preencha “Avisar retorno depois de quantos dias”.*administrador/)).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: /Orçamento parado/ }));
    expect(await screen.findByText(/vem do quadro de Oportunidades/)).toBeInTheDocument();
  });

  it('sem o recurso no plano, mostra o exemplo e não consulta a API', async () => {
    const { called: calledWith } = open('/radar', {}, { 'GET /api/saas/subscription': () => subscriptionFor('free') });
    expect(await screen.findByText('Exemplo, com nomes fictícios')).toBeInTheDocument();
    expect(calledWith('GET', BASE)).toHaveLength(0);
  });
});
