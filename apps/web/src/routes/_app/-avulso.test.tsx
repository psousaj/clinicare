import '@testing-library/jest-dom/vitest';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ClinicRole } from '@/lib/permissions';
import { renderAt, reply, stubSession, type Routes } from '@/test-session';
import { subscriptionFor } from '@/test-subscription';

// O jsdom não tem captura de ponteiro, que o aviso usa ao ser clicado.
beforeAll(() => { Element.prototype.setPointerCapture ??= () => undefined; });
afterEach(() => { toast.dismiss(); cleanup(); vi.unstubAllGlobals(); });

const patient = { id: 'p1', fullName: 'Marina Alves', phone: '11999990000', email: null, createdAt: '2026-09-29T10:00:00Z' };
const procedure = { id: 'pr1', name: 'Limpeza de pele', baseSessions: 1, durationMinutes: 45, standalone: true, active: true, priceCents: 15000, sessionSchema: { type: 'object', properties: {} }, versions: [] };
const payment = { id: 'pay1', amountCents: 5000, method: 'pix', installments: 1, receivedAt: '2026-12-21T15:00:00Z' };
const charge = (extra = {}) => ({ id: 'c1', patientId: 'p1', offerType: 'procedure', offerName: 'Limpeza de pele', status: 'completed', completedAt: '2026-12-20T15:00:00Z', priceCents: 15000, payments: [] as unknown[], contracts: [], anamneses: [], items: [{ id: 'ci1', procedureId: 'pr1', procedureName: 'Limpeza de pele', sessionsTotal: 1, sessionsPerformed: 1 }], ...extra });
const plan = { ...charge(), id: 'f1', offerType: 'plan', offerName: 'Plano Pele', status: 'active', completedAt: null, items: [{ id: 'i1', procedureId: 'pr1', procedureName: 'Limpeza de pele', sessionsTotal: 3, sessionsPerformed: 1 }] };
const attendance = (extra = {}) => ({ id: 'a1', patientId: 'p1', followupId: 'c1', standalone: true, status: 'performed', procedureName: 'Limpeza de pele', performedAt: '2026-12-20T15:00:00Z', notes: 'Pele sensível', data: null, schemaSnapshot: { type: 'object', properties: {} }, photos: [], ...extra });
const entry = (id: string, details = {}, title = 'Limpeza de pele realizado') => ({ type: 'attendance', at: '2026-12-20T15:00:00Z', title, details: { id, status: 'performed', followupId: 'x', photos: [], ...details } });
const without = ({ payments: _omitted, ...followup }: ReturnType<typeof charge>) => followup;
const base: Routes = {
  'GET /api/patients': () => [patient], 'GET /api/patients/p1': () => patient, 'GET /api/procedures': () => [procedure],
  'GET /api/patients/p1/history': () => ({ patient, events: [], pending: [] }),
  'GET /api/followups': () => [charge()],
  'GET /api/attendances/a1': () => attendance(),
  'GET /api/attendances/a1/applications': () => ({ attendanceId: 'a1', version: 0, points: [], totals: [], canEdit: false, readOnlyReason: null }),
};
const stub = (role: ClinicRole, routes: Routes = {}) => stubSession(role, { ...base, ...routes });
const idsOf = (calls: Array<{ body: unknown }>) => calls.map((call) => (call.body as { id?: string }).id);
const save = async (user: ReturnType<typeof userEvent.setup>, name = 'Salvar atendimento') => user.click(await screen.findByRole('button', { name }));

describe('registro direto do avulso', () => {
  it('repete o id depois de uma resposta perdida, mesmo saindo do formulário e mudando a observação; depois do sucesso, usa outro', async () => {
    let attempts = 0;
    const { called } = stub('admin', { 'POST /api/attendances': () => { if (++attempts === 1) throw new TypeError('Failed to fetch'); return reply(201, { id: 'a1' }); } });
    const user = userEvent.setup();
    const router = renderAt('/pacientes/p1/avulso/pr1');
    expect(await screen.findByText(/é criada uma cobrança de R\$\s150,00/)).toBeInTheDocument();
    await save(user);
    expect(await screen.findByText(/não entra nem é cobrado duas vezes/)).toBeInTheDocument();
    await router.navigate({ to: '/pacientes/$patientId', params: { patientId: 'p1' } });
    await router.navigate({ to: '/pacientes/$patientId/avulso/$procedureId', params: { patientId: 'p1', procedureId: 'pr1' } });
    await user.type(await screen.findByLabelText('Observações'), 'Agora com observação');
    await save(user);
    await waitFor(() => expect(router.state.location.pathname).toBe('/pacientes/p1/atendimentos/a1'));
    await router.navigate({ to: '/pacientes/$patientId/avulso/$procedureId', params: { patientId: 'p1', procedureId: 'pr1' } });
    await save(user);
    await waitFor(() => expect(called('POST', '/api/attendances')).toHaveLength(3));
    const [first, again, next] = idsOf(called('POST', '/api/attendances'));
    expect(first).toMatch(/^[0-9a-f-]{36}$/);
    expect(again).toBe(first);
    expect(next).not.toBe(first);
  });

  it('409 de id repetido orienta a conferir a ficha, e salvar de novo é um registro novo e declarado', async () => {
    let attempts = 0;
    const { called } = stub('professional', { 'POST /api/attendances': () => ++attempts === 1 ? reply(409, { error: 'Não foi possível registrar.', code: 'ATTENDANCE_ID_CONFLICT' }) : reply(201, { id: 'a1' }) });
    const user = userEvent.setup();
    renderAt('/pacientes/p1/avulso/pr1');
    await user.type(await screen.findByLabelText('Observações'), 'Texto que não pode sumir');
    await save(user);
    expect(await screen.findByRole('alert')).toHaveTextContent(/já pode ter sido gravada.*duas cobranças/);
    expect(screen.getByRole('link', { name: /Confira na ficha/ })).toHaveAttribute('href', '/pacientes/p1');
    expect(screen.getByLabelText('Observações')).toHaveValue('Texto que não pode sumir');
    await save(user, 'Registrar outro atendimento');
    await waitFor(() => expect(called('POST', '/api/attendances')).toHaveLength(2));
    const [first, second] = idsOf(called('POST', '/api/attendances'));
    expect(second).not.toBe(first);
  });

  it('se o atendimento devolvido já estava na ficha, avisa que não entrou de novo', async () => {
    stub('admin', { 'GET /api/patients/p1/history': () => ({ patient, events: [entry('a1', { standalone: true })], pending: [] }), 'POST /api/attendances': () => reply(201, { id: 'a1' }) });
    const user = userEvent.setup();
    const router = renderAt('/pacientes/p1?aba=atendimentos');
    await screen.findByRole('heading', { name: 'Atendimentos realizados' });
    await router.navigate({ to: '/pacientes/$patientId/avulso/$procedureId', params: { patientId: 'p1', procedureId: 'pr1' } });
    await save(user);
    expect(await screen.findByText(/já estava registrado e não entrou de novo/)).toBeInTheDocument();
  });

  it('a sessão de acompanhamento não leva id', async () => {
    const { called } = stub('admin', { 'GET /api/followups': () => [plan], 'POST /api/attendances': () => reply(201, { id: 'a1' }) });
    const user = userEvent.setup();
    renderAt('/pacientes/p1/novo-atendimento/i1');
    await save(user);
    await waitFor(() => expect(called('POST', '/api/attendances')).toHaveLength(1));
    expect(called('POST', '/api/attendances')[0]!.body).toEqual({ followupId: 'f1', followupItemId: 'i1', patientId: 'p1', data: {}, notes: null, appointmentId: null });
  });
});

describe('ficha com combo e avulso', () => {
  const events = [entry('a1', { standalone: true, appointmentId: 'ap1' }), entry('a2', { standalone: false, appointmentId: 'ap1' }), entry('a3', { standalone: true, followupId: null }), entry('a4', { standalone: true, status: 'cancelled' }, 'Limpeza de pele cancelado')];
  const history = { 'GET /api/patients/p1/history': () => ({ patient, events, pending: [] }) };

  it('o avulso é avulso no histórico e na linha do tempo, e a cobrança fica fora de Acompanhamentos', async () => {
    stub('admin', { ...history, 'GET /api/followups': () => [charge(), plan] });
    const user = userEvent.setup();
    renderAt('/pacientes/p1?aba=atendimentos');
    const panel = (name: string) => screen.getByRole('heading', { name }).closest('section')!;
    await screen.findByRole('heading', { name: 'Atendimentos realizados' });
    const rows = within(panel('Atendimentos realizados')).getAllByRole('listitem').map((row) => row.textContent);
    expect(rows).toEqual([expect.stringMatching(/Avulso.*não abate/), expect.stringMatching(/Plano/), expect.stringMatching(/Avulso/), expect.stringMatching(/AvulsoCancelado/)]);
    // Os do mesmo horário não viram um cartão só, que esconderia o avulso; e o cancelado não conta no aviso.
    expect(within(panel('Histórico')).getAllByText(/avulso \(não abate o plano\)/)).toHaveLength(3);
    await user.click(screen.getByRole('tab', { name: 'Acompanhamentos' }));
    expect(await screen.findByText(/2 atendimentos avulsos com nome igual ao do plano/)).toBeInTheDocument();
    expect(within(panel('Acompanhamentos')).getAllByRole('article')).toHaveLength(1);
    await user.click(screen.getByRole('tab', { name: 'Financeiro' }));
    await screen.findByRole('heading', { name: 'Atendimentos avulsos' });
    const charges = panel('Atendimentos avulsos');
    expect(within(charges).getByRole('article', { name: 'Limpeza de pele' })).toHaveTextContent(/Realizado em 20\/12\/2026.*Falta receberR\$\s150,00/);
    expect(within(charges).getByRole('button', { name: 'Registrar pagamento' })).toBeEnabled();
    expect(within(charges).getAllByRole('article')).toHaveLength(1);
  });

  it('o profissional vê o atendimento avulso, sem cobrança nem valores', async () => {
    stub('professional', { ...history, 'GET /api/followups': () => [without(charge())] });
    const user = userEvent.setup();
    renderAt('/pacientes/p1?aba=atendimentos');
    expect(await screen.findByRole('heading', { name: 'Atendimentos realizados' })).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: 'Financeiro' })).not.toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/R\$|Falta receber|Registrar pagamento/);
    await user.click(screen.getByRole('tab', { name: 'Acompanhamentos' }));
    expect(await screen.findByText(/Inicie um acompanhamento para registrar sessões/)).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/R\$|Falta receber|Registrar pagamento/);
  });

  it('a recepção cobra o avulso da ficha, separado dos acompanhamentos', async () => {
    const { called } = stub('reception', { 'POST /api/payments': () => reply(201, { id: 'pay9' }) });
    const user = userEvent.setup();
    renderAt('/pacientes/p1?aba=acompanhamentos');
    expect(await screen.findByText(/Nenhum acompanhamento contratado/)).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: 'Financeiro' }));
    await user.click(await screen.findByRole('button', { name: 'Registrar pagamento' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Registrar' }));
    await waitFor(() => expect(called('POST', '/api/payments')[0]?.body).toMatchObject({ followupId: 'c1', amountCents: 15000 }));
  });
});

describe('página do atendimento avulso', () => {
  const open = async () => { const user = userEvent.setup(); await user.click(await screen.findByRole('button', { name: 'Cancelar atendimento' })); return { user, dialog: await screen.findByRole('dialog') }; };

  it('libera a edição sem esperar a lista de acompanhamentos', async () => {
    stub('professional', { 'GET /api/followups': () => reply(500, { error: 'Falhou' }) });
    renderAt('/pacientes/p1/atendimentos/a1');
    expect(await screen.findByLabelText('Observações do atendimento')).toHaveValue('Pele sensível');
    expect(screen.queryByText(/evento congelado/)).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Cobrança' })).not.toBeInTheDocument();
  });

  it('quem recebe cobra dali, no Free também; o avulso antigo explica por que não tem cobrança', async () => {
    stub('admin', { 'GET /api/saas/subscription': () => subscriptionFor('free') });
    renderAt('/pacientes/p1/atendimentos/a1');
    expect(within(await screen.findByRole('region', { name: 'Cobrança' })).getByRole('button', { name: 'Registrar pagamento' })).toBeInTheDocument();
    cleanup();
    stub('admin', { 'GET /api/attendances/a1': () => attendance({ followupId: null }) });
    renderAt('/pacientes/p1/atendimentos/a1');
    expect(await screen.findByRole('region', { name: 'Cobrança' })).toHaveTextContent(/não tem cobrança/);
    expect((await open()).dialog).not.toHaveTextContent(/cobrança/);
  });

  it.each([
    ['admin', charge({ payments: [payment] }), /cobrança deste atendimento também será cancelada.*R\$\s50,00 já pagos continuam no recebido.*por fora/, undefined],
    ['admin', charge(), /cobrança deste atendimento também será cancelada/, /recebido|devol/],
    ['professional', without(charge()), /cobrança deste atendimento também será cancelada/, /recebido|devol|R\$/],
  ] as const)('%s: antes de cancelar, diz o que acontece com a cobrança', async (role, followup, expected, absent) => {
    let cancelled = false;
    const { called } = stub(role, {
      'GET /api/followups': () => [followup], 'GET /api/attendances/a1': () => attendance(cancelled ? { status: 'cancelled', cancellationReason: 'Paciente errado' } : {}),
      'PATCH /api/attendances/a1/cancel': () => { cancelled = true; return { id: 'a1' }; },
    });
    renderAt('/pacientes/p1/atendimentos/a1');
    await waitFor(() => expect(called('GET', '/api/followups')).not.toHaveLength(0));
    const { user, dialog } = await open();
    await waitFor(() => expect(dialog).toHaveTextContent(expected));
    if (absent) await waitFor(() => expect(dialog).not.toHaveTextContent(absent));
    const confirm = within(dialog).getByRole('button', { name: 'Cancelar atendimento' });
    expect(confirm).toBeDisabled();
    await user.type(within(dialog).getByLabelText('Motivo do cancelamento'), 'Paciente errado');
    await user.click(confirm);
    await waitFor(() => expect(called('PATCH', '/api/attendances/a1/cancel')[0]?.body).toEqual({ reason: 'Paciente errado' }));
    expect(await screen.findByText('Motivo do cancelamento: Paciente errado')).toBeInTheDocument();
    expect(screen.getByText(/fica só para consulta/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Cancelar atendimento|Salvar atendimento|Anexar foto/ })).not.toBeInTheDocument();
  });
});

describe('avulso realizado pela agenda', () => {
  const start = new Date();
  if (start.getDay() === 0) start.setDate(start.getDate() - 2); else if (start.getDay() === 6) start.setDate(start.getDate() - 1);
  start.setHours(14, 0, 0, 0);
  const appointment = { id: 'ap1', patientId: 'p1', startsAt: start.toISOString(), endsAt: new Date(start.getTime() + 3_600_000).toISOString(), status: 'planned', items: [{ id: 'ai1', procedureId: 'pr1', procedureName: 'Limpeza de pele', quantity: 1, minutesEach: 45, confirmationStatus: 'pending' }] };
  const confirmFrom = async (role: ClinicRole, created: unknown) => {
    let done = false;
    stub(role, { 'GET /api/appointments': () => [appointment], 'GET /api/followups': () => done ? [created] : [], 'POST /api/appointments/ap1/confirm': () => { done = true; return appointment; } });
    const user = userEvent.setup(), router = renderAt('/agenda');
    await user.click(await screen.findByTitle('Marina Alves · Agendado'));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent(/cada avulso gera uma cobrança/);
    await user.click(within(dialog).getByRole('button', { name: 'Confirmar atendimento' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    return { user, router };
  };

  it('quem recebe tem o caminho para cobrar no próprio aviso', async () => {
    const { user, router } = await confirmFrom('admin', charge());
    expect(await screen.findByText(/Falta receber R\$\s150,00 de Marina Alves/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cobrar' }));
    await waitFor(() => expect(router.state.location).toMatchObject({ pathname: '/financeiro', search: { q: 'Marina Alves', filter: 'pending' } }));
    expect(await screen.findByText('Avulso: Limpeza de pele, 20/12/2026')).toBeInTheDocument();
  });

  it('o profissional não recebe aviso de valor', async () => {
    await confirmFrom('professional', without(charge()));
    expect(screen.queryByRole('button', { name: 'Cobrar' })).not.toBeInTheDocument();
  });
});

it('o recibo diz que é de um atendimento avulso', async () => {
  stub('reception', { 'GET /api/payments/pay1/receipt': () => ({ number: '2026-000001', paymentId: 'pay1', clinic: { name: 'Clínica Essenza', cnpj: null, address: null, phone: null, logoUrl: null }, patient: { name: 'Marina Alves', cpf: null }, offer: { type: 'procedure', name: 'Limpeza de pele' }, amountCents: 5000, amountInWords: 'cinquenta reais', method: 'pix', installments: 1, date: '2026-12-21' }) });
  renderAt('/financeiro/recibo/pay1');
  expect(await screen.findByText(/referente a atendimento avulso de/)).toHaveTextContent('referente a atendimento avulso de Limpeza de pele.');
});

it('paciente só com avulsos vê os indicadores e os valores', async () => {
  stub('admin', { 'GET /api/patients/p1/relationship': () => ({
    totals: { followups: 0, attendancesPerformed: 2, attendancesContracted: 0, minutesTotal: 90, attendancesWithoutDuration: 0, contractedCents: 30000, paidCents: 5000, pendingCents: 25000, dueForPerformedCents: 25000, noShows: 0 },
    firstAttendanceAt: '2026-12-01T15:00:00Z', lastAttendanceAt: '2026-12-20T15:00:00Z', nextAppointmentAt: null, averageIntervalDays: 19, monthly: [], followups: [], procedures: [],
  }) });
  renderAt('/pacientes/p1/relacionamento');
  expect(await screen.findByText('Só atendimentos avulsos')).toBeInTheDocument();
  expect(document.body).toHaveTextContent(/R\$\s50,00/);
  expect(screen.queryByText(/ainda não tem acompanhamentos/)).not.toBeInTheDocument();
  expect(screen.queryByText('Saldo por acompanhamento')).not.toBeInTheDocument();
});
