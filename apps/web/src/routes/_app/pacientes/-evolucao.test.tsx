import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ClinicRole } from '@/lib/permissions';
import { renderAt, reply, stubSession, type Routes } from '@/test-session';
import { subscriptionFor } from '@/test-subscription';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const paula = { id: 'u1', name: 'Dra. Paula', registration: 'CRM-CE 1234' }, rui = { id: 'u2', name: 'Dr. Rui', registration: null };
const note = (id: string, extra: object = {}) => ({ id, patientId: 'p1', attendanceId: null, occurredAt: '2026-12-10T15:00:00.123Z', content: `Texto ${id}`, author: paula, createdAt: '2026-12-10T15:05:00Z', replacesId: null, replacedById: null, voided: null, ...extra });
const problem = (id: string, kind: string, content: string, extra: object = {}) => ({ id, patientId: 'p1', kind, content, author: paula, createdAt: '2026-12-01T15:00:00Z', resolvedAt: null, resolvedBy: null, ...extra });
const patient = { id: 'p1', fullName: 'Marina Alves', phone: '(88) 99999-0000', birthDate: '1990-01-01', cpf: '12345678901', active: true };
const events = [
  { type: 'attendance', at: '2026-12-10T14:00:00Z', title: 'Peeling realizado', details: { id: 'a1', status: 'performed', standalone: false, photos: [] } },
  { type: 'attendance', at: '2026-12-09T14:00:00Z', title: 'Botox cancelado', details: { id: 'a2', status: 'cancelled', standalone: false, photos: [] } },
];
const NOTES = '/api/patients/p1/clinical-notes', PROBLEMS = '/api/patients/p1/problems';

function open(role: ClinicRole, { notes = [], problems = [], path = '/pacientes/p1?aba=prontuario', routes = {} }: { notes?: unknown[]; problems?: unknown[]; path?: string; routes?: Routes } = {}) {
  const session = stubSession(role, {
    'GET /api/patients': () => [patient], 'GET /api/patients/p1': () => patient,
    'GET /api/patients/p1/history': () => ({ patient, events, pending: [] }),
    'GET /public/clinics/t1/identification': () => ({ name: 'Clínica Essenza', cnpj: '11222333000181', address: 'Rua A, 10', phone: '8833334444' }),
    [`GET ${NOTES}`]: () => notes, [`GET ${PROBLEMS}`]: () => problems, ...routes,
  }, role === 'reception' ? [/clinical-notes|problems|history/] : role === 'professional' ? [/clinic\/profile/] : []);
  return { ...session, user: userEvent.setup(), router: renderAt(path) };
}
const region = (name: string) => screen.findByRole('region', { name });
const notesList = async () => within(await region('Evolução'));

describe('evolução', () => {
  it('salva texto, data e atendimento, sem oferecer atendimento cancelado', async () => {
    const { user, called } = open('professional', { routes: { [`POST ${NOTES}`]: () => note('n1') } });
    const area = await notesList();
    expect(await area.findByText(/Nenhuma evolução registrada/)).toBeInTheDocument();
    await user.click(area.getByRole('button', { name: 'Nova evolução' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Nova evolução' }));
    expect(within(dialog.getByLabelText('Atendimento (opcional)')).getAllByRole('option').map((option) => option.textContent)).toEqual(['Nenhum', expect.stringMatching(/^Peeling, 10\/12\/2026/)]);
    await user.click(dialog.getByRole('button', { name: 'Salvar evolução' }));
    expect(dialog.getByRole('alert')).toHaveTextContent('Escreva a evolução.');
    await user.type(dialog.getByLabelText('Evolução'), '  Linha 1{enter}Linha 2  ');
    fireEvent.change(dialog.getByLabelText('Data e hora'), { target: { value: '2026-12-10T10:30' } });
    await user.selectOptions(dialog.getByLabelText('Atendimento (opcional)'), 'a1');
    await user.click(dialog.getByRole('button', { name: 'Salvar evolução' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(called('POST', NOTES).map(({ body }) => body)).toEqual([{ content: 'Linha 1\nLinha 2', attendanceId: 'a1', occurredAt: new Date('2026-12-10T10:30').toISOString() }]);
  });

  it('barra hora futura de hoje e texto acima do limite, sem chamar a API', async () => {
    const { user, called } = open('admin');
    await user.click(await (await notesList()).findByRole('button', { name: 'Nova evolução' }));
    const dialog = within(await screen.findByRole('dialog'));
    const soon = new Date(Date.now() + 5 * 60_000);
    fireEvent.change(dialog.getByLabelText('Data e hora'), { target: { value: new Date(soon.getTime() - soon.getTimezoneOffset() * 60_000).toISOString().slice(0, 16) } });
    fireEvent.change(dialog.getByLabelText('Evolução'), { target: { value: 'x'.repeat(20_001) } });
    await user.click(dialog.getByRole('button', { name: 'Salvar evolução' }));
    expect(dialog.getAllByRole('alert').map((alert) => alert.textContent)).toEqual([expect.stringMatching(/20\.001 caracteres/), 'A data e a hora não podem ser futuras.']);
    expect(called('POST', NOTES)).toHaveLength(0);
  });

  it('fechar com texto escrito pede confirmação', async () => {
    const { user } = open('admin');
    await user.click(await (await notesList()).findByRole('button', { name: 'Nova evolução' }));
    await user.type(await screen.findByLabelText('Evolução', { selector: 'textarea' }), 'Rascunho');
    await user.keyboard('{Escape}');
    await user.click(within(await screen.findByRole('dialog', { name: 'Descartar o que você escreveu?' })).getByRole('button', { name: 'Voltar' }));
    expect(screen.getByLabelText('Evolução', { selector: 'textarea' })).toHaveValue('Rascunho');
    await user.keyboard('{Escape}');
    await user.click(await screen.findByRole('button', { name: 'Descartar' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('mostra a retificada e a anulada marcadas, ligadas e sem ações, e o texto sempre puro', async () => {
    const { user } = open('admin', { notes: [
      note('n1', { content: 'Primeira\n<b>negrito</b>', replacedById: 'n2' }), note('n2', { replacesId: 'n1', attendanceId: 'a1' }),
      note('n3', { author: rui, voided: { at: '2026-12-11T15:00:00Z', by: { id: 'u1', name: 'Dra. Paula' }, reason: 'Paciente errado' } }),
    ] });
    const items = await (await notesList()).findAllByRole('listitem');
    expect(items.map((item) => item.id)).toEqual(['evolucao-n1', 'evolucao-n2', 'evolucao-n3']);
    expect(items[0]).toHaveTextContent(/Retificada.*CRM-CE 1234/);
    expect(within(items[0]!).getByText(/Primeira/).textContent).toBe('Primeira\n<b>negrito</b>');
    expect(items[0]!.querySelector('b')).toBeNull();
    expect(items[2]).toHaveTextContent(/Anulada.*Anulada por Dra\. Paula em 11\/12\/2026.*Motivo: Paciente errado/);
    expect(within(items[1]!).getByRole('link', { name: /Peeling/ })).toHaveAttribute('href', '/pacientes/p1/atendimentos/a1');
    expect(screen.getAllByRole('button', { name: /^(Retificar|Anular) evolução/ })).toHaveLength(2);
    Element.prototype.scrollIntoView = vi.fn();
    await user.click(within(items[0]!).getByRole('button', { name: 'Ver a retificação' }));
    await waitFor(() => expect(document.getElementById('evolucao-n2')).toHaveFocus());
  });

  it.each([['professional', ['n1']], ['admin', ['n1', 'n2']]] as const)('%s só retifica e anula o que a API aceita', async (role, expected) => {
    open(role, { notes: [note('n1'), note('n2', { author: rui })] });
    const items = await (await notesList()).findAllByRole('listitem');
    expect(items.filter((item) => within(item).queryByRole('button', { name: /^Retificar/ })).map((item) => item.id.replace('evolucao-', ''))).toEqual(expected);
  });

  it('retificar parte do original, exige mudança e guarda o instante e o vínculo', async () => {
    const { user, called } = open('professional', { notes: [note('n1', { attendanceId: 'a1' })], routes: { [`POST ${NOTES}`]: () => note('n2', { replacesId: 'n1' }) } });
    await user.click(await screen.findByRole('button', { name: /^Retificar evolução/ }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Retificar evolução' }));
    const text = dialog.getByLabelText('Evolução');
    expect(text).toHaveValue('Texto n1');
    await user.click(dialog.getByRole('button', { name: 'Salvar retificação' }));
    expect(dialog.getByRole('alert')).toHaveTextContent('Altere o que precisa ser corrigido.');
    await user.type(text, ' corrigido');
    await user.click(dialog.getByRole('button', { name: 'Salvar retificação' }));
    await waitFor(() => expect(called('POST', NOTES)).toHaveLength(1));
    expect(called('POST', NOTES)[0]!.body).toEqual({ content: 'Texto n1 corrigido', attendanceId: 'a1', occurredAt: '2026-12-10T15:00:00.123Z', replacesId: 'n1' });
  });

  it('se outra pessoa retificou antes, explica, mantém o texto e relê a lista', async () => {
    const { user, called } = open('admin', { notes: [note('n1')], routes: { [`POST ${NOTES}`]: () => reply(409, { error: 'x', code: 'NOTE_ALREADY_REPLACED' }) } });
    await user.click(await screen.findByRole('button', { name: /^Retificar evolução/ }));
    const dialog = within(await screen.findByRole('dialog'));
    await user.type(dialog.getByLabelText('Evolução'), ' novo');
    await user.click(dialog.getByRole('button', { name: 'Salvar retificação' }));
    expect(await dialog.findByRole('alert')).toHaveTextContent(/Nada foi salvo: outra pessoa/);
    expect(dialog.getByLabelText('Evolução')).toHaveValue('Texto n1 novo');
    await waitFor(() => expect(called('GET', NOTES)).toHaveLength(2));
  });

  it('anular exige motivo', async () => {
    const { user, called } = open('admin', { notes: [note('n1')], routes: { 'POST /api/clinical-notes/n1/void': () => note('n1') } });
    await user.click(await screen.findByRole('button', { name: /^Anular evolução/ }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Anular evolução' }));
    await user.click(dialog.getByRole('button', { name: 'Anular evolução' }));
    expect(dialog.getByRole('alert')).toHaveTextContent('Escreva o motivo.');
    await user.type(dialog.getByLabelText('Motivo'), 'Paciente errado');
    await user.click(dialog.getByRole('button', { name: 'Anular evolução' }));
    await waitFor(() => expect(called('POST', '/api/clinical-notes/n1/void')[0]?.body).toEqual({ reason: 'Paciente errado' }));
  });

  it('deixa as últimas à vista e abre as anteriores', async () => {
    const { user } = open('admin', { notes: Array.from({ length: 8 }, (_, index) => note(`n${index}`)) });
    const area = await notesList();
    expect((await area.findAllByRole('listitem')).map((item) => item.id)).toEqual(['n3', 'n4', 'n5', 'n6', 'n7'].map((id) => `evolucao-${id}`));
    await user.click(area.getByRole('button', { name: 'Ver 3 evoluções anteriores' }));
    expect(area.getAllByRole('listitem')).toHaveLength(8);
  });
});

describe('alergias, medicamentos e problemas', () => {
  it('cria com o tipo escolhido e resolve só depois de confirmar', async () => {
    const { user, called } = open('professional', { problems: [problem('x1', 'allergy', 'Dipirona')], routes: { [`POST ${PROBLEMS}`]: () => problem('x2', 'medication', 'Losartana'), 'POST /api/patient-problems/x1/resolve': () => problem('x1', 'allergy', 'Dipirona', { resolvedAt: '2026-12-20T10:00:00Z' }) } });
    const area = within(await region('Alergias, medicamentos e problemas'));
    await user.click(await area.findByRole('button', { name: 'Adicionar' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Adicionar ao prontuário' }));
    await user.type(dialog.getByLabelText('Descrição'), 'Losartana');
    await user.click(dialog.getByRole('button', { name: 'Adicionar' }));
    expect(dialog.getByRole('alert')).toHaveTextContent('Escolha o tipo.');
    await user.selectOptions(dialog.getByLabelText('Tipo'), 'medication');
    await user.click(dialog.getByRole('button', { name: 'Adicionar' }));
    await waitFor(() => expect(called('POST', PROBLEMS)[0]?.body).toEqual({ kind: 'medication', content: 'Losartana' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await user.click(area.getByRole('button', { name: 'Resolver alergia: Dipirona' }));
    expect(called('POST', '/api/patient-problems/x1/resolve')).toHaveLength(0);
    await user.click(within(await screen.findByRole('dialog', { name: 'Tirar esta alergia do alerta?' })).getByRole('button', { name: 'Marcar como resolvido' }));
    await waitFor(() => expect(called('POST', '/api/patient-problems/x1/resolve')).toHaveLength(1));
  });

  it('o resolvido fica recolhido, e a falta de alergia é dita', async () => {
    const { user } = open('admin', { problems: [problem('x1', 'problem', 'Rosácea'), problem('x2', 'allergy', 'Iodo', { resolvedAt: '2026-12-20T10:00:00Z', resolvedBy: { id: 'u2', name: 'Dr. Rui' } })] });
    const area = within(await region('Alergias, medicamentos e problemas'));
    expect(await within(await area.findByRole('group', { name: 'Alergias' })).findByText('Nenhuma registrada.')).toBeInTheDocument();
    expect(screen.queryByRole('note', { name: 'Alergias' })).not.toBeInTheDocument();
    expect(area.queryByText('Iodo')).not.toBeInTheDocument();
    await user.click(area.getByRole('button', { name: 'Ver 1 resolvido' }));
    expect(within(area.getByRole('list', { name: 'Resolvidos' })).getByRole('listitem')).toHaveTextContent(/Iodo.*Resolvido em 20\/12\/2026 por Dr\. Rui/);
  });

  it.each(['/pacientes/p1', '/pacientes/p1/atendimentos/a1'])('as alergias ativas aparecem em %s, e a falha de carga também', async (path) => {
    const routes = { 'GET /api/attendances/a1': () => ({ id: 'a1', patientId: 'p1', procedureName: 'Peeling', performedAt: '2026-12-10T14:00:00Z', status: 'performed', standalone: false, data: {}, photos: [] }) };
    open('professional', { path, routes, problems: [problem('x1', 'allergy', 'Dipirona'), problem('x2', 'allergy', 'Látex'), problem('x3', 'medication', 'Losartana')] });
    expect(await screen.findByRole('note', { name: 'Alergias' })).toHaveTextContent(/2 alergias: Dipirona; Látex/);
    expect(screen.getByRole('note', { name: 'Alergias' })).not.toHaveTextContent('Losartana');
    cleanup();
    open('professional', { path, routes: { ...routes, [`GET ${PROBLEMS}`]: () => reply(404, { error: 'x' }) } });
    expect(await screen.findByText(/Não foi possível conferir as alergias/)).toBeInTheDocument();
  });
});

it('a recepção não vê a aba nem o alerta, e nada clínico é pedido', async () => {
  const { calls, refused } = open('reception', { problems: [problem('x1', 'allergy', 'Dipirona')], notes: [note('n1')] });
  expect(await screen.findByRole('heading', { name: 'Agendamentos em aberto' })).toBeInTheDocument();
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(screen.queryByRole('tab', { name: 'Prontuário' })).not.toBeInTheDocument();
  expect(document.body).not.toHaveTextContent(/Dipirona|alergia/i);
  expect(calls.some(({ url }) => /clinical-notes|problems/.test(url))).toBe(false);
  expect(refused).toEqual([]);
});

describe('só leitura', () => {
  const content = { notes: [note('n1')], problems: [problem('x1', 'allergy', 'Dipirona')] };
  const writes = /Nova evolução|Adicionar|Retificar|Anular|Resolver/;
  it.each([['admin', 'Conheça os planos'], ['professional', 'Fale com um administrador da clínica.']] as const)('sem o recurso no plano, %s lê, imprime e vê o convite', async (role, invite) => {
    open(role, { ...content, routes: { 'GET /api/saas/subscription': () => subscriptionFor('free') } });
    expect(await screen.findByText('Texto n1')).toBeInTheDocument();
    expect(screen.getByText(/está disponível no Standard/)).toHaveTextContent(invite);
    expect(screen.getByRole('link', { name: 'Imprimir' })).toHaveAttribute('href', '/pacientes/p1/prontuario');
    expect(screen.queryByRole('button', { name: writes })).not.toBeInTheDocument();
  });
  it('arquivado lê e imprime, sem escrever nem ver convite de plano', async () => {
    open('admin', { ...content, routes: { 'GET /api/patients/p1/history': () => ({ patient: { ...patient, active: false }, events, pending: [] }) } });
    expect(await screen.findByText('Texto n1')).toBeInTheDocument();
    expect(await screen.findByRole('link', { name: 'Imprimir' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: writes })).not.toBeInTheDocument();
    expect(screen.queryByText(/Standard/)).not.toBeInTheDocument();
  });
});

describe('registrar atendimento', () => {
  const routes = {
    'GET /api/procedures': () => [{ id: 'pr1', name: 'Peeling', durationMinutes: 40, priceCents: 0, standalone: true, active: true, versions: [] }],
    'GET /api/followups': () => [{ id: 'f1', patientId: 'p1', offerType: 'plan', offerName: 'Plano', status: 'active', priceCents: 0, payments: [], contracts: [], anamneses: [], items: [{ id: 'i1', procedureId: 'pr1', procedureName: 'Peeling', sessionsTotal: 2, sessionsPerformed: 0 }] }],
  };
  const problems = [problem('x1', 'allergy', 'Dipirona'), problem('x2', 'allergy', 'Látex', { resolvedAt: '2026-12-02T15:00:00Z', resolvedBy: { id: 'u1', name: 'Dra. Paula' } })];
  it.each(['avulso/pr1', 'novo-atendimento/i1'])('mostra as alergias ativas antes do formulário (%s)', async (screenPath) => {
    open('professional', { path: `/pacientes/p1/${screenPath}`, problems, routes });
    const alert = await screen.findByRole('note', { name: 'Alergias' });
    expect(alert).toHaveTextContent('1 alergia: Dipirona');
    expect(alert).not.toHaveTextContent('Látex');
    expect(alert.compareDocumentPosition(screen.getByRole('button', { name: 'Salvar atendimento' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe('impressão', () => {
  const path = '/pacientes/p1/prontuario';
  const notes = [
    note('n1', { occurredAt: '2026-11-05T15:00:00Z', replacedById: 'n2' }), note('n2', { replacesId: 'n1' }),
    note('n3', { occurredAt: '2026-12-15T15:00:00Z', author: rui, voided: { at: '2026-12-16T15:00:00Z', by: { id: 'u1', name: 'Dra. Paula' }, reason: 'Paciente errado' } }),
  ];
  it('traz clínica, paciente, período, autor e registro, com retificadas e anuladas identificadas', async () => {
    open('admin', { path, notes });
    const sheet = await screen.findByRole('article', { name: 'Evolução clínica de Marina Alves' });
    expect(await within(sheet).findByText(/11\.222\.333\/0001-81/)).toBeInTheDocument();
    expect(sheet).toHaveTextContent(/Clínica Essenza.*Rua A, 10.*Marina Alves.*123\.456\.789-01.*05\/11\/2026 a 15\/12\/2026 \(todas as evoluções\)/);
    const [first, second, third] = within(sheet).getAllByRole('listitem');
    expect(first).toHaveTextContent(/Nº 1 .*Dra\. Paula · CRM-CE 1234.*RETIFICADA\. Vale a nº 2\..*Texto n1/);
    expect(second).toHaveTextContent(/Nº 2 .*Retifica a nº 1\./);
    expect(third).toHaveTextContent(/Dr\. Rui · sem registro profissional cadastrado.*ANULADA em 16\/12\/2026.*Motivo: Paciente errado/);
    expect(screen.getByRole('button', { name: /Imprimir/ })).toBeEnabled();
  });
  it('o período filtra sem mudar a numeração, e vazio não imprime', async () => {
    open('professional', { path: `${path}?de=2026-12-01&ate=2026-12-12`, notes });
    const sheet = await screen.findByRole('article', { name: /Evolução clínica/ });
    expect(within(sheet).getAllByRole('listitem').map((item) => item.querySelector('h3')!.textContent)).toEqual([expect.stringMatching(/^Nº 2 /)]);
    expect(sheet).toHaveTextContent('01/12/2026 a 12/12/2026');
    fireEvent.change(screen.getByLabelText('Até'), { target: { value: '2026-11-01' } });
    expect(await screen.findByText('A data inicial vem depois da final.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Imprimir/ })).not.toBeInTheDocument();
  });
  it('o profissional imprime com o cabeçalho completo, sem pedir os dados que só o administrador lê', async () => {
    const { refused } = open('professional', { path, notes });
    const sheet = await screen.findByRole('article');
    expect(await within(sheet).findByText(/11\.222\.333\/0001-81/)).toBeInTheDocument();
    expect(sheet).toHaveTextContent(/Clínica Essenza.*Rua A, 10.*3333-4444/);
    expect(refused).toEqual([]);
  });
  it('sem a identificação da clínica, a folha sai com o nome e a tela avisa', async () => {
    open('professional', { path, notes, routes: { 'GET /public/clinics/t1/identification': () => reply(500, { error: 'Falhou.' }) } });
    expect(await screen.findByText(/a folha vai sair só com o nome/)).toBeInTheDocument();
    expect(screen.getByRole('article')).toHaveTextContent('Clínica Essenza');
    expect(screen.getByRole('button', { name: /Imprimir/ })).toBeEnabled();
  });
  it('com cadastro incompleto, diz o que falta e só o administrador recebe o atalho', async () => {
    const routes = { 'GET /public/clinics/t1/identification': () => ({ name: 'Clínica Essenza', phone: '8833334444' }) };
    open('professional', { path, notes, routes });
    expect(await screen.findByText(/sem CNPJ e endereço da clínica\. Um administrador/)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Completar os dados' })).not.toBeInTheDocument();
    cleanup();
    open('admin', { path, notes, routes });
    expect(await screen.findByRole('link', { name: 'Completar os dados' })).toBeInTheDocument();
  });
  it('a recepção não abre pelo endereço', async () => {
    const { calls } = open('reception', { path, notes });
    await waitFor(() => expect(calls.some(({ url }) => url === '/api/auth/me')).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(screen.queryByRole('article')).not.toBeInTheDocument();
    expect(calls.some(({ url }) => /clinical-notes|history/.test(url))).toBe(false);
  });
});
