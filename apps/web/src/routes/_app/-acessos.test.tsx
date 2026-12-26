import '@testing-library/jest-dom/vitest';
import { QueryClientProvider } from '@tanstack/react-query';
import { AppointmentDialog } from '@/components/dialogs';
import { createQueryClient } from '@/router';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderAt, reply, stubSession, type Routes } from '@/test-session';
import { planEntitlements, subscriptionFor } from '@/test-subscription';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); localStorage.clear(); });

const clinicalRoutes = [/^GET \/api\/patients\/[^/]+\/(history|relationship)$/, / \/api\/attendances/, / \/api\/signature-/, /professional-profile$/, /default-signature$/, /^POST \/api\/followups/, /\/confirm$/, /patient-anamneses/, /followup-contracts/];
const receptionDenied = [...clinicalRoutes, / \/api\/team/];
const professionalDenied = [/ \/api\/team/, / \/api\/payments/];
const patient = { id: 'p1', fullName: 'Marina Alves', phone: '11999990000', email: null, createdAt: '2026-09-29T10:00:00Z' };
const followup = {
  id: 'f1', patientId: 'p1', offerType: 'plan', offerId: 'o1', offerName: 'Plano Pele', status: 'active', blocked: false, priceCents: 50000, originalPriceCents: 50000, discountCents: 0,
  patientName: 'Marina Alves', createdAt: '2026-09-29T10:00:00Z', items: [{ id: 'i1', procedureId: 'pr1', procedureName: 'Peeling', sessionsTotal: 3, sessionsPerformed: 1, sessionsAvailable: 2, minutesEach: 30, quantity: 3 }], contracts: [], anamneses: [],
};
const tomorrow = new Date(Date.now() + 86_400_000).toISOString();
const appointment = { id: 'a1', patientId: 'p1', professionalUserId: 'u2', startsAt: tomorrow, endsAt: new Date(Date.parse(tomorrow) + 1_800_000).toISOString(), status: 'planned', items: [{ id: 'ai1', procedureId: 'pr1', procedureName: 'Peeling', confirmationStatus: 'pending', quantity: 1, minutesEach: 30 }] };
const professionals = [{ id: 'u1', name: 'Dra. Paula' }, { id: 'u2', name: 'Dr. Caio' }];
const clinic: Routes = {
  'GET /api/patients': () => [patient],
  'GET /api/patients/p1': () => patient,
  'GET /api/appointments': () => [appointment],
  'GET /api/professionals': () => professionals,
  'GET /api/followups': () => [followup],
};
const menu = async () => {
  const nav = (await screen.findAllByRole('navigation'))[0]!;
  await within(nav).findByRole('link', { name: /Pacientes/ });
  return within(nav).getAllByRole('link').map((link) => link.textContent);
};

describe('acesso por papel', () => {
  it('o menu mostra só o que o papel alcança', async () => {
    stubSession('reception', clinic, receptionDenied);
    renderAt('/');
    const reception = await menu();
    expect(reception).toEqual(expect.arrayContaining(['Agenda', 'Financeiro']));
    expect(reception).not.toEqual(expect.arrayContaining(['Documentos']));
    expect(reception).not.toEqual(expect.arrayContaining(['Planos Clínicare']));
    expect(screen.queryByRole('button', { name: /Novo acompanhamento/ })).not.toBeInTheDocument();
    cleanup();
    stubSession('professional', clinic, professionalDenied);
    renderAt('/');
    const professional = await menu();
    expect(professional).toEqual(expect.arrayContaining(['Documentos']));
    expect(professional).not.toEqual(expect.arrayContaining(['Financeiro']));
  });

  it.each([
    ['reception', '/documentos'], ['reception', '/pacientes/p1/relacionamento'], ['reception', '/planos-saas'], ['reception', '/procedimentos/novo'],
    ['reception', '/formularios-anamnese/modelos'], ['reception', '/formularios-anamnese/nova'], ['reception', '/formularios-anamnese/an1'],
    ['professional', '/financeiro'], ['professional', '/contratos/novo'], ['professional', '/procedimentos/novo'], ['professional', '/planos/novo'], ['professional', '/eventos/novo'],
  ] as const)('%s em %s vê "Sem acesso" sem nenhuma consulta recusada', async (role, path) => {
    const { refused } = stubSession(role, clinic, role === 'reception' ? receptionDenied : professionalDenied);
    renderAt(path);
    expect(await screen.findByRole('status', { name: 'Sem acesso' })).toHaveTextContent('Seu perfil não abre esta tela');
    expect(refused).toEqual([]);
  });

  it.each(['/', '/pacientes', '/pacientes/p1', '/pacientes/p1?aba=acompanhamentos', '/pacientes/p1?aba=financeiro', '/pacientes/p1?aba=cadastro', '/pacientes/novo', '/agenda', '/recepcao', '/procedimentos', '/planos', '/eventos', '/formularios-anamnese', '/contratos', '/financeiro', '/configuracoes'])('a recepção abre %s sem consulta recusada', async (path) => {
    const { refused, calls } = stubSession('reception', { ...clinic, 'GET /api/followups': () => [{ ...followup, payments: [] }] }, receptionDenied);
    renderAt(path);
    await menu();
    await waitFor(() => expect(calls.length).toBeGreaterThan(2));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(refused).toEqual([]);
    expect(screen.queryByRole('status', { name: 'Sem acesso' })).not.toBeInTheDocument();
  });

  describe('formulários de anamnese', () => {
    const form = { id: 'an1', title: 'Anamnese facial', description: null, validityMonths: 12, procedureIds: [], versions: [{ version: 1, schema: { type: 'object', properties: { a: { type: 'string', title: 'Alergias' } } }, origin: 'created', createdAt: '2026-09-29T10:00:00Z' }] };
    const routes: Routes = { ...clinic, 'GET /api/anamneses': () => [form], 'PATCH /api/anamneses/an1': () => form };

    it.each(['admin', 'professional'] as const)('%s cria, edita e vê versões; só o administrador exclui', async (role) => {
      const { refused, called } = stubSession(role, routes, role === 'professional' ? professionalDenied : []);
      const user = userEvent.setup();
      const router = renderAt('/formularios-anamnese');
      expect(await screen.findByRole('link', { name: 'Novo formulário' })).toHaveAttribute('href', '/formularios-anamnese/modelos');
      expect(screen.getByRole('button', { name: /[Vv]ersões/ })).toBeInTheDocument();
      if (role === 'admin') {
        await user.click(screen.getByRole('button', { name: 'Excluir Anamnese facial' }));
        await user.click(await screen.findByRole('button', { name: 'Excluir formulário' }));
        await waitFor(() => expect(called('PATCH', '/api/anamneses/an1')[0]?.body).toEqual({ active: false }));
      } else expect(screen.queryByRole('button', { name: /Excluir/ })).not.toBeInTheDocument();
      await user.click(await screen.findByRole('link', { name: /Editar Anamnese facial/ }));
      expect(await screen.findByRole('button', { name: 'Salvar alterações' })).toBeInTheDocument();
      expect(router.state.location.pathname).toBe('/formularios-anamnese/an1');
      expect(refused).toEqual([]);
    });

    it('a recepção só vê a lista', async () => {
      stubSession('reception', routes, receptionDenied);
      renderAt('/formularios-anamnese');
      expect(await screen.findByText('Anamnese facial')).toBeInTheDocument();
      expect(screen.queryByRole('link', { name: /Novo formulário|Editar/ })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Excluir|[Vv]ersões/ })).not.toBeInTheDocument();
    });

    it('o profissional continua sem mudar o resto do catálogo', async () => {
      stubSession('professional', { ...routes, 'GET /api/procedures': () => [{ id: 'pr1', name: 'Peeling', priceCents: 15000, durationMinutes: 45, versions: [], active: true, standalone: true }] }, professionalDenied);
      renderAt('/procedimentos');
      expect(await screen.findByText('Peeling')).toBeInTheDocument();
      expect(screen.queryByRole('link', { name: /Novo procedimento|Editar/ })).not.toBeInTheDocument();
    });
  });

  it('a ficha da recepção mostra agenda e acompanhamentos, sem ações clínicas', async () => {
    stubSession('reception', { ...clinic, 'GET /api/followups': () => [{ ...followup, blocked: true, payments: [] }] }, receptionDenied);
    const user = userEvent.setup();
    renderAt('/pacientes/p1');
    expect(await screen.findByText(/ficam visíveis só para quem atende/)).toBeInTheDocument();
    expect(await screen.findByText(/Peeling · Dr. Caio/)).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: 'Acompanhamentos' }));
    expect(await screen.findByText('Aguardando liberação')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /cancelar acompanhamento/i })).not.toBeInTheDocument();
  });

  it('a recepção cadastra paciente sem ver nem enviar observações', async () => {
    const { called } = stubSession('reception', { ...clinic, 'POST /api/patients': () => patient }, receptionDenied);
    const user = userEvent.setup();
    renderAt('/pacientes/novo');
    await user.type(await screen.findByLabelText(/nome completo/i), 'Marina Alves');
    await user.type(screen.getByLabelText('Telefone'), '11999990000');
    expect(screen.queryByLabelText('Observações')).not.toBeInTheDocument();
    expect(screen.getByText(/observações clínicas não ficam visíveis/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /salvar|cadastrar/i }));
    await waitFor(() => expect(called('POST', '/api/patients')).toHaveLength(1));
    expect(called('POST', '/api/patients')[0]!.body).not.toHaveProperty('notes');
  });

  it('os indicadores do paciente não mostram valores a quem não vê pagamentos', async () => {
    stubSession('professional', {
      ...clinic,
      'GET /api/patients/p1/history': () => ({ patient, events: [] }),
      'GET /api/patients/p1/relationship': () => ({
        // Resposta real da API para quem não tem `payments`: os campos de dinheiro não existem, mas o preço contratado sim.
        totals: { followups: 1, attendancesPerformed: 1, attendancesContracted: 3, minutesTotal: 90, attendancesWithoutDuration: 0, noShows: 0 },
        firstAttendanceAt: null, lastAttendanceAt: null, nextAppointmentAt: null, averageIntervalDays: null,
        monthly: [{ month: '2026-12', attendances: 1, minutes: 90 }],
        followups: [{ id: 'f1', offerName: 'Plano Pele', priceCents: 50000, isEvent: false, sessionsTotal: 3, sessionsPerformed: 1 }], procedures: [],
      }),
    }, professionalDenied);
    renderAt('/pacientes/p1/relacionamento');
    expect(await screen.findByText(/Tempo de atendimento e atendimentos de/)).toBeInTheDocument();
    expect((await screen.findAllByText(/1h ?30|90 min/)).length).toBeGreaterThan(0);
    expect(screen.queryByText(/R\$/)).not.toBeInTheDocument();
    expect(screen.queryByText(/pago/i)).not.toBeInTheDocument();
  });
});

describe('acesso bloqueado', () => {
  it.each([
    ['member-inactive', { kind: 'member-inactive' }, 'Seu acesso foi desativado'],
    ['team-plan-required', { kind: 'team-plan-required', tenant: { id: 't1', name: 'Clínica Essenza' } }, 'O plano da clínica não inclui equipe'],
  ])('%s mostra a própria tela, sem onboarding nem consultas, e permite sair', async (_, state, title) => {
    const { calls, called } = stubSession('professional', { 'GET /api/account/state': () => state, 'POST /api/auth/sign-out': () => ({ success: true }) });
    const user = userEvent.setup();
    const router = renderAt('/agenda');
    expect(await screen.findByRole('heading', { name: title })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/agenda');
    expect(calls.map((call) => call.url)).toEqual(['/api/account/state']);
    await user.click(screen.getByRole('button', { name: 'Sair' }));
    expect(await screen.findByRole('heading', { name: 'Entrar na sua clínica' })).toBeInTheDocument();
    expect(called('POST', '/api/auth/sign-out')).toHaveLength(1);
  });

  it('um administrador bloqueado pelo plano é orientado a falar com o principal, sem oferta de plano', async () => {
    stubSession('admin', { 'GET /api/account/state': () => ({ kind: 'team-plan-required', tenant: { id: 't1', name: 'Clínica Essenza' } }) });
    renderAt('/planos-saas');
    expect(await screen.findByText(/só o administrador principal, o mais antigo da clínica, entra/)).toBeInTheDocument();
    expect(screen.queryByText(/profissional|recepção/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /plano/i })).not.toBeInTheDocument();
  });

  it('403 de plano no meio do uso troca para a tela de bloqueio, e "Verificar de novo" devolve o acesso', async () => {
    let blocked = false;
    const { called } = stubSession('professional', {
      ...clinic,
      'GET /api/account/state': () => blocked ? { kind: 'team-plan-required', tenant: { id: 't1', name: 'Clínica Essenza' } } : { kind: 'clinic' },
      'GET /api/contracts': () => { blocked = true; return reply(403, { error: 'Plano sem equipe.', code: 'TEAM_PLAN_REQUIRED' }); },
    });
    const user = userEvent.setup();
    renderAt('/contratos');
    expect(await screen.findByRole('heading', { name: 'O plano da clínica não inclui equipe' })).toBeInTheDocument();
    expect(called('GET', '/api/account/state').length).toBeLessThan(5);
    blocked = false;
    await user.click(screen.getByRole('button', { name: 'Verificar de novo' }));
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'O plano da clínica não inclui equipe' })).not.toBeInTheDocument());
  });

  it('403 de permissão explica o motivo em vez do erro genérico', async () => {
    stubSession('reception', clinic, [/^GET \/api\/contracts$/]);
    renderAt('/contratos');
    expect(await screen.findByText(/Seu perfil de acesso não permite esta operação. Se precisar dela/)).toBeInTheDocument();
  });
});

describe('quem atende', () => {
  it('filtra a agenda por profissional e mostra o nome no agendamento atrasado', async () => {
    const start = new Date(Date.now() - 86_400_000).toISOString();
    const late = { ...appointment, startsAt: start, endsAt: new Date(Date.parse(start) + 1_800_000).toISOString() };
    stubSession('reception', { ...clinic, 'GET /api/appointments': () => [late] }, receptionDenied);
    const user = userEvent.setup();
    renderAt('/agenda');
    const filter = await screen.findByLabelText('Mostrar agenda de');
    expect(await screen.findByRole('button', { name: 'Abrir agendamento' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Confirmar atendimento' })).not.toBeInTheDocument();
    await user.selectOptions(filter, 'Dra. Paula');
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Abrir agendamento' })).not.toBeInTheDocument());
    await user.selectOptions(filter, 'Dr. Caio');
    await user.click(await screen.findByRole('button', { name: 'Abrir agendamento' }));
    expect(await screen.findByLabelText('Quem atende (opcional)')).toHaveTextContent('Dr. Caio');
  });

  it('agendamento confirmado mostra quem atendeu e não deixa mudar horário nem profissional', async () => {
    stubSession('admin', clinic);
    render(<QueryClientProvider client={createQueryClient()}><AppointmentDialog open selection={null} appointment={{ ...appointment, status: 'confirmed' } as never} patients={[patient] as never} followups={[]} procedures={[]} onClose={() => undefined} /></QueryClientProvider>);
    const dialog = await screen.findByRole('dialog', { name: 'Atendimento realizado' });
    expect(await within(dialog).findByText('Dr. Caio')).toBeInTheDocument();
    expect(within(dialog).queryByRole('combobox', { name: /Quem atende/ })).not.toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Salvar alterações' })).toBeDisabled();
    expect(within(dialog).queryByRole('button', { name: /Confirmar atendimento|Excluir/ })).not.toBeInTheDocument();
  });

  it('não oferece o filtro quando só uma pessoa atende', async () => {
    const { called } = stubSession('admin', { ...clinic, 'GET /api/professionals': () => [professionals[0]] });
    renderAt('/agenda');
    await waitFor(() => expect(called('GET', '/api/professionals').length).toBeGreaterThan(0));
    expect(screen.queryByLabelText('Mostrar agenda de')).not.toBeInTheDocument();
  });

  it('acompanhamento sem perfil profissional leva ao perfil nas configurações', async () => {
    stubSession('professional', {
      ...clinic,
      'GET /api/followups': () => [],
      'GET /api/plans': () => [{ id: 'o1', name: 'Plano Pele', active: true, items: [], procedures: [], priceCents: 50000 }],
      'POST /api/followups': () => reply(409, { error: 'Complete o perfil.', code: 'PROFESSIONAL_PROFILE_REQUIRED' }),
    }, professionalDenied);
    const user = userEvent.setup();
    renderAt('/');
    await user.click(await screen.findByRole('button', { name: /Novo acompanhamento/ }));
    const dialog = await screen.findByRole('dialog');
    const selects = within(dialog).queryAllByRole('combobox');
    for (const select of selects) {
      const option = [...(select as HTMLSelectElement).options ?? []].find((candidate) => candidate.value && !candidate.disabled);
      if (option) await user.selectOptions(select, option);
    }
    const offer = within(dialog).queryByText('Plano Pele', { selector: 'label *, button *, label, button' });
    if (offer) await user.click(offer);
    await user.click(within(dialog).getByRole('button', { name: /iniciar|criar|salvar/i }));
    expect(await within(dialog).findByRole('link', { name: 'Completar meu perfil profissional' })).toHaveAttribute('href', '/configuracoes?tab=identity');
  });
});

describe('Configurações > Equipe', () => {
  const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
  const member = (userId: string, name: string, extra = {}) => ({ userId, name, email: `${userId}@example.com`, role: 'professional', active: true, isSelf: false, emailVerified: true, removable: false, planBlocked: false, createdAt: inDays(-30), ...extra });
  const invitation = { id: 'c1', email: 'nova@example.com', role: 'reception', createdAt: inDays(-1), expiresAt: inDays(6), expired: false, emailSent: true };
  const team = { members: [member('u1', 'Dra. Paula', { role: 'admin', isSelf: true }), member('u2', 'Dr. Caio'), member('u3', 'Bia Errada', { emailVerified: false, removable: true }), member('u4', 'Leo Antigo', { active: false })], invitations: [invitation] };
  const link = 'https://app.example.com/convite/segredo-de-teste';

  it('lista pessoas e convites, sem ação sobre si', async () => {
    stubSession('admin', { 'GET /api/team': () => team });
    renderAt('/configuracoes?tab=team');
    expect(await screen.findByText('Dra. Paula (você)')).toBeInTheDocument();
    expect(screen.getByText('E-mail não confirmado')).toBeInTheDocument();
    expect(within(screen.getByRole('main')).queryByRole('button', { name: /Dra\. Paula/ })).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /^Remover .* da equipe$/ })).toHaveLength(1);
    expect(screen.getByText('Aguardando aceite')).toBeInTheDocument();
  });

  it('convida, avisa que o e-mail não saiu e mostra o link só enquanto o diálogo está aberto', async () => {
    const { called } = stubSession('admin', { 'GET /api/team': () => team, 'POST /api/team/invitations': () => reply(201, { invitation: { ...invitation, emailSent: false }, emailSent: false, link }) });
    const user = userEvent.setup();
    renderAt('/configuracoes?tab=team');
    await user.click(await screen.findByRole('button', { name: 'Convidar pessoa' }));
    await user.type(await screen.findByLabelText('E-mail'), 'nova@example.com');
    expect(screen.getByRole('radio', { name: 'Administrador' })).toHaveAccessibleDescription(/só o administrador mais antigo entra/);
    await user.click(screen.getByRole('radio', { name: 'Recepção' }));
    await user.click(screen.getByRole('button', { name: 'Enviar convite' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('O e-mail não saiu.');
    expect(screen.getByLabelText('Link do convite')).toHaveValue(link);
    expect(called('POST', '/api/team/invitations')[0]!.body).toEqual({ email: 'nova@example.com', role: 'reception' });
    await user.click(screen.getByRole('button', { name: 'Fechar' }));
    await waitFor(() => expect(screen.queryByLabelText('Link do convite')).not.toBeInTheDocument());
    await user.click(screen.getByRole('button', { name: 'Convidar pessoa' }));
    expect(await screen.findByLabelText('E-mail')).toHaveValue('');
  });

  it('desativa só depois de explicar a consequência', async () => {
    const { called } = stubSession('admin', { 'GET /api/team': () => team, 'PATCH /api/team/members/u2': () => member('u2', 'Dr. Caio', { active: false }) });
    const user = userEvent.setup();
    renderAt('/configuracoes?tab=team');
    await user.click(await screen.findByRole('button', { name: 'Desativar Dr. Caio' }));
    expect(await screen.findByRole('dialog')).toHaveTextContent('A pessoa é desconectada agora');
    expect(called('PATCH', '/api/team/members/u2')).toHaveLength(0);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Desativar Dr. Caio' })).toHaveFocus());
    await user.keyboard('{Enter}');
    await screen.findByRole('dialog');
    await user.click(screen.getByRole('button', { name: 'Desativar acesso' }));
    await waitFor(() => expect(called('PATCH', '/api/team/members/u2')[0]?.body).toEqual({ active: false }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('remove quem nunca confirmou o e-mail, explicando a diferença para desativar', async () => {
    let members = team.members;
    const { called } = stubSession('admin', { 'GET /api/team': () => ({ ...team, members }), 'DELETE /api/team/members/u3': () => { members = members.filter(({ userId }) => userId !== 'u3'); return { removed: true }; } });
    const user = userEvent.setup();
    renderAt('/configuracoes?tab=team');
    await user.click(await screen.findByRole('button', { name: 'Remover Bia Errada da equipe' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('Desativar é diferente');
    await user.click(within(dialog).getByRole('button', { name: 'Remover da equipe' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Remover Bia Errada da equipe' })).not.toBeInTheDocument());
    expect(called('DELETE', '/api/team/members/u3')).toHaveLength(1);
  });

  it.each([
    ['TEAM_MEMBER_EMAIL_CONFIRMED', 'Esta pessoa já confirmou o e-mail. Desative o acesso em vez de remover.'],
    ['TEAM_MEMBER_HAS_HISTORY', 'Esta pessoa tem histórico na clínica. Desative o acesso em vez de remover.'],
  ])('mostra no diálogo a recusa %s e atualiza a lista', async (code, error) => {
    const { called } = stubSession('admin', { 'GET /api/team': () => team, 'DELETE /api/team/members/u3': () => reply(409, { error, code }) });
    const user = userEvent.setup();
    renderAt('/configuracoes?tab=team');
    await user.click(await screen.findByRole('button', { name: 'Remover Bia Errada da equipe' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Remover da equipe' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(error);
    expect(within(dialog).getByRole('button', { name: 'Remover da equipe' })).toBeDisabled();
    await waitFor(() => expect(called('GET', '/api/team').length).toBeGreaterThan(1));
  });

  it('sem equipe no plano mantém a lista, desativar, remover e cancelar convite, e trava o resto', async () => {
    const members = team.members.map((person) => ({ ...person, planBlocked: person.userId !== 'u1' }));
    stubSession('admin', { 'GET /api/team': () => ({ ...team, members }), 'GET /api/saas/subscription': () => subscriptionFor('free'), 'GET /api/saas/plans': () => (['free', 'standard', 'pro'] as const).map((id, rank) => ({ id, name: id, rank, capabilities: [...planEntitlements[id]], priceCents: null, billingInterval: null })) });
    renderAt('/configuracoes?tab=team');
    expect(await screen.findByText(/disponível no Standard e no Pró.*só o administrador mais antigo entra.*voltam sozinhos com o plano pago/)).toBeInTheDocument();
    // Quem está desativado continua como desativado: o plano não é o motivo.
    expect(await screen.findAllByText('Sem acesso no plano atual')).toHaveLength(2);
    expect(screen.getByText('Desativado')).toBeInTheDocument();
    expect(screen.getAllByText('Ativo')).toHaveLength(1);
    expect(await screen.findByRole('button', { name: 'Desativar Dr. Caio' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Remover Bia Errada da equipe' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Cancelar convite de nova@example.com' })).toBeEnabled();
    for (const name of ['Convidar pessoa', 'Mudar perfil de Dr. Caio', 'Reativar Leo Antigo', 'Reenviar convite de nova@example.com']) expect(screen.getByRole('button', { name })).toBeDisabled();
  });

  it('a aba não existe para quem não gerencia a clínica', async () => {
    const { refused } = stubSession('professional', {}, professionalDenied);
    renderAt('/configuracoes?tab=team');
    expect(await screen.findByRole('tab', { name: 'Minha conta' })).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: 'Equipe' })).not.toBeInTheDocument();
    expect(refused).toEqual([]);
  });
});
