import '@testing-library/jest-dom/vitest';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ClinicRole } from '@/lib/permissions';
import { renderAt, reply, stubSession, type Call, type Routes } from '@/test-session';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const marina = { id: 'p1', fullName: 'Marina Alves', phone: '(88) 99999-0000', email: 'marina@example.com', cpf: '12345678901', birthDate: '1990-01-01', active: true };
const ana = { ...marina, id: 'p2', fullName: 'Ana Antiga', phone: '(88) 98888-0000', email: null, active: false };
const removal = (extra: object = {}) => ({ archived: false, action: 'archive', records: {}, pending: [], openBalanceCents: 0, anamnesisLinks: 0, ...extra });
const answered = { id: 'an1', title: 'Anamnese geral', required: true, answered: true, submittedAt: '2026-10-01T10:00:00Z' };
const plan = { id: 'f1', patientId: 'p2', offerType: 'plan', offerId: 'o1', offerName: 'Plano Pele', status: 'completed', blocked: false, priceCents: 50000, createdAt: '2026-09-29T10:00:00Z', items: [{ id: 'i1', procedureId: 'pr1', procedureName: 'Peeling', sessionsTotal: 3, sessionsPerformed: 3 }], contracts: [], anamneses: [answered], payments: [] };
const charge = { ...plan, id: 'c1', offerType: 'procedure', offerName: 'Limpeza de pele', completedAt: '2026-12-20T15:00:00Z', priceCents: 15000, anamneses: [], items: [{ ...plan.items[0], id: 'i2', procedureName: 'Limpeza de pele', sessionsTotal: 1, sessionsPerformed: 1 }] };
const events = [
  { type: 'attendance', at: '2026-12-20T15:00:00Z', title: 'Limpeza de pele realizado', details: { id: 'a1', status: 'performed', standalone: true, followupId: 'c1', photos: [] } },
  { type: 'anamnesis', at: '2026-12-01T15:00:00Z', title: 'Ficha avulsa', details: { id: 'an9', procedureId: 'pr1', titleSnapshot: 'Ficha avulsa', submittedAt: null } },
];
const attendance = { id: 'a1', patientId: 'p2', procedureName: 'Limpeza de pele', performedAt: '2026-12-20T15:00:00Z', status: 'performed', standalone: true, followupId: 'c1', notes: 'Pele reagiu bem.', data: {}, photos: [] };

function open(path: string, role: ClinicRole = 'admin', routes: Routes = {}) {
  let calls: Call[] = [];
  // O `fetch` falso casa só pelo caminho: a query da chamada em curso diz qual das duas listas é.
  const query = (text: string) => calls.at(-1)!.url.includes(text);
  const session = stubSession(role, {
    'GET /api/patients': () => query('archived=true') ? [ana] : [marina],
    'GET /api/followups': () => query('patientId=p2') ? [plan, charge] : [],
    'GET /api/patients/p1/history': () => ({ patient: marina, events: [], pending: [] }),
    'GET /api/patients/p2/history': () => ({ patient: ana, events, pending: [] }),
    'GET /api/patients/p1/removal': () => removal(),
    'GET /api/attendances/a1': () => attendance,
    ...routes,
  }, role === 'admin' ? [] : [/\/(removal|archive|unarchive)$/]);
  calls = session.calls;
  return { ...session, user: userEvent.setup(), router: renderAt(path) };
}
const buttons = (scope: HTMLElement) => within(scope).queryAllByRole('button').map((button) => button.getAttribute('aria-label') ?? button.textContent!.trim());
const settled = () => new Promise((resolve) => setTimeout(resolve, 50));

describe('lista de pacientes', () => {
  it('o filtro Arquivados pede outra lista, fica na URL e reativa dali', async () => {
    const { user, calls, called, router } = open('/pacientes', 'admin', { 'POST /api/patients/p2/unarchive': () => ({ ...ana, active: true }) });
    expect(await screen.findByText('Marina Alves')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Excluir/ })).not.toBeInTheDocument();
    expect(calls.some(({ url }) => url.includes('archived=true'))).toBe(false);
    await user.click(within(screen.getByRole('group', { name: 'Situação do cadastro' })).getByText('Arquivados'));
    expect(await screen.findByText('Ana Antiga')).toBeInTheDocument();
    expect(router.state.location.search).toEqual({ archived: true });
    expect(screen.queryByText('Marina Alves')).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /^Editar/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Reativar Ana Antiga' }));
    await waitFor(() => expect(called('POST', '/api/patients/p2/unarchive')).toHaveLength(1));
    expect(await screen.findByText('Paciente reativado.')).toBeInTheDocument();
  });

  it('arquiva pela lista, depois de confirmar', async () => {
    const { user, called } = open('/pacientes', 'admin', { 'POST /api/patients/p1/archive': () => ({ ...marina, active: false }) });
    await user.click(await screen.findByRole('button', { name: 'Arquivar Marina Alves' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Arquivar Marina Alves?' }));
    await waitFor(() => expect(dialog.getByRole('button', { name: 'Arquivar paciente' })).toBeEnabled());
    expect(called('POST', '/api/patients/p1/archive')).toHaveLength(0);
    await user.click(dialog.getByRole('button', { name: 'Arquivar paciente' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(called('POST', '/api/patients/p1/archive')[0]!.body).toEqual({ acceptOpenBalance: false });
  });

  it.each(['professional', 'reception'] as const)('%s não arquiva nem vê arquivados, nem pela URL', async (role) => {
    const { calls, refused } = open('/pacientes?archived=true', role);
    expect(await screen.findByText('Marina Alves')).toBeInTheDocument();
    expect(screen.queryByText('Arquivados')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Arquivar|Reativar/ })).not.toBeInTheDocument();
    expect(calls.some(({ url }) => url.includes('archived'))).toBe(false);
    expect(refused).toEqual([]);
  });
});

describe('arquivar pelo Cadastro', () => {
  const section = async () => within(await screen.findByRole('region', { name: 'Arquivar paciente' }));

  it.each(['professional', 'reception'] as const)('%s não vê a seção nem consulta', async (role) => {
    const { calls, refused } = open('/pacientes/p1?aba=cadastro', role, { 'GET /api/patients/p1': () => marina });
    expect(await screen.findByRole('heading', { name: 'Dados cadastrais' })).toBeInTheDocument();
    await settled();
    expect(screen.queryByText('Arquivar paciente')).not.toBeInTheDocument();
    expect(calls.some(({ url }) => url.includes('removal'))).toBe(false);
    expect(refused).toEqual([]);
  });

  it('com pendências, lista o que resolver com o caminho de cada uma e não deixa arquivar', async () => {
    open('/pacientes/p1?aba=cadastro', 'admin', { 'GET /api/patients/p1/removal': () => removal({ pending: [
      { type: 'followup', id: 'f1', label: 'Plano Pele' }, { type: 'contract', id: 'k1', label: 'Contrato padrão', followupId: 'f1' },
      { type: 'appointment', id: 'g1', startsAt: '2099-01-10T15:00:00Z' }, { type: 'appointment', id: 'g2', startsAt: '2026-01-10T15:00:00Z' }, { type: 'operation', id: 'x1', label: 'contract.generate' },
    ] }) });
    const area = await section();
    const list = within(await area.findByRole('group', { name: 'Resolva antes de arquivar' }));
    expect(list.getAllByRole('listitem')).toHaveLength(5);
    expect(list.getByRole('link', { name: 'Plano Pele' })).toHaveAttribute('href', '/pacientes/p1?aba=acompanhamentos');
    expect(list.getByRole('link', { name: 'Contrato padrão' })).toHaveAttribute('href', '/pacientes/p1?aba=acompanhamentos#followup-contract-k1');
    expect(list.getAllByRole('link', { name: /Agendamento de/ }).map((link) => link.getAttribute('href'))).toEqual(['/agenda', '/agenda?vencidos=2026-01-10']);
    expect(list.queryByText(/contract\.generate/)).not.toBeInTheDocument();
    expect(area.queryByRole('button', { name: 'Arquivar paciente' })).not.toBeInTheDocument();
  });

  it('com saldo, diz o valor e só então aceita; "Apagar" não é oferecido nem sem registros', async () => {
    const { user, called } = open('/pacientes/p1?aba=cadastro', 'admin', { 'GET /api/patients/p1/removal': () => removal({ action: 'erase', openBalanceCents: 35000, anamnesisLinks: 2 }), 'POST /api/patients/p1/archive': () => ({ ...marina, active: false }) });
    await user.click(await (await section()).findByRole('button', { name: 'Arquivar paciente' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Arquivar Marina Alves?' }));
    expect(await dialog.findByText(/Falta receber R\$\s350,00/)).toBeInTheDocument();
    expect(dialog.getByText(/sai do a receber/, { selector: 'p[role=status]' })).toBeInTheDocument();
    expect(dialog.getByText(/2 links de anamnese sem resposta deixam de funcionar/)).toBeInTheDocument();
    expect(screen.queryByText(/apagar/i)).not.toBeInTheDocument();
    await user.click(dialog.getByRole('button', { name: 'Arquivar com saldo em aberto' }));
    await waitFor(() => expect(called('POST', '/api/patients/p1/archive')[0]!.body).toEqual({ acceptOpenBalance: true }));
  });

  it('o que surge entre a conferência e a confirmação aparece no diálogo, sem arquivar', async () => {
    const refusals = [
      reply(409, { error: 'Há saldo.', code: 'PATIENT_HAS_BALANCE', openBalanceCents: 12000 }),
      reply(409, { error: 'Há pendências.', code: 'PATIENT_HAS_PENDING', pending: [{ type: 'followup', id: 'f1', label: 'Plano novo' }] }),
    ];
    const { user, called } = open('/pacientes/p1?aba=cadastro', 'admin', { 'POST /api/patients/p1/archive': () => refusals.shift() });
    await user.click(await (await section()).findByRole('button', { name: 'Arquivar paciente' }));
    const dialog = await screen.findByRole('dialog');
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Arquivar paciente' })).toBeEnabled());
    await user.click(within(dialog).getByRole('button', { name: 'Arquivar paciente' }));
    expect(await within(dialog).findByText(/Falta receber R\$\s120,00/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Arquivar com saldo em aberto' }));
    expect(await within(dialog).findByRole('link', { name: 'Plano novo' })).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: /Arquivar/ })).not.toBeInTheDocument();
    expect(called('POST', '/api/patients/p1/archive').map(({ body }) => body)).toEqual([{ acceptOpenBalance: false }, { acceptOpenBalance: true }]);
  });
});

describe('ficha arquivada', () => {
  it('nenhuma aba tem ação de escrita, e a exportação continua', async () => {
    const { user, calls } = open('/pacientes/p2');
    const banner = within(await screen.findByRole('region', { name: 'Paciente arquivado' }));
    expect(banner.getByRole('button', { name: 'Reativar' })).toBeEnabled();
    const header = screen.getByRole('heading', { level: 1 }).closest('header')!;
    expect(buttons(header)).toEqual(['Mais ações']);
    const found: Record<string, string[]> = {};
    for (const tab of screen.getAllByRole('tab')) {
      await user.click(tab);
      const panel = await screen.findByRole('tabpanel', { name: tab.textContent! });
      await settled();
      for (const expand of within(panel).queryAllByRole('button', { name: /^Expandir/ })) await user.click(expand);
      found[tab.textContent!] = buttons(panel);
      expect(within(panel).queryByRole('link', { name: /Anexar fotos|Preencher|Agendar|Registrar/ })).not.toBeInTheDocument();
    }
    for (const [tab, names] of Object.entries(found)) expect([tab, names.filter((name) => !/^(Ver|Exportar|Mostrar|Minimizar)/.test(name))]).toEqual([tab, []]);
    expect(found.Cadastro).toEqual(['Exportar dados (LGPD)']);
    // Os acompanhamentos dele não vêm na lista da clínica.
    expect(calls.some(({ url }) => url === '/api/followups?patientId=p2')).toBe(true);
    await user.click(screen.getByRole('button', { name: 'Mais ações' }));
    expect((await screen.findAllByRole('menuitem')).map((item) => item.textContent!.trim())).toEqual(['Relacionamento', 'Exportar dados (LGPD)']);
    expect(calls.filter(({ method }) => method !== 'GET')).toEqual([]);
  });

  it('o financeiro mostra o que ficou por receber, sem receber dali', async () => {
    open('/pacientes/p2?aba=financeiro');
    expect(await screen.findByText(/não entra no a receber da clínica/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Registrar pagamento|Pix/ })).not.toBeInTheDocument();
  });

  it('reativar com o contato em outro cadastro explica qual, e reativar de vez devolve as ações', async () => {
    let active = false, tries = 0;
    const { user } = open('/pacientes/p2', 'admin', {
      'GET /api/patients/p2/history': () => ({ patient: { ...ana, active }, events, pending: [] }),
      'POST /api/patients/p2/unarchive': () => {
        if (++tries === 1) return reply(409, { error: 'Contato em uso.', code: 'PATIENT_CONTACT_IN_USE', fields: { phone: 'Telefone já usado por outro paciente.' } });
        active = true;
        return { ...ana, active };
      },
    });
    await user.click(await screen.findByRole('button', { name: 'Reativar' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Ana Antiga continua no arquivo' }));
    expect(dialog.getByRole('alert')).toHaveTextContent('Telefone já usado por outro paciente.');
    await user.click(dialog.getByRole('button', { name: 'Entendi' }));
    await user.click(await screen.findByRole('button', { name: 'Reativar' }));
    expect(await screen.findByRole('button', { name: 'Agendar' })).toBeEnabled();
    expect(screen.queryByRole('region', { name: 'Paciente arquivado' })).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1 })).toHaveFocus();
  });

  it('o atendimento abre para consulta, com o nome que não está na lista de ativos', async () => {
    open('/pacientes/p2/atendimentos/a1');
    expect(await screen.findByText('Pele reagiu bem.')).toBeInTheDocument();
    expect(await screen.findByRole('link', { name: 'Ana Antiga' })).toBeInTheDocument();
    expect(await screen.findByText(/Paciente arquivado\. O registro fica só para consulta/)).toBeInTheDocument();
    await settled();
    expect(screen.queryByRole('button', { name: /Salvar|Cancelar|Registrar|Adicionar|Enviar|Marcar/ })).not.toBeInTheDocument();
  });

  it.each(['/pacientes/p2/avulso/pr1', '/pacientes/p2/anamneses/an9'])('%s não abre formulário de escrita', async (path) => {
    open(path, 'admin', { 'GET /api/procedures': () => [{ id: 'pr1', name: 'Limpeza de pele', durationMinutes: 30, priceCents: 15000, active: true }], 'GET /api/patients/p2/history': () => ({ patient: ana, events: [{ ...events[1], details: { ...events[1]!.details, schemaSnapshot: { type: 'object', properties: { alergia: { type: 'string', title: 'Alergia' } } } } }], pending: [] }) });
    expect(await screen.findByText(/Paciente arquivado\. O registro fica só para consulta/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Salvar|Enviar|Registrar|Concluir/ })).not.toBeInTheDocument();
  });
});

it('uma escrita recusada porque o paciente foi arquivado por outra pessoa diz isso', async () => {
  const { user } = open('/pacientes/p1?aba=cadastro', 'admin', { 'PUT /api/patients/p1': () => reply(409, { error: 'x', code: 'PATIENT_ARCHIVED' }), 'PATCH /api/patients/p1': () => reply(409, { error: 'x', code: 'PATIENT_ARCHIVED' }) });
  await user.click(await screen.findByRole('button', { name: 'Editar paciente' }));
  await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: /Salvar/ }));
  expect((await screen.findAllByText(/Nada foi salvo: este paciente está arquivado/)).length).toBeGreaterThan(0);
});
