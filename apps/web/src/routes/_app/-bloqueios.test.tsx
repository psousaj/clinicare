import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ClinicRole } from '@/lib/permissions';
import { blockForm, blocksFor, blockWhen, newBlockForm, placeBlocks, readBlockForm, type BlockOccurrence } from '@/lib/schedule-blocks';
import { renderAt, reply, stubSession, type Routes } from '@/test-session';

beforeAll(() => { Element.prototype.setPointerCapture ??= () => undefined; Element.prototype.hasPointerCapture ??= () => false; Element.prototype.scrollIntoView ??= () => undefined; });
// Quarta-feira, 23/12/2026, 9h na clínica.
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-23T12:00:00Z') }); });
afterEach(() => { toast.dismiss(); cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

const occurrence = (id: string, title: string, extra: Partial<BlockOccurrence> = {}): BlockOccurrence => ({
  id, title, professionalUserId: null, professionalName: null, startsOn: '2026-12-23', endsOn: '2026-12-23', weekdays: [], startMinute: 720, endMinute: 780,
  date: '2026-12-23', startsAt: '2026-12-23T15:00:00.000Z', endsAt: '2026-12-23T16:00:00.000Z', ...extra,
});
const lunch = [21, 22, 23, 24, 25].map((day) => occurrence('b1', 'Almoço', { startsOn: '2026-12-01', endsOn: null, weekdays: [1, 2, 3, 4, 5], date: `2026-12-${day}`, startsAt: `2026-12-${day}T15:00:00.000Z`, endsAt: `2026-12-${day}T16:00:00.000Z` }));
const course = occurrence('b2', 'Curso de laser', { professionalUserId: 'u2', professionalName: 'Dr. Rui' });
const saturday = occurrence('b3', 'Dedetização', { startsOn: '2026-12-26', endsOn: '2026-12-26', date: '2026-12-26', startMinute: 0, endMinute: 1440, startsAt: '2026-12-26T03:00:00.000Z', endsAt: '2026-12-27T03:00:00.000Z' });
const appointment = { id: 'a1', patientId: 'p1', professionalUserId: 'u1', professionalName: 'Dra. Paula', fitIn: false, startsAt: '2026-12-23T17:00:00.000Z', endsAt: '2026-12-23T18:00:00.000Z', status: 'planned', items: [{ id: 'i1', procedureId: 'pr1', procedureName: 'Peeling', quantity: 1, minutesEach: 40 }] };
const overlap = reply(409, { error: 'Já há outro agendamento neste horário, das 14:00 às 15:00.', code: 'SCHEDULE_OVERLAP' });
const blocked = reply(409, { error: 'Este horário está bloqueado: Almoço.', code: 'SCHEDULE_BLOCKED' });
const encaixe = (body: unknown) => (body as { fitIn?: boolean }).fitIn === true;

function open(role: ClinicRole = 'reception', routes: Routes = {}, path = '/agenda') {
  const session = stubSession(role, {
    'GET /api/schedule-blocks': () => [...lunch, course, saturday],
    'GET /api/appointments': () => [appointment],
    'GET /api/patients': () => [{ id: 'p1', fullName: 'Marina Alves' }],
    'GET /api/professionals': () => [{ id: 'u1', name: 'Dra. Paula' }, { id: 'u2', name: 'Dr. Rui' }],
    'GET /api/procedures': () => [{ id: 'pr1', name: 'Peeling', durationMinutes: 40, priceCents: 1000, standalone: true, active: true, versions: [] }],
    ...routes,
  });
  renderAt(path);
  return { ...session, user: userEvent.setup() };
}
const list = () => screen.findByRole('region', { name: 'Bloqueios da semana' });
const change = (dialog: HTMLElement, label: string | RegExp, value: string) => fireEvent.change(within(dialog).getByLabelText(label), { target: { value } });
/** O horário escolhido na lista aberta pelo campo `label`. */
async function pickTime(user: ReturnType<typeof userEvent.setup>, dialog: HTMLElement, label: string, hour: string) {
  await user.click(within(dialog).getByRole('button', { name: new RegExp(`^${label}`) }));
  await user.click(within(await screen.findByRole('listbox', { name: 'Hora' })).getByRole('option', { name: hour }));
  await user.click(within(screen.getByRole('listbox', { name: 'Minuto' })).getByRole('option', { name: '00' }));
}

describe('regras do bloqueio', () => {
  it('diz quando vale em linguagem simples', () => {
    expect(blockWhen(lunch[0]!)).toBe('Toda semana, de segunda a sexta, das 12:00 às 13:00, a partir de 01/12/2026, sem data para acabar');
    expect(blockWhen({ ...lunch[0]!, weekdays: [6, 1], endsOn: '2027-01-31' })).toBe('Toda semana: segunda e sábado, das 12:00 às 13:00, de 01/12/2026 a 31/01/2027');
    expect(blockWhen(saturday)).toBe('Sábado, 26/12/2026, o dia inteiro');
    expect(blockWhen({ ...course, endsOn: '2026-12-30' })).toBe('Todos os dias de 23/12/2026 a 30/12/2026, das 12:00 às 13:00');
  });

  it('o corpo segue o tipo escolhido, e reabrir devolve o mesmo formulário', () => {
    const form = { ...newBlockForm('2026-12-23', 'u1'), title: ' Plantão ', start: '22:00', end: '00:00', endsOn: '2026-12-30', weekdays: [3, 1] };
    expect(readBlockForm(form).input).toEqual({ title: 'Plantão', professionalUserId: 'u1', startsOn: '2026-12-23', endsOn: null, weekdays: [], startMinute: 1320, endMinute: 1440 });
    expect(readBlockForm({ ...form, repeat: 'range' }).input).toMatchObject({ endsOn: '2026-12-30', weekdays: [] });
    expect(readBlockForm({ ...form, repeat: 'weekly', endsOn: '' }).input).toMatchObject({ endsOn: null, weekdays: [1, 3] });
    for (const block of [lunch[0]!, course, saturday, { ...course, endsOn: '2026-12-30' }]) {
      const { title, professionalUserId, startsOn, weekdays, startMinute, endMinute } = block;
      expect(readBlockForm(blockForm(block)).input).toEqual({ title, professionalUserId, startsOn, weekdays, startMinute, endMinute, endsOn: block.endsOn === startsOn ? null : block.endsOn });
    }
  });

  it('o filtro mantém o da clínica, e só os de profissionais que se cruzam dividem a largura', () => {
    expect(blocksFor([lunch[2]!, course], 'u1').map(({ id }) => id)).toEqual(['b1']);
    expect(blocksFor([lunch[2]!, course], 'none').map(({ id }) => id)).toEqual(['b1']);
    expect(blocksFor([lunch[2]!, course], 'u2').map(({ id }) => id)).toEqual(['b1', 'b2']);
    const other = { ...course, id: 'b4', professionalUserId: 'u1', startsAt: '2026-12-23T15:30:00.000Z' }, later = { ...course, id: 'b5', startsAt: '2026-12-23T16:00:00.000Z', endsAt: '2026-12-23T17:00:00.000Z' };
    const place = (...blocks: BlockOccurrence[]) => placeBlocks(blocks).map(({ block, left, width }) => [block.id, left, width]);
    expect(place(later, other, course)).toEqual([['b2', 0, 50], ['b4', 50, 50], ['b5', 0, 100]]);
    expect(place(course, lunch[2]!)).toEqual([['b1', 0, 100], ['b2', 50, 50]]);
  });
});

describe('bloqueios na agenda', () => {
  // Sem medidas de tela, no jsdom, o FullCalendar não desenha o fundo: a grade é conferida no navegador.
  it('pede a semana à vista e lista cada bloqueio uma vez', async () => {
    const { calls } = open();
    await list();
    expect(calls.find(({ url }) => url.startsWith('/api/schedule-blocks'))?.url).toBe('/api/schedule-blocks?from=2026-12-20&to=2026-12-26');
    const items = within(await list()).getAllByRole('listitem');
    expect(items).toHaveLength(3);
    expect(items[0]).toHaveTextContent('Toda semana, de segunda a sexta');
    expect(items[0]).not.toHaveTextContent('Não aparece na grade');
    expect(items[2]).toHaveTextContent('Sábado, 26/12/2026, o dia inteiro.');
    expect(items[2]).not.toHaveTextContent('Não aparece na grade');
  });

  it('respeita o filtro de profissional', async () => {
    const { user } = open();
    expect(within(await list()).getByText('Curso de laser')).toBeInTheDocument();
    await user.selectOptions(await screen.findByLabelText('Mostrar agenda de'), 'u1');
    expect(screen.queryByText('Curso de laser')).not.toBeInTheDocument();
    expect(within(await list()).getByText('Almoço')).toBeInTheDocument();
  });

  it('falha ao carregar aparece, com nova tentativa', async () => {
    open('reception', { 'GET /api/schedule-blocks': () => reply(400, { error: 'Falhou ao ler os bloqueios.' }) });
    expect(await screen.findByText(/Falhou ao ler os bloqueios/)).toHaveAttribute('role', 'alert');
  });

  it('bloqueia toda semana e mostra quem já estava marcado, sem dizer que mexeu', async () => {
    const affected = { id: 'a1', patientId: 'p1', patientName: 'Marina Alves', professionalUserId: 'u1', professionalName: 'Dra. Paula', startsAt: appointment.startsAt, endsAt: appointment.endsAt };
    const { user, called } = open('reception', { 'POST /api/schedule-blocks': () => reply(201, { block: lunch[0], affectedAppointments: [affected] }) });
    await user.click(await screen.findByRole('button', { name: 'Bloquear horário' }));
    const dialog = await screen.findByRole('dialog', { name: 'Bloquear horário' });
    await user.click(within(dialog).getByRole('button', { name: 'Bloquear' }));
    expect(within(dialog).getByLabelText('Nome')).toHaveAccessibleDescription('Dê um nome ao bloqueio.');
    await waitFor(() => expect(within(dialog).getByLabelText('Nome')).toHaveFocus());
    await user.type(within(dialog).getByLabelText('Nome'), 'Almoço');
    await user.click(within(dialog).getByRole('radio', { name: 'Toda semana' }));
    await user.click(within(dialog).getByRole('checkbox', { name: 'segunda' }));
    await user.click(within(dialog).getByRole('checkbox', { name: 'quarta' }));
    change(dialog, 'Das', '12:00'); change(dialog, 'Às', '13:00');
    expect(within(dialog).getByRole('status')).toHaveTextContent('Toda a clínica. Toda semana: segunda e quarta, das 12:00 às 13:00, a partir de 23/12/2026, sem data para acabar.');
    await user.click(within(dialog).getByRole('button', { name: 'Bloquear' }));
    const result = await screen.findByRole('dialog', { name: 'Horário bloqueado' });
    expect(called('POST', '/api/schedule-blocks').map(({ body }) => body)).toEqual([{ title: 'Almoço', professionalUserId: null, startsOn: '2026-12-23', endsOn: null, weekdays: [1, 3], startMinute: 720, endMinute: 780 }]);
    expect(result).toHaveTextContent(/1 agendamento já estava marcado neste horário e não foi mexido/);
    expect(result).toHaveTextContent('quarta, 23 de dezembro, das 14:00 às 15:00, com Dra. Paula');
    expect(within(result).getByRole('link', { name: /Marina Alves/ })).toHaveAttribute('href', '/pacientes/p1');
    await user.click(within(result).getByRole('button', { name: 'Entendi' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(called('GET', '/api/schedule-blocks').length).toBeGreaterThan(1);
  });

  it('a recusa da API aparece no campo, sem perder o digitado', async () => {
    const { user } = open('professional', { 'POST /api/schedule-blocks': () => reply(400, { error: 'Revise os campos do bloqueio.', code: 'SCHEDULE_BLOCK_INVALID', fields: { endsOn: 'Último dia recusado.' } }) });
    await screen.findByLabelText('Mostrar agenda de');
    await user.click(screen.getByRole('button', { name: 'Bloquear horário' }));
    const dialog = await screen.findByRole('dialog');
    // Quem atende começa pela própria agenda.
    expect(within(dialog).getByLabelText('Para quem')).toHaveValue('u1');
    await user.type(within(dialog).getByLabelText('Nome'), 'Férias');
    await user.click(within(dialog).getByRole('radio', { name: 'Vários dias seguidos' }));
    change(dialog, 'Último dia', '2026-12-30');
    await user.click(within(dialog).getByRole('checkbox', { name: 'O dia inteiro' }));
    await user.click(within(dialog).getByRole('button', { name: 'Bloquear' }));
    await waitFor(() => expect(within(dialog).getByLabelText('Último dia')).toHaveAccessibleDescription('Último dia recusado.'));
    expect(within(dialog).getByLabelText('Nome')).toHaveValue('Férias');
  });

  it('editar e apagar avisam que valem para todas as datas', async () => {
    const { user, called } = open('reception', { 'PUT /api/schedule-blocks/b1': () => ({ block: lunch[0], affectedAppointments: [] }), 'DELETE /api/schedule-blocks/b1': () => ({ deleted: true }) });
    await user.click(within(await list()).getByRole('button', { name: 'Editar bloqueio Almoço' }));
    let dialog = await screen.findByRole('dialog', { name: 'Editar bloqueio' });
    expect(dialog).toHaveAccessibleDescription(/vale para todas as datas/);
    change(dialog, 'Às', '13:30');
    await user.click(within(dialog).getByRole('button', { name: 'Salvar alterações' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(called('PUT', '/api/schedule-blocks/b1')[0]?.body).toEqual({ title: 'Almoço', professionalUserId: null, startsOn: '2026-12-01', endsOn: null, weekdays: [1, 2, 3, 4, 5], startMinute: 720, endMinute: 810 });
    await user.click(within(await list()).getByRole('button', { name: 'Editar bloqueio Almoço' }));
    dialog = await screen.findByRole('dialog', { name: 'Editar bloqueio' });
    await user.click(within(dialog).getByRole('button', { name: 'Apagar' }));
    dialog = await screen.findByRole('dialog', { name: 'Apagar “Almoço”?' });
    expect(dialog).toHaveAccessibleDescription(/todas as datas.*Nenhum agendamento muda/);
    expect(called('DELETE', '/api/schedule-blocks/b1')).toHaveLength(0);
    await user.click(within(dialog).getByRole('button', { name: 'Apagar bloqueio' }));
    await waitFor(() => expect(called('DELETE', '/api/schedule-blocks/b1')).toHaveLength(1));
  });
});

describe('agendamentos do período à vista', () => {
  const far = { ...appointment, id: 'a9', patientId: 'p2', startsAt: '2027-01-27T17:00:00.000Z', endsAt: '2027-01-27T18:00:00.000Z' };
  const week = (step: 'next' | 'prev') => fireEvent.click(document.querySelector(`.fc-${step}-button`)!);
  /** Responde como a API: só o que começa entre `from` e `to`, ou de 7 dias atrás a 14 à frente. */
  function openRange(rows: object[], { path, fail }: { path?: string; fail?: () => boolean } = {}) {
    const session = open('reception', {
      'GET /api/patients': () => [{ id: 'p1', fullName: 'Marina Alves' }, { id: 'p2', fullName: 'Rui Paz' }],
      'GET /api/appointments': () => {
        const query = new URL(session.calls.at(-1)!.url, 'http://x').searchParams, day = 86_400_000;
        if (query.has('to') && fail?.()) return reply(400, { error: 'Falhou.' });
        const from = Date.parse(query.get('from') ?? '') || Date.now() - 7 * day, to = Date.parse(query.get('to') ?? '') || Date.now() + 14 * day;
        return (rows as { startsAt: string }[]).filter(({ startsAt }) => Date.parse(startsAt) >= from && Date.parse(startsAt) < to);
      },
    }, path);
    return session;
  }

  it('cinco semanas à frente, traz os agendamentos de lá e abre um deles', async () => {
    const { user } = openRange([appointment, far]);
    await screen.findByTitle('Marina Alves · Agendado');
    for (let index = 0; index < 5; index++) week('next');
    await user.click(await screen.findByTitle('Rui Paz · Agendado'));
    expect(within(await screen.findByRole('dialog', { name: 'Editar agendamento' })).getByText('Rui Paz')).toBeInTheDocument();
  });

  it('seis semanas atrás também, sem perder a lista dos sem registro', async () => {
    const old = { ...far, startsAt: '2026-11-11T17:00:00.000Z', endsAt: '2026-11-11T18:00:00.000Z', status: 'confirmed' };
    const late = { ...appointment, startsAt: '2026-12-22T17:00:00.000Z', endsAt: '2026-12-22T18:00:00.000Z' };
    openRange([late, old]);
    const overdue = await screen.findByRole('region', { name: 'Agendamentos vencidos' });
    for (let index = 0; index < 6; index++) week('prev');
    expect(await screen.findByTitle('Rui Paz · Atendimento realizado')).toBeInTheDocument();
    expect(overdue).toBeInTheDocument();
    expect(overdue).toHaveTextContent('Marina Alves');
  });

  it('com o atalho dos vencidos, a lista vai até a data pedida e a grade segue o período', async () => {
    const oldest = { ...far, startsAt: '2026-10-05T17:00:00.000Z', endsAt: '2026-10-05T18:00:00.000Z' };
    openRange([appointment, oldest], { path: '/agenda?vencidos=2026-10-05' });
    const overdue = await screen.findByRole('region', { name: 'Agendamentos vencidos' });
    expect(overdue).toHaveTextContent('Rui Paz');
    expect(await screen.findByTitle('Marina Alves · Agendado')).toBeInTheDocument();
    await userEvent.setup().click(within(overdue).getByRole('button', { name: 'Abrir agendamento' }));
    expect(await screen.findByRole('dialog', { name: 'Editar agendamento' })).toHaveTextContent('Rui Paz');
  });

  it('avisa enquanto carrega e quando falha, em vez de parecer livre', async () => {
    let failing = false;
    const { user } = openRange([appointment, far], { fail: () => failing });
    await screen.findByTitle('Marina Alves · Agendado');
    await waitFor(() => expect(screen.queryByText('Carregando a agenda…')).not.toBeInTheDocument());
    failing = true;
    for (let index = 0; index < 5; index++) week('next');
    expect(await screen.findByText('Carregando a agenda…')).toBeInTheDocument();
    const alert = await screen.findByText(/Um horário vazio na grade pode estar ocupado/, {}, { timeout: 5000 });
    expect(screen.queryByText('Carregando a agenda…')).not.toBeInTheDocument();
    failing = false;
    await user.click(within(alert).getByRole('button', { name: 'Tentar novamente' }));
    expect(await screen.findByTitle('Rui Paz · Agendado')).toBeInTheDocument();
    expect(alert).not.toBeInTheDocument();
  });
});

describe('dias e horas que a grade desenha', () => {
  // Semana de domingo, 20/12, a sábado, 26/12. Horários da clínica, em UTC-3.
  const at = (day: string, hour: string) => new Date(`2026-12-${day}T${hour}:00-03:00`).toISOString();
  const visit = (id: string, day: string, from: string, to: string, extra: object = {}) => ({ ...appointment, id, startsAt: at(day, from), endsAt: at(day, to), ...extra });
  const sunday = (extra: Partial<BlockOccurrence> = {}) => occurrence('b8', 'Dedetização', { startsOn: '2026-12-20', endsOn: '2026-12-20', date: '2026-12-20', startMinute: 0, endMinute: 1440, startsAt: at('20', '00:00'), endsAt: at('21', '00:00'), ...extra });
  const days = () => [...document.querySelectorAll('.fc-col-header-cell')].map((cell) => cell.getAttribute('data-date')!.slice(8)).join(' ');
  const hours = () => { const rows = [...document.querySelectorAll('.fc-timegrid-slot-label')].map((row) => row.textContent!); return `${rows[0]} ${rows.at(-1)}`; };
  const press = (name: string) => fireEvent.click(document.querySelector(`.fc-${name}-button`)!);
  const settled = () => waitFor(() => { expect(document.querySelector('.fc')).not.toBeNull(); expect(document.querySelector('[aria-busy="true"]')).toBeNull(); });
  const WEEK = '21 22 23 24 25 26', WITH_SUNDAY = `20 ${WEEK}`;
  async function grid(appointments: object[], blocks: object[] = []) {
    const session = open('reception', { 'GET /api/appointments': () => appointments, 'GET /api/schedule-blocks': () => blocks });
    await settled();
    return session;
  }

  it('sem nada marcado, vai de segunda a sábado, das 7h às 21h', async () => {
    await grid([]);
    expect([days(), hours()]).toEqual([WEEK, '07:00 20:00']);
  });

  it('o agendamento de sábado aparece e abre', async () => {
    const { user } = await grid([visit('a1', '26', '09:00', '10:00')]);
    await user.click(await screen.findByTitle('Marina Alves · Agendado'));
    expect(await screen.findByRole('dialog', { name: 'Editar agendamento' })).toBeInTheDocument();
  });

  it('o domingo abre com agendamento ou bloqueio pontual, não com o que se repete ou cobre a semana toda', async () => {
    const shows = async (appointments: object[], blocks: object[]) => { await grid(appointments, blocks); const shown = days(); cleanup(); return shown; };
    expect(await shows([visit('a1', '20', '09:00', '10:00')], [])).toBe(WITH_SUNDAY);
    expect(await shows([], [sunday()])).toBe(WITH_SUNDAY);
    expect(await shows([], [sunday({ endsOn: '2026-12-21' })])).toBe(WITH_SUNDAY);
    expect(await shows([], [sunday({ weekdays: [0], endsOn: null })])).toBe(WEEK);
    expect(await shows([], [sunday({ startsOn: '2026-12-14', endsOn: '2027-01-10' })])).toBe(WEEK);
  });

  it('as horas vão até a hora cheia que cobre os agendamentos; bloqueio de dia inteiro não estica', async () => {
    await grid([visit('a1', '22', '06:30', '07:30'), visit('a2', '23', '22:00', '22:40')], [sunday()]);
    expect(hours()).toBe('06:00 22:00');
    expect(screen.getAllByTitle('Marina Alves · Agendado')).toHaveLength(2);
  });

  it('segue o filtro de profissional, nos dias e nas horas', async () => {
    const rui = { professionalUserId: 'u2', professionalName: 'Dr. Rui' };
    const { user } = await grid([visit('a1', '20', '22:00', '23:00', rui)]);
    expect([days(), hours()]).toEqual([WITH_SUNDAY, '07:00 22:00']);
    await user.selectOptions(await screen.findByLabelText('Mostrar agenda de'), 'u1');
    expect([days(), hours()]).toEqual([WEEK, '07:00 20:00']);
    await user.selectOptions(screen.getByLabelText('Mostrar agenda de'), 'u2');
    expect([days(), hours()]).toEqual([WITH_SUNDAY, '07:00 22:00']);
  });

  it('o que cruza a meia-noite aparece inteiro no dia em que começa e, no seguinte, o resto', async () => {
    const { calls } = await grid([visit('a1', '23', '23:00', '23:59', { endsAt: at('24', '01:30') })]);
    // A madrugada fica na mesma coluna, e não conta como mais um dia no título.
    expect(hours()).toBe('07:00 01:00');
    expect(document.querySelector('.fc-toolbar-title')).toHaveTextContent(/^21 – 26 de dez\. de 2026$/);
    expect(screen.getAllByTitle('Marina Alves · Agendado')).toHaveLength(1);
    press('timeGridDay'); press('next'); await settled();
    await waitFor(() => expect([days(), hours()]).toEqual(['24', '00:00 20:00']));
    expect(screen.getByTitle('Marina Alves · Agendado')).toBeInTheDocument();
    // Pede desde a véspera: a API devolve pelo horário em que o agendamento começa.
    expect(calls.some(({ url }) => url.startsWith('/api/appointments?from=2026-12-23'))).toBe(true);
  });

  it('a visão Dia passa por sábado e domingo, e abre na segunda depois de avançar a semana', async () => {
    await grid([]);
    press('timeGridDay');
    const seen = [days()];
    for (let index = 0; index < 5; index++) { press('next'); seen.push(days()); }
    expect(seen).toEqual(['23', '24', '25', '26', '27', '28']);
    press('timeGridWeek'); press('next'); await settled(); press('timeGridDay');
    await waitFor(() => expect(days()).toBe('04'));
  });

  it('num domingo, abre mostrando hoje', async () => {
    vi.setSystemTime(new Date('2026-12-20T12:00:00Z'));
    await grid([]);
    expect(days()).toBe(WITH_SUNDAY);
  });

  it('enquanto carrega, a grade não muda de tamanho', async () => {
    const session = open('reception', { 'GET /api/schedule-blocks': () => [], 'GET /api/appointments': () => /from=2026-12-(19|20)/.test(session.calls.at(-1)!.url) ? [visit('a1', '20', '22:00', '23:00')] : [] });
    await waitFor(() => expect([days(), hours()]).toEqual([WITH_SUNDAY, '07:00 22:00']));
    press('next');
    expect(await screen.findByText('Carregando a agenda…')).toBeInTheDocument();
    expect([days(), hours()]).toEqual(['27 28 29 30 31 01 02', '07:00 22:00']);
    await waitFor(() => expect([days(), hours()]).toEqual(['28 29 30 31 01 02', '07:00 20:00']));
  });

  it('marca no domingo mesmo sem ele aberto na grade', async () => {
    const { user, called } = open('reception', { 'POST /api/appointments': () => ({ id: 'a2' }) }, '/');
    await user.click(await screen.findByRole('button', { name: 'Novo agendamento' }));
    const dialog = await screen.findByRole('dialog', { name: 'Novo agendamento' });
    await user.click(within(dialog).getByRole('combobox', { name: 'Paciente' }));
    await user.click(await screen.findByRole('option', { name: 'Marina Alves' }));
    await user.click(within(dialog).getByRole('button', { name: /^Data/ }));
    await user.click(await screen.findByRole('button', { name: /27 de dezembro/ }));
    await pickTime(user, dialog, 'Início', '22');
    await pickTime(user, dialog, 'Fim', '23');
    await user.click(within(dialog).getByRole('checkbox', { name: /Peeling/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Agendar' }));
    await waitFor(() => expect(called('POST', '/api/appointments')[0]?.body).toMatchObject({ startsAt: at('27', '22:00'), endsAt: at('27', '23:00') }));
  });
});

describe('pagamento ligado ao agendamento', () => {
  type Paid = { id: string; amountCents: number };
  const entry = ({ id, amountCents }: Paid) => ({ id, followupId: 'f1', amountCents, method: 'pix', receivedAt: '2026-12-23T12:00:00Z' });
  const followup = (paid: Paid[]) => ({ id: 'f1', patientId: 'p1', offerType: 'plan', offerName: 'Plano Pele', status: 'active', priceCents: 10000, payments: paid.map(entry), contracts: [], anamneses: [], items: [{ id: 'fi1', procedureId: 'pr1', procedureName: 'Peeling', sessionsTotal: 2, sessionsPerformed: 0 }] });
  const planned = { ...appointment, items: [{ ...appointment.items[0], followupId: 'f1', followupItemId: 'fi1' }] };
  /** Uma API de mentira que guarda os pagamentos, como a de verdade: recarregar a página é abrir de novo com o mesmo `state`. */
  function visit(state: { paid: Paid[]; confirmFails?: boolean; listFails?: boolean }, role: ClinicRole = 'admin') {
    return open(role, {
      'GET /api/appointments': () => state.listFails ? reply(400, { error: 'Falhou ao ler a agenda.' }) : [{ ...planned, payments: state.paid.map(entry) }],
      'GET /api/followups': () => [followup(state.paid)],
      'POST /api/payments': (body) => { const { amountCents } = body as Paid, id = `pg${state.paid.length + 1}`; state.paid.push({ id, amountCents }); return { id }; },
      'POST /api/appointments/a1/confirm': () => state.confirmFails ? reply(500, { error: 'Falhou ao confirmar.' }) : planned,
    });
  }
  async function openDialog(user: ReturnType<typeof userEvent.setup>) {
    await user.click(await screen.findByTitle('Marina Alves · Agendado'));
    return screen.findByRole('dialog', { name: 'Editar agendamento' });
  }
  async function pay(user: ReturnType<typeof userEvent.setup>, dialog: HTMLElement, start: string, amount: string) {
    await user.click(await within(dialog).findByRole('button', { name: start }));
    await user.type(within(dialog).getByLabelText('Valor recebido do plano'), amount);
    await user.click(within(dialog).getByRole('button', { name: 'Registrar e confirmar atendimento' }));
  }
  const entered = async (dialog: HTMLElement, amount: RegExp) => expect((await within(dialog).findByText(new RegExp(`^${amount.source} já entrou neste atendimento\\.$`))).closest('p')).toHaveTextContent(/Falta só confirmar/);
  async function confirm(user: ReturnType<typeof userEvent.setup>, dialog: HTMLElement) {
    expect(within(dialog).queryByLabelText('Valor recebido do plano')).not.toBeInTheDocument();
    const button = within(dialog).getByRole('button', { name: 'Confirmar atendimento' });
    await waitFor(() => expect(button).toBeEnabled());
    await user.click(button);
  }

  it('manda o agendamento; se a confirmação falhar, tentar de novo só confirma', async () => {
    const state = { paid: [] as Paid[], confirmFails: true };
    const { user, called } = visit(state);
    const dialog = await openDialog(user);
    await pay(user, dialog, 'Continuar para pagamento', '50');
    await waitFor(() => expect(called('POST', '/api/appointments/a1/confirm')).toHaveLength(1));
    expect(called('POST', '/api/payments')[0]?.body).toMatchObject({ followupId: 'f1', amountCents: 5000, appointmentId: 'a1' });
    await entered(dialog, /R\$\s50,00/);
    state.confirmFails = false;
    await confirm(user, dialog);
    await waitFor(() => expect(called('POST', '/api/appointments/a1/confirm')).toHaveLength(2));
    expect(called('POST', '/api/payments')).toHaveLength(1);
  });

  it('depois de recarregar a página, diz quanto entrou e não oferece cobrar como se nada houvesse', async () => {
    const { user, called } = visit({ paid: [{ id: 'pg1', amountCents: 5000 }] });
    const dialog = await openDialog(user);
    await entered(dialog, /R\$\s50,00/);
    expect(dialog).toHaveTextContent(/Ainda há R\$\s50,00 a receber de Plano Pele/);
    expect(within(dialog).queryByRole('button', { name: 'Continuar para pagamento' })).not.toBeInTheDocument();
    await confirm(user, dialog);
    await waitFor(() => expect(called('POST', '/api/appointments/a1/confirm')).toHaveLength(1));
    expect(called('POST', '/api/payments')).toHaveLength(0);
  });

  it('o complemento entra por escolha, e o total soma cada pagamento uma vez', async () => {
    const state = { paid: [{ id: 'pg1', amountCents: 5000 }], confirmFails: true };
    const { user, called } = visit(state);
    const dialog = await openDialog(user);
    await pay(user, dialog, 'Receber complemento', '30');
    await waitFor(() => expect(called('POST', '/api/payments').map(({ body }) => body)).toEqual([expect.objectContaining({ amountCents: 3000, appointmentId: 'a1' })]));
    await entered(dialog, /R\$\s80,00/);
    expect(dialog).toHaveTextContent(/Ainda há R\$\s20,00 a receber/);
  });

  it('pagamento excluído deixa de contar', async () => {
    const state = { paid: [{ id: 'pg1', amountCents: 5000 }] };
    const first = visit(state);
    await entered(await openDialog(first.user), /R\$\s50,00/);
    cleanup();
    state.paid = [];
    const { user } = visit(state);
    const dialog = await openDialog(user);
    expect(await within(dialog).findByRole('button', { name: 'Continuar para pagamento' })).toBeInTheDocument();
    expect(dialog).not.toHaveTextContent('já entrou neste atendimento');
  });

  it('se a agenda não puder ser relida depois do pagamento, a tela ainda sabe que ele entrou', async () => {
    const state = { paid: [] as Paid[], confirmFails: true, listFails: false };
    const { user, called } = visit(state);
    const dialog = await openDialog(user);
    await user.click(await within(dialog).findByRole('button', { name: 'Continuar para pagamento' }));
    state.listFails = true;
    await user.type(within(dialog).getByLabelText('Valor recebido do plano'), '50');
    await user.click(within(dialog).getByRole('button', { name: 'Registrar e confirmar atendimento' }));
    await waitFor(() => expect(called('POST', '/api/payments')).toHaveLength(1));
    await entered(dialog, /R\$\s50,00/);
    await user.click(within(dialog).getByRole('button', { name: 'Cancelar' }));
    await entered(await openDialog(user), /R\$\s50,00/);
  });

  it('a recepção vê o que entrou, sem confirmar', async () => {
    const { user } = visit({ paid: [{ id: 'pg1', amountCents: 5000 }] }, 'reception');
    const dialog = await openDialog(user);
    expect((await within(dialog).findByText(/R\$\s50,00/)).closest('p')).toHaveTextContent(/^R\$\s50,00 já entrou neste atendimento\.$/);
    expect(within(dialog).queryByRole('button', { name: /Confirmar atendimento|complemento/ })).not.toBeInTheDocument();
  });
});

describe('agendamento que cruza a meia-noite', () => {
  const late = { ...appointment, startsAt: '2026-12-24T01:00:00.000Z', endsAt: '2026-12-24T02:00:00.000Z' };
  it('ao editar, o fim antes do início vira o dia seguinte, com aviso', async () => {
    const { user, called } = open('reception', { 'GET /api/appointments': () => [late], 'PATCH /api/appointments/a1': () => late });
    await user.click(await screen.findByTitle('Marina Alves · Agendado'));
    const dialog = await screen.findByRole('dialog', { name: 'Editar agendamento' });
    expect(dialog).not.toHaveTextContent('Termina no dia seguinte');
    await pickTime(user, dialog, 'Fim', '00');
    expect(dialog).toHaveTextContent('Termina no dia seguinte, 24/12/2026.');
    await user.click(within(dialog).getByRole('button', { name: 'Salvar alterações' }));
    await waitFor(() => expect(called('PATCH', '/api/appointments/a1')[0]?.body).toMatchObject({ startsAt: '2026-12-24T01:00:00.000Z', endsAt: '2026-12-24T03:00:00.000Z' }));
  });

  it('um fim que daria mais de 12 horas continua recusado', async () => {
    const { user, called } = open('reception', { 'GET /api/appointments': () => [appointment] });
    await user.click(await screen.findByTitle('Marina Alves · Agendado'));
    const dialog = await screen.findByRole('dialog', { name: 'Editar agendamento' });
    await pickTime(user, dialog, 'Fim', '13');
    expect(dialog).not.toHaveTextContent('Termina no dia seguinte');
    await user.click(within(dialog).getByRole('button', { name: 'Salvar alterações' }));
    expect(await screen.findByText('O horário final deve ser depois do início.')).toBeInTheDocument();
    expect(called('PATCH', '/api/appointments/a1')).toHaveLength(0);
  });

  it('ao criar, conta o tempo até o dia seguinte e agenda', async () => {
    const { user, called } = open('reception', { 'POST /api/appointments': () => ({ id: 'a2' }) }, '/');
    await user.click(await screen.findByRole('button', { name: 'Novo agendamento' }));
    const dialog = await screen.findByRole('dialog', { name: 'Novo agendamento' });
    await user.click(within(dialog).getByRole('combobox', { name: 'Paciente' }));
    await user.click(await screen.findByRole('option', { name: 'Marina Alves' }));
    await user.click(within(dialog).getByRole('button', { name: /^Data/ }));
    await user.click(await screen.findByRole('button', { name: /24 de dezembro/ }));
    await pickTime(user, dialog, 'Início', '23');
    await pickTime(user, dialog, 'Fim', '00');
    expect(dialog).toHaveTextContent('Termina no dia seguinte, 25/12/2026.');
    expect(dialog).toHaveTextContent('0 de 60 min usados');
    await user.click(within(dialog).getByRole('checkbox', { name: /Peeling/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Agendar' }));
    await waitFor(() => expect(called('POST', '/api/appointments')[0]?.body).toMatchObject({ startsAt: '2026-12-25T02:00:00.000Z', endsAt: '2026-12-25T03:00:00.000Z' }));
  });
});

describe('encaixe', () => {
  it('ao criar, mostra o motivo e reenvia o mesmo agendamento como encaixe', async () => {
    const { user, called } = open('reception', { 'POST /api/appointments': (body) => encaixe(body) ? { id: 'a2' } : blocked }, '/');
    await user.click(await screen.findByRole('button', { name: 'Novo agendamento' }));
    const dialog = await screen.findByRole('dialog', { name: 'Novo agendamento' });
    await user.click(within(dialog).getByRole('combobox', { name: 'Paciente' }));
    await user.click(await screen.findByRole('option', { name: 'Marina Alves' }));
    await user.click(within(dialog).getByRole('button', { name: /^Data/ }));
    await user.click(await screen.findByRole('button', { name: /24 de dezembro/ }));
    await pickTime(user, dialog, 'Início', '12');
    await pickTime(user, dialog, 'Fim', '13');
    await user.click(within(dialog).getByRole('checkbox', { name: /Peeling/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Agendar' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Este horário está bloqueado: Almoço. Nada foi salvo.');
    // O digitado continua, e o motivo não se repete num aviso solto.
    expect(within(dialog).getByRole('checkbox', { name: /Peeling/ })).toBeChecked();
    expect(screen.getAllByText(/Este horário está bloqueado/)).toHaveLength(1);
    await user.click(within(dialog).getByRole('button', { name: 'Marcar como encaixe' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    const [first, second] = called('POST', '/api/appointments').map(({ body }) => body as Record<string, unknown>);
    expect(first).toMatchObject({ patientId: 'p1', items: [{ procedureId: 'pr1', quantity: 1 }] });
    expect(first).not.toHaveProperty('fitIn');
    expect(second).toEqual({ ...first, fitIn: true });
  });

  it('ao remarcar, mudar o horário tira o aviso; encaixar reenvia o que foi recusado', async () => {
    const { user, called } = open('reception', { 'PATCH /api/appointments/a1': (body) => encaixe(body) ? appointment : overlap });
    await user.click(await screen.findByTitle('Marina Alves · Agendado'));
    const dialog = await screen.findByRole('dialog', { name: 'Editar agendamento' });
    await user.click(within(dialog).getByRole('button', { name: 'Salvar alterações' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Já há outro agendamento neste horário, das 14:00 às 15:00.');
    await pickTime(user, dialog, 'Fim', '16');
    await waitFor(() => expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument());
    await user.click(within(dialog).getByRole('button', { name: 'Salvar alterações' }));
    await user.click(await within(dialog).findByRole('button', { name: 'Marcar como encaixe' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    const bodies = called('PATCH', '/api/appointments/a1').map(({ body }) => body as Record<string, unknown>);
    expect(bodies).toHaveLength(3);
    expect(bodies[2]).toEqual({ ...bodies[1], fitIn: true });
    expect(bodies[1]).not.toHaveProperty('fitIn');
  });

  it('a troca de profissional antes de confirmar não trava, nem cobra antes de resolver o horário', async () => {
    const followup = { id: 'f1', patientId: 'p1', offerType: 'plan', offerName: 'Plano Pele', status: 'active', priceCents: 10000, payments: [], contracts: [], anamneses: [], items: [{ id: 'fi1', procedureId: 'pr1', procedureName: 'Peeling', sessionsTotal: 2, sessionsPerformed: 0 }] };
    const withFollowup = { ...appointment, items: [{ ...appointment.items[0], followupId: 'f1', followupItemId: 'fi1' }] };
    const { user, called, calls } = open('admin', {
      'GET /api/appointments': () => [withFollowup], 'GET /api/followups': () => [followup],
      'PATCH /api/appointments/a1': (body) => encaixe(body) ? withFollowup : overlap,
      'POST /api/payments': () => ({ id: 'pg1' }), 'POST /api/appointments/a1/confirm': () => withFollowup,
    });
    await user.click(await screen.findByTitle('Marina Alves · Agendado'));
    const dialog = await screen.findByRole('dialog', { name: 'Editar agendamento' });
    await user.click(within(dialog).getByRole('combobox', { name: /Quem atende/ }));
    await user.click(await screen.findByRole('option', { name: /Dr\. Rui/ }));
    await user.click(await within(dialog).findByRole('button', { name: 'Continuar para pagamento' }));
    await user.type(within(dialog).getByLabelText('Valor recebido do plano'), '50');
    await user.click(within(dialog).getByRole('button', { name: 'Registrar e confirmar atendimento' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(/Já há outro agendamento/);
    expect(called('POST', '/api/payments')).toHaveLength(0);
    expect(called('POST', '/api/appointments/a1/confirm')).toHaveLength(0);
    expect(within(dialog).getByLabelText('Valor recebido do plano')).toHaveValue('50');
    await user.click(within(dialog).getByRole('button', { name: /Marcar como encaixe/ }));
    await waitFor(() => expect(called('POST', '/api/appointments/a1/confirm')).toHaveLength(1));
    expect(calls.filter(({ method }) => method !== 'GET').map(({ method, url }) => `${method} ${url}`)).toEqual(['PATCH /api/appointments/a1', 'PATCH /api/appointments/a1', 'POST /api/payments', 'POST /api/appointments/a1/confirm']);
    expect(called('PATCH', '/api/appointments/a1')[1]?.body).toEqual({ professionalUserId: 'u2', fitIn: true });
  });

  it('o selo aparece na agenda e no agendamento aberto', async () => {
    const { user } = open('reception', { 'GET /api/appointments': () => [{ ...appointment, fitIn: true }] });
    const event = await screen.findByTitle('Marina Alves · Agendado · Encaixe');
    expect(event).toHaveTextContent('Encaixe');
    await user.click(event);
    expect(within(await screen.findByRole('dialog')).getByRole('group', { name: 'Situação do agendamento' })).toHaveTextContent('Encaixe');
  });

  it('o selo aparece na recepção e no painel do dia', async () => {
    const row = { id: 'a1', patient: { id: 'p1', name: 'Marina Alves' }, startsAt: appointment.startsAt, professional: null, status: 'planned', arrivedAt: null };
    open('reception', { 'GET /api/reception/today': () => ({ date: '2026-12-23', appointments: [{ ...row, fitIn: true }, { ...row, id: 'a2', patient: { id: 'p2', name: 'Rui Paz' }, fitIn: false }] }) }, '/recepcao');
    expect((await screen.findByRole('link', { name: 'Marina Alves' })).closest('li')).toHaveTextContent('Encaixe');
    expect(screen.getByRole('link', { name: 'Rui Paz' }).closest('li')).not.toHaveTextContent('Encaixe');
    cleanup();
    const item = { appointmentId: 'a1', startsAt: appointment.startsAt, endsAt: appointment.endsAt, time: '14:00', patient: { id: 'p1', name: 'Marina Alves' }, professional: null, procedures: [], status: 'planned', patientConfirmedAt: null, fitIn: true };
    open('reception', { 'GET /api/dashboard/today': () => ({ date: '2026-12-23', timeZone: 'America/Sao_Paulo', agenda: [item], todo: [], unavailable: [] }) }, '/');
    expect((await screen.findByRole('link', { name: 'Marina Alves' })).closest('li')).toHaveTextContent('Encaixe');
  });
});
