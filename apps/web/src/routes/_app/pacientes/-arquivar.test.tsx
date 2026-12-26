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
    'GET /api/patients/p2/removal': () => removal({ archived: true, action: 'unarchive', records: { attendances: 1, followups: 2 } }),
    'GET /api/attendances/a1': () => attendance,
    ...routes,
  }, role === 'admin' ? [] : [/\/(removal|archive|unarchive|erase)$/]);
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
    expect(screen.queryByText(/Arquivar paciente|apagar/i)).not.toBeInTheDocument();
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

  it('com saldo, diz o valor e só então aceita', async () => {
    const { user, called } = open('/pacientes/p1?aba=cadastro', 'admin', { 'GET /api/patients/p1/removal': () => removal({ openBalanceCents: 35000, anamnesisLinks: 2 }), 'POST /api/patients/p1/archive': () => ({ ...marina, active: false }) });
    await user.click(await (await section()).findByRole('button', { name: 'Arquivar paciente' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Arquivar Marina Alves?' }));
    expect(await dialog.findByText(/Falta receber R\$\s350,00/)).toBeInTheDocument();
    expect(dialog.getByText(/sai do a receber/, { selector: 'p[role=status]' })).toBeInTheDocument();
    expect(dialog.getByText(/2 links de anamnese sem resposta deixam de funcionar/)).toBeInTheDocument();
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

describe('apagar', () => {
  const removes = { consents: 1, appointmentConfirmations: 0, appointmentItems: 3, recoveryActions: 0, quotes: 2, opportunityEvents: 4, opportunities: 1, appointments: 2, anamneses: 1, pendingOperations: 0 };
  const erasable = { action: 'erase', removes, pending: [{ type: 'appointment', id: 'g1', startsAt: '2099-01-10T15:00:00Z' }] };
  const start = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(await screen.findByRole('button', { name: 'Apagar cadastro' }));
    return within(await screen.findByRole('dialog', { name: /Apagar .+ de vez\?/ }));
  };
  const confirm = async (user: ReturnType<typeof userEvent.setup>, dialog: ReturnType<typeof within>, name: string) => {
    const field = dialog.getByLabelText('Para confirmar, digite o nome completo');
    await user.clear(field);
    await user.type(field, name);
    await user.click(dialog.getByRole('button', { name: 'Apagar de vez' }));
  };

  it('diz o que some junto, confere o nome e, depois de apagar, relê a lista sem pedir de novo o que não existe', async () => {
    let erased = false;
    const { user, called, calls, router } = open('/pacientes/p1?aba=cadastro', 'admin', {
      'GET /api/patients/p1/removal': () => removal(erasable), 'GET /api/patients': () => erased ? [] : [marina],
      'POST /api/patients/p1/erase': () => { erased = true; return { erased: true, removed: removes }; },
    });
    const dialog = await start(user);
    expect(dialog.getByText(/não tem volta/)).toBeInTheDocument();
    expect(within(dialog.getByRole('list', { name: 'Some junto:' })).getAllByRole('listitem').map((item) => item.textContent)).toEqual(['2 agendamentos', '1 anamnese sem resposta', '1 oportunidade, com o histórico dela', '2 orçamentos não aceitos', '1 aceite de privacidade']);
    const field = dialog.getByLabelText('Para confirmar, digite o nome completo');
    await user.click(dialog.getByRole('button', { name: 'Apagar de vez' }));
    expect(field).toHaveAccessibleDescription(/Digite o nome completo do paciente\./);
    await confirm(user, dialog, 'Marina Álves');
    expect(field).toHaveAccessibleDescription(/O nome não confere/);
    expect(called('POST', '/api/patients/p1/erase')).toHaveLength(0);
    await confirm(user, dialog, '  marina   ALVES ');
    expect(await screen.findByText('Cadastro apagado.')).toBeInTheDocument();
    expect(called('POST', '/api/patients/p1/erase').map(({ body }) => body)).toEqual([{ confirmName: '  marina   ALVES ' }]);
    expect(router.state.location.pathname).toBe('/pacientes');
    expect(await screen.findByText('Nenhum paciente cadastrado ainda.')).toBeInTheDocument();
    await settled();
    const after = calls.slice(calls.findIndex(({ method }) => method === 'POST') + 1).map(({ url }) => url);
    expect(after).toContain('/api/patients');
    expect(after.filter((url) => url.includes('p1'))).toEqual([]);
  });

  it('com registros, não oferece: diz quais são e que o caminho é arquivar', async () => {
    open('/pacientes/p1?aba=cadastro', 'admin', { 'GET /api/patients/p1/removal': () => removal({ records: { attendances: 3, payments: 1, clinicalNotes: 0, acceptedQuotes: 1 } }) });
    expect(await screen.findByText(/tem 3 atendimentos, 1 pagamento e 1 orçamento aceito\. A lei ou a clínica precisa guardar esses registros, mesmo os cancelados e excluídos, então não dá para apagar\. O caminho é arquivar\./)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Apagar/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Arquivar paciente' })).toBeEnabled();
  });

  it('só com orçamento aceito, diz para cancelar antes', async () => {
    open('/pacientes/p1?aba=cadastro', 'admin', { 'GET /api/patients/p1/removal': () => removal({ records: { attendances: 0, acceptedQuotes: 1 } }) });
    expect(await screen.findByText(/cancele o orçamento antes/)).toBeInTheDocument();
  });

  it('registro criado depois da conferência: explica no diálogo e nada é apagado', async () => {
    const { user, router } = open('/pacientes/p1?aba=cadastro', 'admin', {
      'GET /api/patients/p1/removal': () => removal(erasable), 'POST /api/patients/p1/erase': () => reply(409, { error: 'x', code: 'PATIENT_HAS_RECORDS', records: { attendances: 1 } }),
    });
    await confirm(user, await start(user), 'Marina Alves');
    const refused = within(await screen.findByRole('dialog', { name: 'Não dá para apagar Marina Alves' }));
    expect(refused.getByRole('alert')).toHaveTextContent('Este cadastro tem 1 atendimento. A lei ou a clínica precisa guardar');
    await user.click(refused.getByRole('button', { name: 'Fechar' }));
    expect(screen.queryByRole('button', { name: 'Apagar cadastro' })).not.toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/pacientes/p1');
  });

  it('o nome que a API não reconhece vira erro no campo', async () => {
    const { user } = open('/pacientes/p1?aba=cadastro', 'admin', { 'GET /api/patients/p1/removal': () => removal(erasable), 'POST /api/patients/p1/erase': () => reply(400, { error: 'x', code: 'CONFIRMATION_MISMATCH' }) });
    const dialog = await start(user);
    await confirm(user, dialog, 'Marina Alves');
    await waitFor(() => expect(dialog.getByLabelText('Para confirmar, digite o nome completo')).toHaveAccessibleDescription(/mudou em outro computador/));
  });

  it('arquivado sem registros também se apaga; se já não existia, avisa e vai para os arquivados', async () => {
    const { user, router } = open('/pacientes/p2?aba=cadastro', 'admin', { 'GET /api/patients/p2/removal': () => removal({ archived: true, action: 'erase', removes: {} }), 'POST /api/patients/p2/erase': () => reply(404, { error: 'Paciente não encontrado.' }) });
    const dialog = await start(user);
    expect(dialog.getByText('Nada mais está ligado a este cadastro.')).toBeInTheDocument();
    await confirm(user, dialog, 'Ana Antiga');
    expect(await screen.findByText('Este cadastro já tinha sido apagado.')).toBeInTheDocument();
    expect([router.state.location.pathname, router.state.location.search]).toEqual(['/pacientes', { archived: true }]);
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
