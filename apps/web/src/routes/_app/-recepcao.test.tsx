import '@testing-library/jest-dom/vitest';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ClinicRole } from '@/lib/permissions';
import { renderAt, reply, stubSession, type Routes } from '@/test-session';

// O jsdom não tem captura de ponteiro, que o aviso usa ao ser clicado.
beforeAll(() => { Element.prototype.setPointerCapture ??= () => undefined; });
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-23T17:00:00Z') }); });
afterEach(() => { toast.dismiss(); cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

const paula = { userId: 'u2', name: 'Dra. Paula Reis' };
const slot = (id: string, name: string, time: string, extra: object = {}) => ({ id, patient: { id: `p-${id}`, name }, startsAt: `2026-12-23T${time}:00Z`, professional: paula, status: 'planned', arrivedAt: null, openBalanceCents: 0, chargeOnAttendance: false, ...extra });
const queue = [
  slot('a1', 'Ana Lima', '12:00', { status: 'confirmed', openBalanceCents: 15000 }),
  slot('a2', 'Bia Souza', '16:30', { arrivedAt: '2026-12-23T16:48:00Z' }),
  slot('a3', 'Caio Melo', '17:00', { arrivedAt: '2026-12-23T15:55:00Z', status: 'rescheduled', openBalanceCents: 35000 }),
  slot('a4', 'Davi Rocha', '18:00', { professional: null, chargeOnAttendance: true }),
  slot('a5', 'Eva Pinto', '13:00', { status: 'no_show' }),
  slot('a6', 'Fabio Reis', '14:00', { status: 'cancelled' }),
];
const withoutMoney = queue.map(({ openBalanceCents: _balance, chargeOnAttendance: _charge, ...item }) => item);
const byMethod = { cash: 5000, pix: 20000, credit_card: 0, debit_card: 7500 };
const own = { date: '2026-12-23', scope: 'own', byMethod, totalCents: 32500 };
const clinic = { ...own, scope: 'clinic', byPerson: [
  { userId: 'u3', name: 'Rafael Moura', byMethod: { ...byMethod, pix: 0 }, totalCents: 12500 },
  { userId: null, name: null, byMethod: { cash: 0, pix: 20000, credit_card: 0, debit_card: 0 }, totalCents: 20000 },
] };
const charge = (id: string, extra: object = {}) => ({ id, patientId: 'p-a1', offerType: 'procedure', offerName: 'Limpeza de pele', status: 'completed', completedAt: '2026-12-23T13:00:00Z', priceCents: 15000, payments: [] as unknown[], items: [], ...extra });

const stub = (role: ClinicRole, routes: Routes = {}) => stubSession(role, {
  'GET /api/reception/today': () => ({ date: '2026-12-23', appointments: role === 'professional' ? withoutMoney : queue }),
  'GET /api/reception/cash': () => role === 'admin' ? clinic : own,
  'GET /api/followups': () => [charge('c1'), charge('c2', { offerName: 'Peeling', payments: [{ id: 'old', amountCents: 15000, method: 'pix', receivedAt: '2026-12-01T13:00:00Z' }] })],
  ...routes,
}, role === 'professional' ? [/\/api\/reception\/cash/, /\/api\/payments/] : []);
const group = (name: string) => screen.findByRole('region', { name: new RegExp(`^${name}`) });
const names = async (name: string) => within(await group(name)).getAllByRole('link').map((link) => link.textContent);

describe('fila de hoje', () => {
  it('separa em grupos, com quem aguarda por ordem de chegada', async () => {
    stub('reception');
    renderAt('/recepcao');
    expect(await names('Aguardando')).toEqual(['Caio Melo', 'Bia Souza']);
    const waiting = await group('Aguardando');
    expect(waiting).toHaveTextContent(/Esperando há 1h 5min/);
    expect(waiting).toHaveTextContent(/Esperando há 12min/);
    expect(waiting).toHaveTextContent('Chegou às 13:48 para as 13:30, com Dra. Paula Reis');
    expect(await names('Agendados')).toEqual(['Davi Rocha']);
    expect(await group('Agendados')).toHaveTextContent('A cobrança nasce ao registrar o atendimento');
    expect(await names('Atendidos')).toEqual(['Ana Lima']);
    expect(within(await group('Atendidos')).queryByRole('button', { name: /Chegou|Desfazer/ })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Caio Melo' })).toHaveAttribute('href', '/pacientes/p-a3');
    const off = screen.getByText('2 faltas e cancelamentos').closest('details')!;
    expect(off).not.toHaveAttribute('open');
    expect(off).toHaveTextContent(/Eva Pinto.*Faltou.*Fabio Reis.*Cancelado/);
  });

  it('Chegou e Desfazer gravam, releem a fila e mantêm o foco na pessoa', async () => {
    let arrivedAt: string | null = null;
    const { called } = stub('professional', {
      'GET /api/reception/today': () => ({ date: '2026-12-23', appointments: [{ ...withoutMoney[3], arrivedAt }] }),
      'POST /api/appointments/a4/arrival': () => { arrivedAt = '2026-12-23T17:00:00Z'; return { id: 'a4', status: 'planned', arrivedAt }; },
      'DELETE /api/appointments/a4/arrival': () => { arrivedAt = null; return { id: 'a4', status: 'planned', arrivedAt }; },
    });
    const user = userEvent.setup();
    renderAt('/recepcao');
    await user.click(await screen.findByRole('button', { name: 'Chegou: Davi Rocha' }));
    const undo = await screen.findByRole('button', { name: 'Desfazer chegada de Davi Rocha' });
    expect(await group('Aguardando')).toHaveTextContent(/agora/);
    await waitFor(() => expect(screen.getByRole('link', { name: 'Davi Rocha' })).toHaveFocus());
    await user.click(undo);
    expect(await screen.findByRole('button', { name: 'Chegou: Davi Rocha' })).toBeInTheDocument();
    expect(await group('Aguardando')).toHaveTextContent('Ninguém aguardando agora.');
    expect(called('POST', '/api/appointments/a4/arrival')).toHaveLength(1);
    expect(called('DELETE', '/api/appointments/a4/arrival')).toHaveLength(1);
  });

  it('chegada recusada explica e relê a fila', async () => {
    const { called } = stub('reception', { 'POST /api/appointments/a4/arrival': () => reply(409, { error: 'A chegada só pode ser registrada em um agendamento de hoje.', code: 'ARRIVAL_NOT_ALLOWED' }) });
    const user = userEvent.setup();
    renderAt('/recepcao');
    await user.click(await screen.findByRole('button', { name: 'Chegou: Davi Rocha' }));
    expect(await screen.findByText('A chegada só pode ser registrada em um agendamento de hoje.')).toBeInTheDocument();
    await waitFor(() => expect(called('GET', '/api/reception/today')).toHaveLength(2));
  });

  it('o profissional vê a fila sem saldos nem caixa, e nada é recusado', async () => {
    const { refused, called } = stub('professional');
    renderAt('/recepcao');
    expect(await names('Aguardando')).toHaveLength(2);
    expect(screen.queryByRole('button', { name: /^Receber/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: /Caixa|Recebido/ })).not.toBeInTheDocument();
    expect(document.querySelector('.content-wrap')).not.toHaveTextContent(/R\$|cobrança|receber/i);
    expect(called('GET', '/api/reception/cash')).toHaveLength(0);
    expect(refused).toEqual([]);
  });

  it('dia vazio e falha dizem o que houve', async () => {
    stub('reception', { 'GET /api/reception/today': () => ({ date: '2026-12-23', appointments: [] }) });
    renderAt('/recepcao');
    expect(await screen.findByText(/Nenhum horário marcado para hoje/)).toBeInTheDocument();
    cleanup();
    stub('reception', { 'GET /api/reception/today': () => reply(500, { error: 'Falhou a fila.' }) });
    renderAt('/recepcao');
    expect(await screen.findByText(/Falhou a fila/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Tentar novamente' })).toBeInTheDocument();
  });
});

describe('receber', () => {
  const openPayment = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(await screen.findByRole('button', { name: /^Receber R\$\s150,00 de Ana Lima$/ }));
    const list = await screen.findByRole('dialog', { name: 'Receber de Ana Lima' });
    await user.click(await within(list).findByRole('button', { name: 'Registrar pagamento' }));
    return screen.findByRole('dialog', { name: 'Registrar pagamento' });
  };
  const choose = (user: ReturnType<typeof userEvent.setup>, dialog: HTMLElement, method: string) => user.selectOptions(within(dialog).getByLabelText('Forma de pagamento'), method);

  it('manda o agendamento da fila só quando o acompanhamento pago é de um item dele', async () => {
    const { called } = stub('reception', {
      'GET /api/followups': () => [charge('c1', { offerType: 'plan', offerName: 'Plano Pele', completedAt: null }), charge('c2', { offerName: 'Peeling' })],
      'GET /api/appointments': () => [{ id: 'a1', patientId: 'p-a1', startsAt: '2026-12-23T12:00:00Z', endsAt: '2026-12-23T13:00:00Z', status: 'planned', payments: [], items: [{ id: 'i1', procedureId: 'pr1', procedureName: 'Peeling', quantity: 1, minutesEach: 40, followupId: 'c1', followupItemId: 'fi1' }] }],
      'POST /api/payments': () => reply(201, { id: 'pay1' }),
    });
    const user = userEvent.setup();
    renderAt('/recepcao');
    await user.click(await screen.findByRole('button', { name: /^Receber R\$\s150,00 de Ana Lima$/ }));
    const list = await screen.findByRole('dialog', { name: 'Receber de Ana Lima' });
    for (const index of [0, 1]) {
      await user.click((await within(list).findAllByRole('button', { name: 'Registrar pagamento' }))[index]!);
      await user.click(within(await screen.findByRole('dialog', { name: 'Registrar pagamento' })).getByRole('button', { name: 'Registrar' }));
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Registrar pagamento' })).not.toBeInTheDocument());
    }
    const bodies = Object.fromEntries(called('POST', '/api/payments').map(({ body }) => [(body as { followupId: string }).followupId, body]));
    expect(bodies.c1).toMatchObject({ appointmentId: 'a1' });
    expect(bodies.c2).not.toHaveProperty('appointmentId');
  });

  it('em dinheiro mostra o troco, bloqueia valor menor e envia só o valor da cobrança; tudo é relido', async () => {
    let paid = false;
    const { called, calls } = stub('reception', {
      'GET /api/reception/today': () => ({ date: '2026-12-23', appointments: [{ ...queue[0], openBalanceCents: paid ? 0 : 15000 }] }),
      'GET /api/followups': () => [charge('c1', paid ? { payments: [{ id: 'pay1', amountCents: 15000, method: 'cash', receivedAt: '2026-12-23T17:00:00Z' }] } : {}), charge('c2', { offerName: 'Peeling', priceCents: 0 })],
      'POST /api/payments': () => { paid = true; return reply(201, { id: 'pay1' }); },
    });
    const user = userEvent.setup();
    renderAt('/recepcao');
    const dialog = await openPayment(user);
    expect(calls.some(({ url }) => url === '/api/followups?patientId=p-a1')).toBe(true);
    expect(within(dialog).queryByLabelText('Valor entregue R$')).not.toBeInTheDocument();
    await choose(user, dialog, 'cash');
    const handed = within(dialog).getByLabelText('Valor entregue R$'), submit = within(dialog).getByRole('button', { name: 'Registrar' });
    expect(submit).toBeEnabled();
    await user.type(handed, '100');
    expect(dialog).toHaveTextContent(/Faltam R\$\s50,00/);
    expect(submit).toBeDisabled();
    await user.clear(handed);
    await user.type(handed, 'abc');
    expect(submit).toBeDisabled();
    await user.clear(handed);
    await user.type(handed, '200');
    expect(within(dialog).getByRole('status')).toHaveTextContent(/^Troco: R\$\s50,00$/);
    await user.click(submit);
    const list = await screen.findByRole('dialog', { name: 'Receber de Ana Lima' });
    await waitFor(() => expect(list).toHaveTextContent('Tudo recebido'));
    expect(called('POST', '/api/payments')).toHaveLength(1);
    expect(called('POST', '/api/payments')[0]!.body).toEqual({ followupId: 'c1', amountCents: 15000, method: 'cash', installments: 1, idempotencyKey: expect.any(String) });
    // A quitada continua ali, com o recibo; a que nunca esteve em aberto não aparece.
    expect(within(list).getByRole('link', { name: /Recibo de/ })).toHaveAttribute('href', '/financeiro/recibo/pay1');
    expect(within(list).queryByText('Peeling')).not.toBeInTheDocument();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Receber/ })).not.toBeInTheDocument());
    expect(called('GET', '/api/reception/today').length).toBeGreaterThan(1);
    expect(called('GET', '/api/reception/cash').length).toBeGreaterThan(1);
  });

  it('débito não tem parcelas; crédito tem', async () => {
    const { called } = stub('reception', { 'POST /api/payments': () => reply(201, { id: 'pay1' }) });
    const user = userEvent.setup();
    renderAt('/recepcao');
    const dialog = await openPayment(user);
    await choose(user, dialog, 'credit_card');
    await user.clear(within(dialog).getByLabelText('Parcelas no cartão'));
    await user.type(within(dialog).getByLabelText('Parcelas no cartão'), '3');
    await choose(user, dialog, 'debit_card');
    expect(within(dialog).queryByLabelText(/Parcelas/)).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Registrar' }));
    await waitFor(() => expect(called('POST', '/api/payments')[0]?.body).toMatchObject({ method: 'debit_card', installments: 1, amountCents: 15000 }));
  });

  it('resposta perdida repete a mesma chave, e o pagamento que já estava na tela não é anunciado como novo', async () => {
    let attempts = 0;
    const paid = [{ id: 'pay1', amountCents: 5000, method: 'pix', receivedAt: '2026-12-23T16:00:00Z' }];
    const { called } = stub('reception', {
      'GET /api/followups': () => [charge('c1', { payments: paid })],
      'POST /api/payments': () => { if (++attempts === 1) throw new TypeError('Failed to fetch'); return reply(201, { id: 'pay1' }); },
    });
    const user = userEvent.setup();
    renderAt('/recepcao');
    const dialog = await openPayment(user);
    await user.click(within(dialog).getByRole('button', { name: 'Registrar' }));
    expect(await screen.findByText(/Sem conexão com o servidor/)).toBeInTheDocument();
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Registrar' })).toBeEnabled());
    await user.click(within(dialog).getByRole('button', { name: 'Registrar' }));
    expect(await screen.findByText(/já estava registrado e não entrou de novo/)).toBeInTheDocument();
    const [first, second] = called('POST', '/api/payments').map(({ body }) => (body as { idempotencyKey: string }).idempotencyKey);
    expect(second).toBe(first);
  });
});

describe('caixa', () => {
  it('quem só recebe vê o que registrou, sem escolher o dia', async () => {
    stub('reception');
    renderAt('/recepcao');
    const cash = await screen.findByRole('region', { name: 'Recebido por você hoje' });
    await waitFor(() => expect(cash).toHaveTextContent(/R\$\s325,00/));
    expect(cash).toHaveTextContent(/PixR\$\s200,00DinheiroR\$\s50,00Cartão de débitoR\$\s75,00Cartão de créditoR\$\s0,00/);
    expect(within(cash).queryByRole('button', { name: /Dia/ })).not.toBeInTheDocument();
    expect(cash).not.toHaveTextContent('Quem recebeu');
  });

  it('quem tem o financeiro vê a clínica por pessoa e escolhe o dia', async () => {
    const { calls } = stub('admin');
    const user = userEvent.setup();
    renderAt('/recepcao');
    const cash = await screen.findByRole('region', { name: 'Caixa de hoje' });
    await waitFor(() => expect(within(cash).getAllByRole('listitem').map((row) => row.textContent)).toEqual([
      expect.stringMatching(/^Rafael Moura R\$\s125,00Dinheiro R\$\s50,00, Cartão de débito R\$\s75,00$/), expect.stringMatching(/^Sem registro de quem recebeu R\$\s200,00Pix R\$\s200,00$/),
    ]));
    await user.click(within(cash).getByLabelText('Dia'));
    await user.click(await screen.findByRole('button', { name: /22 de dezembro/ }));
    expect(await screen.findByRole('region', { name: 'Caixa de 22/12/2026' })).toBeInTheDocument();
    await waitFor(() => expect(calls.some(({ url }) => url === '/api/reception/cash?date=2026-12-22')).toBe(true));
    await user.click(screen.getByRole('button', { name: 'Voltar para hoje' }));
    expect(await screen.findByRole('region', { name: 'Caixa de hoje' })).toBeInTheDocument();
  });
});

describe('falta de quem chegou, na agenda', () => {
  const past = (extra: object = {}) => ({ id: 'a9', patientId: 'p1', startsAt: '2026-12-22T14:00:00Z', endsAt: '2026-12-22T15:00:00Z', status: 'planned', items: [], ...extra });
  const base: Routes = { 'GET /api/patients': () => [{ id: 'p1', fullName: 'Marina Alves', phone: null, email: null }] };

  it('com a chegada à vista, orienta a desfazer antes', async () => {
    let arrivedAt: string | null = '2026-12-22T13:50:00Z';
    stub('reception', { ...base, 'GET /api/appointments': () => [past({ arrivedAt })], 'DELETE /api/appointments/a9/arrival': () => { arrivedAt = null; return { id: 'a9', status: 'planned', arrivedAt }; } });
    const user = userEvent.setup();
    renderAt('/agenda');
    expect(await screen.findByText(/Chegou às 10:50/)).toBeInTheDocument();
    await user.type(screen.getByLabelText('Motivo da falta — Marina Alves'), 'Foi embora');
    expect(screen.getByRole('button', { name: 'Registrar falta' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'desfaça a chegada de Marina Alves' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Registrar falta' })).toBeEnabled());
    expect(screen.queryByText(/Chegou às/)).not.toBeInTheDocument();
  });

  it('409 da falta oferece desfazer a chegada no próprio aviso e guarda o motivo digitado', async () => {
    const { called } = stub('reception', { ...base, 'GET /api/appointments': () => [past()], 'POST /api/appointments/a9/no-show': () => reply(409, { error: 'x', code: 'ARRIVAL_REGISTERED' }), 'DELETE /api/appointments/a9/arrival': () => ({ id: 'a9', status: 'planned', arrivedAt: null }) });
    const user = userEvent.setup();
    renderAt('/agenda');
    await user.type(await screen.findByLabelText('Motivo da falta — Marina Alves'), 'Não veio');
    await user.click(screen.getByRole('button', { name: 'Registrar falta' }));
    expect(await screen.findByText(/desfaça a chegada e registre a falta/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Desfazer chegada' }));
    await waitFor(() => expect(called('DELETE', '/api/appointments/a9/arrival')).toHaveLength(1));
    expect(screen.getByLabelText('Motivo da falta — Marina Alves')).toHaveValue('Não veio');
  });
});
