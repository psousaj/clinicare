import '@testing-library/jest-dom/vitest';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ClinicRole } from '@/lib/permissions';
import { renderAt, reply, stubSession, type Routes } from '@/test-session';

// O Sonner repete no próximo `Toaster` os avisos ainda ativos.
afterEach(() => { cleanup(); toast.dismiss(); vi.unstubAllGlobals(); });

/** O que a API recusa (403) a cada papel: nenhuma aba pode pedir. */
const denied: Record<ClinicRole, RegExp[]> = {
  admin: [],
  professional: [/ \/api\/team/, / \/api\/payments/, /\/removal$/],
  reception: [/^GET \/api\/patients\/[^/]+\/(history|relationship|export|removal|clinical-notes|problems|attachments)$/, /patient-attachments/, / \/api\/attendances/, / \/api\/signature-/, /anamnes/, /followup-contracts/, / \/api\/team/],
};
const patient = { id: 'p1', fullName: 'Marina Alves', phone: '(88) 99999-0000', email: 'marina@example.com', birthDate: '1990-01-01', cpf: '12345678901', createdAt: '2026-09-29T10:00:00Z' };
const items = [{ id: 'i1', procedureId: 'pr1', procedureName: 'Peeling', sessionsTotal: 3, sessionsPerformed: 1 }];
const plan = { id: 'f1', patientId: 'p1', offerType: 'plan', offerId: 'o1', offerName: 'Plano Pele', status: 'active', blocked: false, priceCents: 50000, createdAt: '2026-09-29T10:00:00Z', items, contracts: [], anamneses: [] };
const charge = { ...plan, id: 'c1', offerType: 'procedure', offerName: 'Limpeza de pele', status: 'completed', completedAt: '2026-12-20T15:00:00Z', priceCents: 15000, items: [{ ...items[0], id: 'i2', procedureName: 'Limpeza de pele', sessionsTotal: 1 }] };
const attendance = (id: string, title: string) => ({ type: 'attendance', at: '2026-12-20T15:00:00Z', title, details: { id, status: 'performed', standalone: false, photos: [] } });
const history = (events: unknown[] = [attendance('a1', 'Peeling realizado')]) => ({ patient: { ...patient, notes: 'Pele sensível' }, events, pending: [] });

function open(role: ClinicRole, search = '', routes: Routes = {}) {
  const followups = [plan, charge].map((followup) => role === 'professional' ? followup : { ...followup, payments: [{ id: `pay-${followup.id}`, amountCents: 5000, method: 'pix', installments: 1, receivedAt: '2026-12-21T15:00:00Z' }] });
  const session = stubSession(role, {
    'GET /api/patients': () => [patient], 'GET /api/patients/p1': () => patient, 'GET /api/patients/p1/history': () => history(), 'GET /api/followups': () => followups,
    'GET /api/patients/p1/removal': () => ({ archived: false, action: 'archive', records: {}, pending: [], openBalanceCents: 0, anamnesisLinks: 0 }), ...routes,
  }, denied[role]);
  return { ...session, user: userEvent.setup(), router: renderAt(`/pacientes/p1${search}`) };
}
const tabs = async () => (await screen.findAllByRole('tab')).map((tab) => tab.textContent);
const activeTab = () => screen.getByRole('tab', { selected: true });
const settled = () => new Promise((resolve) => setTimeout(resolve, 50));

describe('dados para contratos no cadastro', () => {
  const contractData = async () => (await screen.findByRole('heading', { name: 'Dados para contratos' })).parentElement!;

  it('mostra os quatro campos, com o que falta como não informado', async () => {
    open('reception', '?aba=cadastro', { 'GET /api/patients/p1': () => ({ ...patient, rg: '2001002003-4', address: 'Rua A, 10', maritalStatus: 'stable_union', profession: null }) });
    const terms = within(await contractData()).getAllByRole('term').map((term) => [term.textContent, term.nextElementSibling!.textContent]);
    expect(terms).toEqual([['RG', '2001002003-4'], ['Estado civil', 'União estável'], ['Profissão', 'Não informado'], ['Endereço', 'Rua A, 10']]);
  });

  it('sem nenhum deles, fica em uma linha', async () => {
    open('admin', '?aba=cadastro');
    expect(await contractData()).toHaveTextContent('RG, endereço, estado civil e profissão ainda não informados.');
    expect(within(await contractData()).queryByRole('term')).not.toBeInTheDocument();
  });
});

describe('telefone corrigido no cadastro', () => {
  async function save(role: ClinicRole, revokedContractLinks: number) {
    const session = open(role, '?aba=cadastro', { 'PUT /api/patients/p1': () => ({ ...patient, revokedContractLinks }) });
    await session.user.click(await screen.findByRole('button', { name: 'Editar paciente' }));
    const phone = within(await screen.findByRole('dialog', { name: 'Editar paciente' })).getByLabelText('Telefone');
    await session.user.clear(phone);
    await session.user.type(phone, '88988887777');
    const reads = session.called('GET', '/api/followups').length;
    await session.user.click(screen.getByRole('button', { name: 'Salvar alterações' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Editar paciente' })).not.toBeInTheDocument());
    expect(session.called('GET', '/api/followups').length).toBeGreaterThan(reads);
    return session;
  }

  it('sem link cancelado, só confirma que salvou', async () => {
    await save('admin', 0);
    expect(await screen.findByText('Dados do paciente atualizados.')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('avisa que o link do número antigo foi cancelado e leva ao contrato', async () => {
    const { user, router } = await save('professional', 1);
    const notice = within(await screen.findByRole('dialog', { name: 'O contrato precisa de um link novo' }));
    expect(notice.getByText(/Os dados foram salvos.*o link de assinatura criado antes não funciona mais/)).toBeVisible();
    expect(notice.getByText(/Se o paciente já tinha começado a assinar, use “Reprocessar PDF”, no menu do contrato, antes de enviar\./)).toBeVisible();
    expect(screen.queryByText('Dados do paciente atualizados.')).not.toBeInTheDocument();
    await user.click(notice.getByRole('link', { name: 'Ver contrato' }));
    await waitFor(() => expect(router.state.location.search).toEqual({ aba: 'acompanhamentos' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('com mais de um contrato, fala de todos', async () => {
    await save('admin', 2);
    const notice = within(await screen.findByRole('dialog', { name: 'Os contratos precisam de links novos' }));
    expect(notice.getByText(/Se o paciente já tinha começado a assinar algum, use “Reprocessar PDF”/)).toBeVisible();
    expect(notice.getByRole('link', { name: 'Ver contratos' })).toBeVisible();
  });

  it('a recepção, que não vê contratos, sabe a quem pedir, e o foco vai para o nome do paciente', async () => {
    const { user, refused } = await save('reception', 2);
    const notice = within(await screen.findByRole('dialog', { name: 'Os contratos precisam de links novos' }));
    expect(notice.getByText(/os links de assinatura de 2 contratos.*Peça a quem cuida dos contratos/)).toBeVisible();
    expect(notice.queryByText(/Reprocessar PDF/)).not.toBeInTheDocument();
    expect(notice.queryByRole('link')).not.toBeInTheDocument();
    await user.click(notice.getByRole('button', { name: 'Entendi' }));
    await waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Marina Alves' })).toHaveFocus());
    expect(refused).toEqual([]);
  });
});

describe('abas da ficha por papel', () => {
  it.each([
    ['admin', ['Resumo', 'Atendimentos', 'Prontuário', 'Anexos', 'Acompanhamentos', 'Orçamentos', 'Financeiro', 'Cadastro']],
    ['professional', ['Resumo', 'Atendimentos', 'Prontuário', 'Anexos', 'Acompanhamentos', 'Cadastro']],
    ['reception', ['Resumo', 'Acompanhamentos', 'Orçamentos', 'Financeiro', 'Cadastro']],
  ] as const)('%s vê só as suas e abre cada uma sem nenhuma consulta recusada', async (role, expected) => {
    const { user, refused, called, router } = open(role);
    expect(await tabs()).toEqual(expected);
    const heading: Record<string, string> = { Resumo: 'Agendamentos em aberto', Atendimentos: 'Atendimentos realizados', Prontuário: 'Evolução', Anexos: 'Anexos', Acompanhamentos: 'Acompanhamentos', Orçamentos: 'Orçamentos', Financeiro: 'Acompanhamentos', Cadastro: 'Dados cadastrais' };
    for (const name of expected) {
      await user.click(screen.getByRole('tab', { name }));
      expect(await within(screen.getByRole('tabpanel', { name })).findByRole('heading', { name: heading[name]!, level: 2 })).toBeInTheDocument();
      expect(router.state.location.search).toEqual(name === 'Resumo' ? {} : { aba: name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase() });
      await settled();
      if (role === 'professional') expect(document.body).not.toHaveTextContent(/Falta receber|Já recebido|Registrar pagamento/);
      if (role === 'reception') expect(document.body).not.toHaveTextContent(/Pele sensível|Registrar atendimento|Novo acompanhamento/);
    }
    expect(refused).toEqual([]);
    // A recepção lê o cadastro pela rota sem histórico; quem atende, só pelo histórico.
    expect([called('GET', '/api/patients/p1').length > 0, called('GET', '/api/patients/p1/history').length > 0]).toEqual(role === 'reception' ? [true, false] : [false, true]);
  });

  it.each([
    ['admin', '?aba=nao-existe'], ['admin', '?aba=123'], ['admin', '?aba='], ['reception', '?aba=prontuario'], ['reception', '?aba=anexos'], ['professional', '?aba=financeiro'], ['reception', '?aba=atendimentos'],
  ] as const)('%s em %s cai em Resumo, sem montar a aba pedida', async (role, search) => {
    const { refused } = open(role, search);
    expect(await screen.findByRole('heading', { name: 'Agendamentos em aberto' })).toBeInTheDocument();
    expect(activeTab()).toHaveTextContent('Resumo');
    expect(screen.getAllByRole('tabpanel')).toHaveLength(1);
    await settled();
    expect(refused).toEqual([]);
  });

  it('setas, Home e End trocam de aba, e voltar devolve a anterior', async () => {
    const { user, router } = open('admin', '?aba=financeiro');
    await screen.findByRole('heading', { name: 'Acompanhamentos', level: 2 });
    await user.click(activeTab());
    await user.keyboard('{ArrowRight}');
    await waitFor(() => expect(activeTab()).toHaveTextContent('Cadastro'));
    expect(activeTab()).toHaveFocus();
    await user.keyboard('{Home}');
    await waitFor(() => expect(activeTab()).toHaveTextContent('Resumo'));
    await user.keyboard('{End}');
    await waitFor(() => expect(router.state.location.search).toEqual({ aba: 'cadastro' }));
    router.history.back();
    await waitFor(() => expect(activeTab()).toHaveTextContent('Resumo'));
  });
});

describe('topo da ficha', () => {
  it.each([
    ['admin', ['Agendar', 'Registrar atendimento'], ['Atendimento avulso', 'Novo acompanhamento', 'Relacionamento', 'Novo orçamento', 'Editar paciente', 'Exportar dados (LGPD)']],
    ['professional', ['Agendar', 'Registrar atendimento'], ['Atendimento avulso', 'Novo acompanhamento', 'Relacionamento', 'Editar paciente']],
    ['reception', ['Agendar'], ['Novo orçamento', 'Editar paciente']],
  ] as const)('%s tem as ações do papel, com nome e contato à vista', async (role, actions, more) => {
    const { user } = open(role, '?aba=cadastro');
    expect(await screen.findByRole('heading', { level: 1, name: 'Marina Alves' })).toBeInTheDocument();
    const header = within(screen.getByRole('heading', { level: 1 }).closest('header')!);
    expect(header.getByText(/^\d+ anos$/)).toBeInTheDocument();
    expect(header.getByRole('link', { name: patient.phone })).toHaveAttribute('href', 'tel:88999990000');
    expect(header.getByRole('link', { name: patient.email })).toHaveAttribute('href', 'mailto:marina@example.com');
    expect(header.getAllByRole('button').map((button) => button.textContent!.trim())).toEqual([...actions, 'Mais']);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Mais ações' })).toBeEnabled());
    await user.click(screen.getByRole('button', { name: 'Mais ações' }));
    await waitFor(() => expect(screen.getAllByRole('menuitem').map((item) => item.textContent!.trim())).toEqual(more));
  });

  it('registrar atendimento oferece primeiro a sessão contratada, e o avulso à parte', async () => {
    const { user } = open('admin', '', { 'GET /api/followups': () => [plan, { ...plan, id: 'f2', offerName: 'Plano Corpo', status: 'idle', items: [{ ...items[0], id: 'i9' }] }] });
    await user.click(await screen.findByRole('button', { name: 'Registrar atendimento' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Registrar atendimento' }));
    expect(await dialog.findByRole('link', { name: /Peeling.*Plano Pele · 1 de 3/ })).toHaveAttribute('href', '/pacientes/p1/novo-atendimento/i1');
    expect(dialog.getAllByRole('link')).toHaveLength(1);
    expect(dialog.getByText(/Ainda sem sessões liberadas: Plano Corpo/)).toBeInTheDocument();
    await user.click(dialog.getByRole('button', { name: /Atendimento avulso/ }));
    expect(await screen.findByLabelText('Procedimento')).toBeInTheDocument();
  });

  it('sem sessão contratada, registrar atendimento vai direto ao avulso', async () => {
    const { user, called } = open('professional', '', { 'GET /api/followups': () => [] });
    await waitFor(() => expect(called('GET', '/api/followups')).not.toHaveLength(0));
    await user.click(await screen.findByRole('button', { name: 'Registrar atendimento' }));
    expect(await screen.findByLabelText('Procedimento')).toBeInTheDocument();
  });
});

describe('conteúdo das abas', () => {
  it('atendimentos são uma lista só, com o resto em "Ver mais"', async () => {
    const { user } = open('admin', '?aba=atendimentos', { 'GET /api/patients/p1/history': () => history(Array.from({ length: 12 }, (_, index) => attendance(`a${index}`, `Sessão ${index} realizado`))) });
    const list = within(await screen.findByRole('region', { name: 'Atendimentos realizados' }));
    expect(list.getAllByRole('listitem')).toHaveLength(10);
    await user.click(list.getByRole('button', { name: 'Ver mais 2 atendimentos' }));
    expect(list.getAllByRole('listitem')).toHaveLength(12);
    expect(list.getByRole('link', { name: 'Sessão 11' })).toHaveAttribute('href', '/pacientes/p1/atendimentos/a11');
    expect(screen.queryByRole('heading', { name: 'Fotos por sessão' })).not.toBeInTheDocument();
  });

  it('o financeiro soma o saldo do paciente e deixa receber ali', async () => {
    open('reception', '?aba=financeiro');
    // R$ 650,00 contratados, R$ 50,00 pagos em cada cobrança.
    expect((await screen.findByText('Já recebido')).closest('dl')).toHaveTextContent(/Falta receberR\$\s550,00Já recebidoR\$\s100,00/);
    expect(screen.getAllByRole('button', { name: 'Registrar pagamento' })).toHaveLength(2);
  });

  it('a recepção vê o cadastro com o aviso de observações, sem o texto', async () => {
    open('reception', '?aba=cadastro');
    expect(await screen.findByText('123.456.789-01')).toBeInTheDocument();
    expect(screen.queryByText('Observações')).not.toBeInTheDocument();
    cleanup();
    open('professional', '?aba=cadastro');
    expect(await screen.findByText('Pele sensível')).toBeInTheDocument();
  });

  it('cada aba vazia diz o que fazer', async () => {
    const { user } = open('admin', '', { 'GET /api/patients/p1/history': () => history([]), 'GET /api/followups': () => [] });
    expect(await screen.findByText('Nenhum agendamento em aberto.')).toBeInTheDocument();
    for (const [name, text] of [['Atendimentos', /Nenhum atendimento registrado/], ['Acompanhamentos', /Inicie um acompanhamento/], ['Financeiro', /Nada para receber/]] as const) {
      await user.click(screen.getByRole('tab', { name }));
      expect(await screen.findByText(text)).toBeInTheDocument();
    }
  });

  it('paciente que não existe mostra o erro e mantém a volta para a lista', async () => {
    open('admin', '', { 'GET /api/patients/p1/history': () => reply(404, { error: 'Paciente não encontrado.' }) });
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Agendar' })).toBeDisabled();
    expect(screen.getAllByRole('link', { name: 'Pacientes' }).length).toBeGreaterThan(0);
  });
});
