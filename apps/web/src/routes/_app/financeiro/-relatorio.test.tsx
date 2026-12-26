import '@testing-library/jest-dom/vitest';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ClinicRole } from '@/lib/permissions';
import { renderAt, reply, stubSession, type Routes } from '@/test-session';
import { planEntitlements, subscriptionFor } from '@/test-subscription';

const API = '/api/finance/management-report';
const report = (month = '2026-12', extra: object = {}) => ({
  month, attendances: 9, noShows: 2, cancellations: 1, newPatients: 3,
  production: {
    totalCents: 180050,
    byProfessional: [{ userId: 'u1', name: 'Ana Souza', attendances: 5, valueCents: 120050 }, { userId: 'u2', name: '=Caio; Lima', attendances: 1, valueCents: 20000 }],
    withoutProfessional: { attendances: 2, valueCents: 40000 },
    byService: [{ procedureId: 'pr1', name: 'Limpeza de pele', attendances: 6, valueCents: 100050 }, { procedureId: 'pr2', name: 'Peeling', attendances: 2, valueCents: 80000 }],
    withoutValue: { attendances: 1 },
  },
  receivedCents: 95000, position: { date: '2026-12-23', receivableCents: 70000, overdueCents: 25000 }, ...extra,
});

let created: Blob[] = [], downloads: string[] = [];
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-23T15:00:00Z') });
  created = []; downloads = [];
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { if (this.download) downloads.push(this.download); });
  Object.assign(URL, { createObjectURL: (blob: Blob) => { created.push(blob); return 'blob:csv'; }, revokeObjectURL: () => {} });
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

function open(path = '/financeiro/relatorio', role: ClinicRole = 'admin', routes: Routes = {}) {
  const session = stubSession(role, { [`GET ${API}`]: () => report(), ...routes }, role === 'admin' ? [] : [/ \/api\/finance/]);
  return { ...session, user: userEvent.setup(), router: renderAt(path) };
}
const months = (calls: Array<{ url: string }>) => calls.filter(({ url }) => url.startsWith(API)).map(({ url }) => url.split('month=')[1]);
const sheet = (month = 'dezembro de 2026') => screen.findByRole('article', { name: `Relatório gerencial de ${month}` });
const cells = (table: HTMLElement) => within(table).getAllByRole('row').slice(1).map((row) => [...row.children].map((cell) => (cell.tagName === 'TH' ? cell.firstChild! : cell).textContent!.replace(/\s/g, ' ')));

describe('Relatório gerencial', () => {
  it('separa produção de recebido, em uma frase, e o mês da posição de hoje', async () => {
    open();
    const page = await sheet();
    const figure = (label: string) => within(page).getByText(label, { selector: 'dt' }).parentElement;
    expect(figure('Produção')).toHaveTextContent(/1\.800,50/);
    expect(figure('Recebido')).toHaveTextContent(/950,00/);
    expect(page).toHaveTextContent('Produção é o valor das sessões realizadas no mês; recebido é o dinheiro que entrou no mês');
    expect(page).toHaveTextContent('dezembro de 2026, até 23/12/2026');
    for (const [label, value] of [['Atendimentos', '9'], ['Pacientes novos', '3'], ['Faltas', '2'], ['Cancelados', '1']] as const) expect(figure(label)!.querySelector('dd')).toHaveTextContent(new RegExp(`^${value}$`));
    const today = within(page).getByRole('region', { name: 'Como está hoje, 23/12/2026' });
    expect(today).toHaveTextContent(/A receberR\$\s700,00Em atrasoR\$\s250,00/);
  });

  it('sem profissional e sem valor têm linha própria, e as duas tabelas fecham no mesmo total', async () => {
    open();
    const page = await sheet();
    const total = ['Total', '9', 'R$ 1.800,50'], withoutValue = ['Sem valor registrado', '1', '–Não soma na produção'];
    expect(cells(within(page).getByRole('table', { name: 'Produção por profissional' }))).toEqual([['Ana Souza', '5', 'R$ 1.200,50'], ['=Caio; Lima', '1', 'R$ 200,00'], ['Sem profissional', '2', 'R$ 400,00'], withoutValue, total]);
    expect(cells(within(page).getByRole('table', { name: 'Produção por serviço' }))).toEqual([['Limpeza de pele', '6', 'R$ 1.000,50'], ['Peeling', '2', 'R$ 800,00'], withoutValue, total]);
  });

  it('o CSV traz os números da tela, com BOM, ponto e vírgula e sem fórmula', async () => {
    const { user, calls } = open();
    await user.click(await screen.findByRole('button', { name: 'Baixar CSV' }));
    expect(downloads).toEqual(['relatorio-gerencial-2026-12.csv']);
    // O `Blob` do jsdom só se lê por aqui.
    const bytes = await new Promise<Uint8Array>((resolve) => { const reader = new FileReader(); reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer)); reader.readAsArrayBuffer(created[0]!); });
    expect([...bytes.slice(0, 3)]).toEqual([0xEF, 0xBB, 0xBF]);
    const month = 'dezembro de 2026, até 23/12/2026', today = 'hoje, 23/12/2026';
    expect(new TextDecoder().decode(bytes).split('\r\n')).toEqual([
      'Quadro;Item;Quantidade;Valor (R$);Período',
      `Resumo;Produção;;1800,50;${month}`, `Resumo;Recebido;;950,00;${month}`,
      `Resumo;Atendimentos realizados;9;;${month}`, `Resumo;Pacientes novos;3;;${month}`, `Resumo;Faltas;2;;${month}`, `Resumo;Cancelados;1;;${month}`,
      `Produção por profissional;Ana Souza;5;1200,50;${month}`, `Produção por profissional;"'=Caio; Lima";1;200,00;${month}`,
      `Produção por profissional;Sem profissional;2;400,00;${month}`, `Produção por profissional;Sem valor registrado;1;;${month}`,
      `Produção por serviço;Limpeza de pele;6;1000,50;${month}`, `Produção por serviço;Peeling;2;800,00;${month}`, `Produção por serviço;Sem valor registrado;1;;${month}`,
      `Posição de hoje;A receber;;700,00;${today}`, `Posição de hoje;Em atraso (parte do a receber);;250,00;${today}`, '',
    ]);
    expect(months(calls)).toEqual(['2026-12']);
  });

  it('troca de mês pela URL, sem passar do atual; em mês fechado a posição continua sendo a de hoje', async () => {
    const { user, calls, router } = open('/financeiro/relatorio?month=2027-03', 'admin', { [`GET ${API}`]: () => report(months(calls).at(-1)) });
    await sheet();
    expect(screen.getByRole('button', { name: 'Próximo mês: janeiro de 2027' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Mês anterior: novembro de 2026' }));
    const page = await sheet('novembro de 2026');
    expect(page).not.toHaveTextContent('novembro de 2026, até');
    expect(within(page).getByRole('region', { name: 'Como está hoje, 23/12/2026' })).toHaveTextContent('Não muda com o mês escolhido.');
    expect(router.state.location.search).toEqual({ month: '2026-11' });
    expect(months(calls)).toEqual(['2026-12', '2026-11']);
    expect(document.title).toBe('Relatório gerencial 2026-11');
  });

  it('imprime a folha; mês sem atendimento não mostra tabela vazia', async () => {
    const none = { attendances: 0, valueCents: 0 }, print = vi.fn();
    const { user } = open('/financeiro/relatorio', 'admin', { [`GET ${API}`]: () => report('2026-12', { attendances: 0, production: { totalCents: 0, byProfessional: [], withoutProfessional: none, byService: [], withoutValue: { attendances: 0 } } }) });
    vi.stubGlobal('print', print);
    expect(await sheet()).toHaveTextContent('Nenhum atendimento realizado em dezembro de 2026.');
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Imprimir ou salvar em PDF' }));
    expect(print).toHaveBeenCalledOnce();
  });

  it('em falha explica, deixa tentar de novo e não oferece baixar nem imprimir', async () => {
    let fail = true;
    const { user } = open('/financeiro/relatorio', 'admin', { [`GET ${API}`]: () => fail ? reply(400, { error: 'Mês inválido: use AAAA-MM.', code: 'MONTH_INVALID' }) : report() });
    expect(await screen.findByRole('alert')).toHaveTextContent('Mês inválido');
    expect(screen.queryByRole('button', { name: /CSV|Imprimir/ })).not.toBeInTheDocument();
    fail = false;
    await user.click(screen.getByRole('button', { name: 'Tentar novamente' }));
    await sheet();
  });

  it('abre pela Visão do mês, no mês em que se estava', async () => {
    open('/financeiro?tab=overview&month=2026-11', 'admin', { 'GET /api/finance/report': () => reply(500, { error: 'x' }) });
    expect(await screen.findByRole('link', { name: 'Relatório gerencial' })).toHaveAttribute('href', '/financeiro/relatorio?month=2026-11');
  });
});

describe('quem não alcança o relatório', () => {
  it.each(['reception', 'professional'] as const)('%s vê "Sem acesso" e nada é pedido', async (role) => {
    const { calls } = open('/financeiro/relatorio', role);
    expect(await screen.findByRole('status', { name: 'Sem acesso' })).toBeInTheDocument();
    expect(months(calls)).toEqual([]);
  });

  it('sem o plano, o convite no lugar e nada é pedido', async () => {
    const { calls } = open('/financeiro/relatorio', 'admin', { 'GET /api/saas/subscription': () => subscriptionFor('standard') });
    expect(await screen.findByRole('note')).toHaveTextContent(/relatório gerencial.*estão disponíveis no Pró/);
    expect(screen.getByRole('link', { name: 'Conheça os planos' })).toBeInTheDocument();
    expect(months(calls)).toEqual([]);
  });

  it('o plano que muda no meio do uso troca o relatório pelo aviso', async () => {
    let lost = false;
    open('/financeiro/relatorio', 'admin', {
      'GET /api/saas/subscription': () => lost ? subscriptionFor('pro', planEntitlements.pro.filter((feature) => feature !== 'finance.reports')) : subscriptionFor('pro'),
      [`GET ${API}`]: () => { lost = true; return reply(403, { error: 'x', code: 'SAAS_CAPABILITY_REQUIRED' }); },
    });
    expect(await screen.findByRole('heading', { name: 'Recurso indisponível' })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Escolher o mês' })).not.toBeInTheDocument());
  });
});
