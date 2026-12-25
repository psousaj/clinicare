import '@testing-library/jest-dom/vitest';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ClinicRole } from '@/lib/permissions';
import { addMonths, scheduleSummary, splitMonthly } from '@/lib/receivables';
import type { Installment } from '@/lib/schemas';
import { renderAt, reply, stubSession, type Routes } from '@/test-session';
import { subscriptionFor } from '@/test-subscription';

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-24T15:00:00Z') }); });
afterEach(() => { toast.dismiss(); cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

type User = ReturnType<typeof userEvent.setup>;
const item = (position: number, dueOn: string, status: Installment['status'], amountCents = 20000, openCents = status === 'overdue' || status === 'upcoming' ? amountCents : 0): Installment => ({ position, dueOn, amountCents, openCents, status });
const parts = (overdueCents: number, upcomingCents: number, undatedCents: number) => ({ outstandingCents: overdueCents + upcomingCents + undatedCents, overdueCents, upcomingCents, undatedCents });
const paid = (amountCents: number) => [{ id: 'pay1', amountCents, method: 'credit_card', installments: 3, receivedAt: '2026-11-20T15:00:00Z' }];
const charge = (extra: object = {}) => ({ id: 'f1', patientId: 'p1', offerType: 'plan', offerName: 'Plano Pele', status: 'active', priceCents: 100000, payments: [] as unknown[], items: [], contracts: [], anamneses: [], installments: [] as Installment[], receivable: parts(0, 0, 100000), ...extra });
const late = charge({ payments: paid(20000), receivable: parts(20000, 60000, 0), installments: [item(1, '2026-11-10', 'paid'), item(2, '2026-12-10', 'overdue'), item(3, '2027-01-10', 'upcoming'), item(4, '2027-02-10', 'upcoming'), item(5, '2027-03-10', 'upcoming')] });
const marina = { id: 'p1', fullName: 'Marina Alves', phone: null, email: null, createdAt: '2026-09-29T10:00:00Z', active: true };
const PUT = '/api/followups/f1/installments';
const stub = (role: ClinicRole, followup: unknown, routes: Routes = {}, denied: RegExp[] = []) => stubSession(role, {
  'GET /api/patients': () => [marina], 'GET /api/patients/p1': () => marina, 'GET /api/patients/p1/history': () => ({ patient: marina, events: [], pending: [] }),
  'GET /api/followups': () => [followup],
  [`PUT ${PUT}`]: (body) => ({ followupId: 'f1', priceCents: 100000, receivable: parts(0, 0, 0), installments: (body as { installments: Array<{ dueOn: string; amountCents: number }> }).installments.map(({ dueOn, amountCents }, index) => item(index + 1, dueOn, 'upcoming', amountCents)) }),
  ...routes,
}, denied);
const without = (feature: string) => { const plan = subscriptionFor('free'); return { ...plan, entitlements: plan.entitlements.filter((entry) => entry !== feature) }; };
const row = () => screen.findByRole('article', { name: 'Marina Alves' });
const openSchedule = async (user: User, name = /^Definir vencimentos/) => { await user.click(within(await row()).getByRole('button', { name })); return screen.findByRole('dialog', { name: /vencimentos$/ }); };
const generate = async (user: User, dialog: HTMLElement, amount: string) => { const field = within(dialog).getByLabelText('Parcelas'); await user.clear(field); await user.type(field, `${amount}{Enter}`); };
const amounts = (dialog: HTMLElement) => within(dialog).getAllByLabelText(/^Valor da/).map((field) => (field as HTMLInputElement).value);
const dates = (dialog: HTMLElement) => within(dialog).getAllByLabelText(/^Vencimento da/).map((field) => field.textContent);

describe('contas', () => {
  it('sobra de centavos na última, e dia 31 vira o último dia do mês', () => {
    expect(splitMonthly(10000, 3, '2027-01-31')).toEqual([{ dueOn: '2027-01-31', amountCents: 3333 }, { dueOn: '2027-02-28', amountCents: 3333 }, { dueOn: '2027-03-31', amountCents: 3334 }]);
    expect(addMonths('2027-12-31', 2)).toBe('2028-02-29');
  });

  it('resume em uma linha, sem contar o que não tem mais cobrança', () => {
    const money = (text: string) => text.replaceAll('\u00a0', ' ');
    expect(money(scheduleSummary([item(1, '2026-11-10', 'paid'), item(2, '2026-12-10', 'paid'), item(3, '2027-01-10', 'upcoming', 20000, 5000), item(4, '2027-02-10', 'void')]).text)).toBe('2 de 3 pagas, próxima em 10/01/2027, R$ 50,00');
    expect(scheduleSummary([item(1, '2026-11-10', 'void')])).toEqual({ late: null, text: 'nada a cobrar' });
    expect(money(scheduleSummary(late.installments as Installment[]).late!)).toBe('1 atrasada desde 10/12/2026, R$ 200,00');
  });
});

describe('definir vencimentos', () => {
  it('gera, confere a soma ao vivo, acerta a diferença e salva tudo com o preço visto', async () => {
    const { called } = stub('reception', charge());
    const user = userEvent.setup();
    renderAt('/financeiro');
    const dialog = await openSchedule(user);
    expect(dialog).toHaveTextContent('As parcelas do cartão você escolhe ao registrar o pagamento.');
    await generate(user, dialog, '3');
    expect(amounts(dialog)).toEqual(['333,33', '333,33', '333,34']);
    expect(dates(dialog)).toEqual(['24/01/2027', '24/02/2027', '24/03/2027']);
    expect(within(dialog).getByRole('status')).toHaveTextContent(/^Soma R\$\s1\.000,00, igual ao total\.$/);
    const first = within(dialog).getByLabelText('Valor da 1ª parcela (R$)');
    await user.clear(first);
    await user.type(first, '500');
    expect(within(dialog).getByRole('status')).toHaveTextContent(/^Passou R\$\s166,67 do total/);
    await user.click(within(dialog).getByRole('button', { name: 'Salvar vencimentos' }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent('A soma das parcelas precisa ser igual ao valor total.');
    expect(called('PUT', PUT)).toHaveLength(0);
    await user.click(within(dialog).getByRole('button', { name: 'Acertar na última' }));
    expect(amounts(dialog)).toEqual(['500', '333,33', '166,67']);
    await user.click(within(dialog).getByLabelText('Vencimento da 1ª parcela'));
    await user.click(await screen.findByRole('button', { name: /29 de janeiro/ }));
    const before = called('GET', '/api/followups').length;
    await user.click(within(dialog).getByRole('button', { name: 'Salvar vencimentos' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(called('PUT', PUT).map(({ body }) => body)).toEqual([{ expectedPriceCents: 100000, installments: [{ dueOn: '2027-01-29', amountCents: 50000 }, { dueOn: '2027-02-24', amountCents: 33333 }, { dueOn: '2027-03-24', amountCents: 16667 }] }]);
    expect(called('GET', '/api/followups').length).toBeGreaterThan(before);
  });

  it('com parte já paga, divide só o que falta e deixa o recebido como primeira parcela', async () => {
    const { called } = stub('reception', charge({ payments: paid(40000), receivable: parts(0, 0, 60000) }));
    const user = userEvent.setup();
    renderAt('/financeiro');
    const dialog = await openSchedule(user);
    await generate(user, dialog, '2');
    expect(amounts(dialog)).toEqual(['300,00', '300,00']);
    expect(within(dialog).getByRole('list', { name: 'Datas e valores' })).toHaveTextContent(/Já recebido R\$\s400,00/);
    await user.click(within(dialog).getByRole('button', { name: 'Salvar vencimentos' }));
    await waitFor(() => expect(called('PUT', PUT)[0]?.body).toEqual({ expectedPriceCents: 100000, installments: [{ dueOn: '2026-11-20', amountCents: 40000 }, { dueOn: '2027-01-24', amountCents: 30000 }, { dueOn: '2027-02-24', amountCents: 30000 }] }));
  });

  it('ajustar abre com o combinado, e gerar de novo parte do que ainda está em aberto', async () => {
    stub('reception', late);
    const user = userEvent.setup();
    renderAt('/financeiro');
    await user.click(within(await row()).getByRole('button', { name: /^Vencimentos:/ }));
    const dialog = await openSchedule(user, /^Ajustar vencimentos/);
    expect(dates(dialog)).toHaveLength(5);
    expect(within(dialog).getByLabelText('Parcelas')).toHaveValue('4');
    await user.click(within(dialog).getByRole('button', { name: 'Gerar de novo' }));
    expect(dates(dialog)).toEqual(['10/12/2026', '10/01/2027', '10/02/2027', '10/03/2027']);
    expect(within(dialog).getByRole('list', { name: 'Datas e valores' })).toHaveTextContent(/Já recebido R\$\s200,00/);
    expect(within(dialog).getByRole('status')).toHaveTextContent(/igual ao total/);
  });

  it('recusa quantidade fora de 1 a 24', async () => {
    stub('reception', charge());
    const user = userEvent.setup();
    renderAt('/financeiro');
    const dialog = await openSchedule(user);
    await generate(user, dialog, '25');
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Digite de 1 a 24 parcelas.');
    expect(within(dialog).getByLabelText('Parcelas')).toHaveAccessibleDescription('Digite de 1 a 24 parcelas.');
  });

  it('se o preço mudou, guarda o digitado, mostra a nova diferença e salva com o preço novo', async () => {
    let price = 100000, refuse = true;
    const { called } = stub('reception', null, {
      'GET /api/followups': () => [charge({ priceCents: price, receivable: parts(0, 0, price) })],
      [`PUT ${PUT}`]: () => { if (!refuse) return { followupId: 'f1', installments: [item(1, '2027-01-24', 'upcoming')] }; refuse = false; price = 120000; return reply(409, { error: 'O valor mudou.', code: 'FOLLOWUP_PRICE_CHANGED' }); },
    });
    const user = userEvent.setup();
    renderAt('/financeiro');
    const dialog = await openSchedule(user);
    await generate(user, dialog, '2');
    await user.click(within(dialog).getByRole('button', { name: 'Salvar vencimentos' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('O valor total mudou enquanto você editava.');
    await waitFor(() => expect(within(dialog).getByRole('status')).toHaveTextContent(/^Faltam R\$\s200,00 para o total de R\$\s1\.200,00\.$/));
    expect(amounts(dialog)).toEqual(['500,00', '500,00']);
    await user.click(within(dialog).getByRole('button', { name: 'Acertar na última' }));
    await user.click(within(dialog).getByRole('button', { name: 'Salvar vencimentos' }));
    await waitFor(() => expect(called('PUT', PUT)[1]?.body).toMatchObject({ expectedPriceCents: 120000, installments: [{ amountCents: 50000 }, { amountCents: 70000 }] }));
  });

  it('sem conexão, o diálogo continua aberto com o que foi digitado', async () => {
    stub('reception', charge(), { [`PUT ${PUT}`]: () => { throw new TypeError('Failed to fetch'); } });
    const user = userEvent.setup();
    renderAt('/financeiro');
    const dialog = await openSchedule(user);
    await generate(user, dialog, '2');
    await user.click(within(dialog).getByRole('button', { name: 'Salvar vencimentos' }));
    expect(await screen.findByText(/Sem conexão com o servidor/)).toBeInTheDocument();
    expect(amounts(dialog)).toEqual(['500,00', '500,00']);
  });
});

describe('cronograma na cobrança', () => {
  it('uma linha com o atraso, detalhe ao abrir, e o pagamento começa pelo valor atrasado', async () => {
    const { called } = stub('reception', late, { 'POST /api/payments': () => reply(201, { id: 'pay2' }), 'GET /api/receivables': () => ({ status: 'overdue', today: '2026-12-24', nextCursor: null, items: [] }) });
    const user = userEvent.setup();
    renderAt('/financeiro');
    const toggle = within(await row()).getByRole('button', { name: /^Vencimentos:/ });
    expect(toggle).toHaveTextContent(/^Vencimentos: 1 atrasada desde 10\/12\/2026, R\$\s200,00, 1 de 5 pagas$/);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await user.click(toggle);
    expect(within(screen.getByRole('list', { name: 'Vencimentos de Plano Pele' })).getAllByRole('listitem').slice(0, 3).map((entry) => entry.textContent?.replaceAll('\u00a0', ' '))).toEqual(['10/11/2026 R$ 200,00 Paga', '10/12/2026 R$ 200,00 Atrasada', '10/01/2027 R$ 200,00 A vencer']);
    await user.click(within(await row()).getByRole('button', { name: 'Registrar pagamento' }));
    const dialog = await screen.findByRole('dialog', { name: 'Registrar pagamento' });
    expect(within(dialog).getByLabelText('Valor recebido R$')).toHaveValue(200);
    expect(dialog).toHaveTextContent('Começa com o que está em atraso.');
    await user.click(within(dialog).getByRole('button', { name: 'Registrar' }));
    await waitFor(() => expect(called('POST', '/api/payments')[0]?.body).toMatchObject({ followupId: 'f1', amountCents: 20000 }));
  });

  it('explica a parcela sem cobrança e o que ficou sem vencimento', async () => {
    stub('reception', charge({ receivable: parts(0, 20000, 5000), installments: [item(1, '2027-01-10', 'upcoming'), item(2, '2027-02-10', 'void')] }));
    const user = userEvent.setup();
    renderAt('/financeiro');
    await user.click(within(await row()).getByRole('button', { name: /^Vencimentos:/ }));
    expect(await row()).toHaveTextContent('O valor total diminuiu depois do combinado. As parcelas “sem cobrança” não precisam mais ser pagas.');
    expect(await row()).toHaveTextContent(/R\$\s50,00 ainda sem vencimento: o valor total aumentou/);
  });

  it('sem a funcionalidade, definir vira convite, e o que existe continua visível e removível', async () => {
    stub('reception', charge({ offerType: 'procedure' }), { 'GET /api/saas/subscription': () => without('finance.installments') });
    const user = userEvent.setup();
    renderAt('/financeiro');
    const invite = await openSchedule(user);
    expect(invite).toHaveTextContent('Parcelas com vencimento estão disponíveis no Standard e no Pró.');
    expect(within(invite).queryByLabelText('Parcelas')).not.toBeInTheDocument();
    cleanup();
    const { called } = stub('reception', { ...late, offerType: 'procedure' }, { 'GET /api/saas/subscription': () => without('finance.installments') });
    renderAt('/financeiro');
    await user.click(within(await row()).getByRole('button', { name: /^Vencimentos:/ }));
    await user.click(screen.getByRole('button', { name: 'Remover vencimentos: Plano Pele' }));
    await user.click(within(await screen.findByRole('dialog', { name: 'Remover os vencimentos?' })).getByRole('button', { name: 'Remover' }));
    await waitFor(() => expect(called('PUT', PUT).map(({ body }) => body)).toEqual([{ expectedPriceCents: 100000, installments: [] }]));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('na ficha de quem está arquivado, só leitura', async () => {
    stub('admin', late, { 'GET /api/patients/p1': () => ({ ...marina, active: false }), 'GET /api/patients/p1/history': () => ({ patient: { ...marina, active: false }, events: [], pending: [] }) });
    const user = userEvent.setup();
    renderAt('/pacientes/p1?aba=financeiro');
    await user.click(await screen.findByRole('button', { name: /^Vencimentos:/ }));
    expect(screen.getByRole('list', { name: 'Vencimentos de Plano Pele' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Ajustar|Remover vencimentos|Definir/ })).not.toBeInTheDocument();
  });

  it('aparece no acompanhamento da ficha para quem recebe, e nunca para o profissional', async () => {
    stub('reception', late);
    renderAt('/pacientes/p1?aba=acompanhamentos');
    expect(await screen.findByRole('button', { name: /^Vencimentos:/ })).toBeInTheDocument();
    cleanup();
    const { payments: _payments, installments: _installments, receivable: _receivable, ...hidden } = late;
    const { refused, calls } = stub('professional', hidden, {}, [/receivables/, /installments/, /\/api\/payments/]);
    renderAt('/pacientes/p1?aba=acompanhamentos');
    expect(await screen.findByRole('article', { name: /Plano Pele/ })).toBeInTheDocument();
    expect(within(screen.getByRole('main')).queryByText(/[Vv]encimento/)).not.toBeInTheDocument();
    expect(calls.some(({ url }) => url.includes('receivables'))).toBe(false);
    expect(refused).toEqual([]);
  });
});

describe('Financeiro > A receber', () => {
  const debtor = (id: string, name: string, amountCents: number, dueOn: string | null, followups = [{ id: `f-${id}`, offerType: 'plan', offerName: 'Plano Pele', priceCents: 100000, amountCents, dueOn }]) => ({ patient: { id, name }, amountCents, dueOn, followups });
  /** Como a API: situação e cursor na URL; totais só para quem tem `finance`. */
  function serve(role: ClinicRole, pages: Record<string, { items: unknown[]; nextCursor?: string }>, routes: Routes = {}) {
    const session = stub(role, late, routes), original = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      const response = await original(url, init);
      if (!url.startsWith('/api/receivables')) return response;
      const search = new URLSearchParams(url.split('?')[1]), status = search.get('status')!, cursor = search.get('cursor');
      const page = pages[cursor ? `${status}:${cursor}` : status] ?? { items: [] };
      return new Response(JSON.stringify({ status, today: '2026-12-24', nextCursor: null, ...page, ...(role === 'admin' && { totals: parts(50000, 60000, 7000) }) }), { status: 200 });
    });
    return session;
  }

  it('a recepção vê a lista, sem os totais da clínica, e carrega mais', async () => {
    const { calls } = serve('reception', {
      overdue: { items: [debtor('p1', 'Marina Alves', 20000, '2026-12-10')], nextCursor: 'abc' },
      'overdue:abc': { items: [debtor('p2', 'João Dias', 30000, '2026-12-23', [{ id: 'x', offerType: 'quote', offerName: 'Pele e contorno', priceCents: 1, amountCents: 10000, dueOn: '2026-12-23' }, { id: 'y', offerType: 'procedure', offerName: 'Peeling', priceCents: 1, amountCents: 20000, dueOn: '2026-12-23' }])] },
    });
    const user = userEvent.setup();
    renderAt('/financeiro?tab=receivables');
    const list = await screen.findByRole('list', { name: 'Em atraso' });
    expect(list).toHaveTextContent(/Marina AlvesPlano: Plano Pele, venceu em 10\/12\/2026, há 14 diasR\$\s200,00/);
    expect(within(list).getByRole('link', { name: 'Marina Alves' })).toHaveAttribute('href', '/pacientes/p1?aba=financeiro');
    expect(screen.getAllByRole('button', { pressed: true })[0]).toHaveTextContent(/^Em atraso$/);
    expect(screen.queryByText(/ao todo/)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Carregar mais' }));
    await waitFor(() => expect(list).toHaveTextContent(/João DiasOrçamento: Pele e contorno, R\$\s100,00, venceu em 23\/12\/2026, há 1 diaAvulso: Peeling, R\$\s200,00/));
    expect(calls.some(({ url }) => url === '/api/receivables?status=overdue&cursor=abc')).toBe(true);
    expect(screen.queryByRole('button', { name: 'Carregar mais' })).not.toBeInTheDocument();
  });

  it('o administrador vê os totais e troca de situação pelo endereço', async () => {
    serve('admin', { undated: { items: [debtor('p1', 'Marina Alves', 7000, null)] } });
    const user = userEvent.setup(), router = renderAt('/financeiro?tab=receivables');
    expect(await screen.findByText(/Ninguém em atraso/)).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'A receber' })).toHaveTextContent(/R\$\s1\.170,00 ao todo/);
    expect(screen.getByRole('button', { name: /^Em atraso: R\$\s500,00$/ })).toHaveAttribute('aria-pressed', 'true');
    await user.click(screen.getByRole('button', { name: /^Sem vencimento: R\$\s70,00$/ }));
    expect(await screen.findByRole('list', { name: 'Sem vencimento' })).toHaveTextContent(/Marina AlvesPlano: Plano PeleR\$\s70,00/);
    expect(router.state.location.search).toEqual({ tab: 'receivables', due: 'undated' });
  });

  it('receber abre as cobranças do paciente e, depois, relê a lista, a fila, o caixa e o radar', async () => {
    const pages = { overdue: { items: [debtor('p1', 'Marina Alves', 20000, '2026-12-10')] } };
    const { called } = serve('reception', pages, { 'POST /api/payments': () => { pages.overdue.items = []; return reply(201, { id: 'pay2' }); } });
    const user = userEvent.setup();
    renderAt('/financeiro?tab=receivables');
    await user.click(await screen.findByRole('button', { name: 'Receber de Marina Alves' }));
    const list = await screen.findByRole('dialog', { name: 'Receber de Marina Alves' });
    await user.click(await within(list).findByRole('button', { name: 'Registrar pagamento' }));
    const dialog = await screen.findByRole('dialog', { name: 'Registrar pagamento' });
    await user.click(within(dialog).getByRole('button', { name: 'Registrar' }));
    await waitFor(() => expect(called('POST', '/api/payments')[0]?.body).toMatchObject({ amountCents: 20000 }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Registrar pagamento' })).not.toBeInTheDocument());
    await user.keyboard('{Escape}');
    expect(await screen.findByText(/Ninguém em atraso/)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('heading', { name: 'A receber' })).toHaveFocus());
  });

  it('falha diz o que houve e deixa tentar de novo', async () => {
    stub('reception', late, { 'GET /api/receivables': () => reply(500, { error: 'Falhou a lista.' }) });
    renderAt('/financeiro?tab=receivables');
    expect(await screen.findByText(/Falhou a lista/, undefined, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Tentar novamente' })).toBeInTheDocument();
  });

  it('o profissional não abre o Financeiro nem consulta o a receber', async () => {
    const { calls } = stub('professional', late, {}, [/receivables/]);
    renderAt('/financeiro?tab=receivables');
    expect(await screen.findByRole('status', { name: 'Sem acesso' })).toBeInTheDocument();
    expect(calls.some(({ url }) => url.includes('receivables'))).toBe(false);
  });
});
