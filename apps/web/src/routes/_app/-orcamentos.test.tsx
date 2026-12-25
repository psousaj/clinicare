import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { clinicToday, dayAfter } from '@/lib/finance';
import type { ClinicRole } from '@/lib/permissions';
import { renderAt, reply, stubSession, type Routes } from '@/test-session';
import { subscriptionFor } from '@/test-subscription';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const today = clinicToday(), validUntil = dayAfter(today, 15);
const procedures = [{ id: 'pr1', name: 'Peeling', priceCents: 20_000, baseSessions: 2 }, { id: 'pr2', name: 'Limpeza de pele', priceCents: 15_000 }, { id: 'pr3', name: 'Laser antigo', priceCents: 1, active: false }];
const combos = [{ id: 'c1', name: 'Combo Verão', priceCents: 90_000, promotionalPriceCents: 80_000, items: [{ procedureId: 'pr1', sessions: 4 }] }];
const team = [{ id: 'u1', name: 'Dra. Paula' }, { id: 'u2', name: 'Dr. Caio' }];
const quote = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'q1', number: 12, status: 'draft', expired: false, opportunityId: 'o1', patientId: 'p1', professional: { userId: 'u1', name: 'Dra. Paula' },
  offer: { kind: 'procedures', id: null, planVersionId: null, name: 'Peeling', items: [{ procedureId: 'pr1', name: 'Peeling', comboName: null, sessions: 2, unitPriceCents: 20_000, netCents: 36_000 }] },
  subtotalCents: 40_000, discountCents: 4_000, discountBy: null, totalCents: 36_000, depositCents: 0, installments: { count: 1, firstDueOn: validUntil, items: [{ dueOn: validUntil, amountCents: 36_000 }] },
  validUntil, message: null, sentAt: null, acceptedAt: null, cancelledAt: null, acceptance: null, followupId: null, depositRecorded: false, createdBy: { userId: 'u1', name: 'Dra. Paula' }, createdAt: `${today}T12:00:00Z`, ...extra,
});
const sent = (extra = {}) => quote({ status: 'sent', sentAt: `${today}T12:00:00Z`, ...extra });
const accepted = (extra = {}) => sent({ status: 'accepted', acceptedAt: `${today}T15:00:00Z`, acceptance: { fullName: 'Bia Moreira Lima', consentVersion: 'v1' }, ...extra });
const LINK = 'https://clinica.example/orcamento/abc123';

const opportunity = (extra: Record<string, unknown> = {}) => ({
  id: 'o1', name: 'Bia Moreira', stage: 'new', origin: 'manual', interest: null, procedureId: null, procedureName: null, valueCents: null, patientId: 'p1', lostReason: null, lastMovedAt: new Date().toISOString(), createdAt: new Date().toISOString(),
  phone: '85988880001', notes: null, lostNote: null, createdBy: null, patient: { id: 'p1', fullName: 'Bia Moreira', active: true }, events: [], ...extra,
});
const badge = ({ id, number, status, totalCents, expired }: Record<string, unknown>) => ({ id, number, status, totalCents, expired });
const boardOf = (card: ReturnType<typeof opportunity>) => ({ closedDays: 30, columns: ['new', 'contacted', 'evaluation_scheduled', 'quote', 'won', 'lost'].map((stage) => ({ stage, count: card.stage === stage ? 1 : 0, valueCents: 0, opportunities: card.stage === stage ? [card] : [] })) });

function open({ quotes = [] as unknown[], card = opportunity(), role = 'reception' as ClinicRole, path = '/oportunidades?oportunidade=o1', routes = {} as Routes } = {}) {
  const session = stubSession(role, {
    'GET /api/crm/opportunities': () => boardOf(card), 'GET /api/crm/opportunities/o1': () => card, 'GET /api/quotes': () => quotes, 'GET /api/procedures': () => procedures, 'GET /api/combos': () => combos, 'GET /api/professionals': () => team,
    'GET /api/patients': () => [{ id: 'p1', fullName: 'Bia Moreira', phone: '85988880001' }], 'GET /api/patients/p1': () => ({ id: 'p1', fullName: 'Bia Moreira', phone: '85988880001' }),
    'GET /api/patients/p1/history': () => ({ patient: { id: 'p1', fullName: 'Bia Moreira', phone: '85988880001' }, events: [], pending: [] }), ...routes,
  });
  return { ...session, user: userEvent.setup(), router: renderAt(path) };
}
const dialog = async (name: string | RegExp) => within(await screen.findByRole('dialog', { name }));
const more = async (user: ReturnType<typeof userEvent.setup>, item: string) => {
  await user.click(await screen.findByRole('button', { name: 'Mais opções do orçamento nº 12' }));
  await user.click(await screen.findByRole('menuitem', { name: item }));
};

describe('montar', () => {
  it('procedimentos, desconto em porcentagem e padrões prontos; a prévia e o link vêm em seguida', async () => {
    const { called, user } = open({ routes: { 'POST /api/quotes': () => reply(201, quote()), 'POST /api/quotes/q1/send': () => ({ url: LINK, validUntil, quote: sent() }) } });
    await user.click(await screen.findByRole('button', { name: 'Novo orçamento' }));
    const form = await dialog('Novo orçamento');
    const picker = await form.findByLabelText('Procedimento');
    expect(within(picker).queryByText(/Laser antigo/)).not.toBeInTheDocument();
    await user.selectOptions(picker, 'pr1');
    expect(form.getByLabelText('Sessões de Peeling')).toHaveValue(2);
    await user.type(form.getByLabelText('Desconto (opcional)'), '10%');
    expect(form.getByText('R$ 360,00')).toBeInTheDocument();
    // As condições têm padrão e ficam recolhidas.
    expect(form.getByRole('button', { name: /^Condições/ })).toHaveAttribute('aria-expanded', 'false');
    expect(form.getByLabelText('Quem atende')).toHaveValue('u1');
    await user.click(form.getByRole('button', { name: 'Salvar e ver prévia' }));

    const review = await dialog('Orçamento nº 12');
    expect(called('POST', '/api/quotes')[0]!.body).toEqual({
      opportunityId: 'o1', offer: { kind: 'procedures', items: [{ procedureId: 'pr1', sessions: 2 }] }, discountCents: 4_000, depositCents: 0,
      installments: { count: 1, firstDueOn: validUntil }, validUntil, professionalUserId: 'u1', message: null,
    });
    expect(within(review.getByRole('group', { name: 'Prévia do orçamento' })).getByText('− R$ 40,00')).toBeInTheDocument();
    expect(called('POST', '/api/quotes/q1/send')).toHaveLength(0);
    await user.click(review.getByRole('button', { name: 'Gerar link' }));

    const link = await dialog('Pronto para enviar');
    expect(link.getByLabelText('Link do orçamento')).toHaveValue(LINK);
    await waitFor(() => expect(link.getByRole('link', { name: 'Enviar por WhatsApp' })).toHaveAttribute('href', expect.stringContaining(encodeURIComponent(LINK))));
    const text = decodeURIComponent(link.getByRole('link', { name: 'Enviar por WhatsApp' }).getAttribute('href')!);
    expect(text).toContain('Olá, Bia! Aqui é da Clínica Essenza.');
    expect(text).toContain('R$ 360,00');
  });

  it('combo pela ficha, com entrada e parcelas', async () => {
    const { called, user } = open({ role: 'admin', path: '/pacientes/p1?aba=orcamentos', routes: { 'POST /api/quotes': () => reply(201, quote()) } });
    await user.click(await screen.findByRole('button', { name: 'Novo orçamento' }));
    const form = await dialog('Novo orçamento');
    await user.click(form.getByRole('button', { name: 'Combo' }));
    await user.selectOptions(await form.findByLabelText('Combo'), 'c1');
    await user.click(form.getByRole('button', { name: /^Condições/ }));
    await user.type(form.getByLabelText('Entrada (opcional)'), '200');
    await user.clear(form.getByLabelText('Parcelas'));
    await user.type(form.getByLabelText('Parcelas'), '3');
    fireEvent.change(form.getByLabelText('Primeira em'), { target: { value: dayAfter(today, 40) } });
    expect(form.getByRole('button', { name: /^Condições/ })).toHaveTextContent('Entrada de R$ 200,00 e 3 parcelas de R$ 200,00');
    await user.type(form.getByLabelText('Mensagem para o paciente (opcional)'), 'Foi um prazer te receber.');
    await user.click(form.getByRole('button', { name: 'Salvar e ver prévia' }));
    await waitFor(() => expect(called('POST', '/api/quotes')[0]?.body).toEqual({
      patientId: 'p1', offer: { kind: 'combo', comboId: 'c1' }, discountCents: 0, depositCents: 20_000, installments: { count: 3, firstDueOn: dayAfter(today, 40) }, validUntil, professionalUserId: 'u1', message: 'Foi um prazer te receber.',
    }));
  });

  it('entrada igual ao total dispensa parcelas', async () => {
    const { called, user } = open({ routes: { 'POST /api/quotes': () => reply(201, quote()) } });
    await user.click(await screen.findByRole('button', { name: 'Novo orçamento' }));
    const form = await dialog('Novo orçamento');
    await user.selectOptions(await form.findByLabelText('Procedimento'), 'pr2');
    await user.click(form.getByRole('button', { name: /^Condições/ }));
    await user.type(form.getByLabelText('Entrada (opcional)'), '100%');
    expect(form.queryByLabelText('Parcelas')).not.toBeInTheDocument();
    await user.selectOptions(form.getByLabelText('Quem atende'), 'u2');
    await user.click(form.getByRole('button', { name: 'Salvar e ver prévia' }));
    await waitFor(() => expect(called('POST', '/api/quotes')[0]?.body).toMatchObject({ depositCents: 15_000, installments: { count: 0, firstDueOn: null }, professionalUserId: 'u2' }));
  });

  it('a primeira parcela não vence antes da validade', async () => {
    const { called, user } = open();
    await user.click(await screen.findByRole('button', { name: 'Novo orçamento' }));
    const form = await dialog('Novo orçamento');
    await user.selectOptions(await form.findByLabelText('Procedimento'), 'pr1');
    await user.click(form.getByRole('button', { name: /^Condições/ }));
    // Sem ninguém mexer, a data acompanha a validade.
    fireEvent.change(form.getByLabelText('Orçamento vale até', { selector: 'input' }), { target: { value: dayAfter(today, 25) } });
    expect(form.getByLabelText('Pagar até')).toHaveValue(dayAfter(today, 25));
    expect(form.getByLabelText('Pagar até')).toHaveAttribute('min', dayAfter(today, 25));
    fireEvent.change(form.getByLabelText('Pagar até'), { target: { value: dayAfter(today, 24) } });
    await user.click(form.getByRole('button', { name: 'Salvar e ver prévia' }));
    expect(form.getByLabelText('Pagar até')).toHaveAccessibleDescription('Escolha o último dia da validade ou uma data depois dele.');
    expect(called('POST', '/api/quotes')).toHaveLength(0);
  });

  it('no rascunho com a data padrão, ela continua acompanhando a validade', async () => {
    const { user } = open({ quotes: [quote()], routes: { 'POST /api/quotes/q1/send': () => reply(409, { error: 'O catálogo mudou.', code: 'QUOTE_CATALOG_CHANGED' }) } });
    await user.click(await screen.findByRole('button', { name: 'Conferir e enviar' }));
    await user.click((await dialog('Orçamento nº 12')).getByRole('button', { name: 'Gerar link' }));
    const form = await dialog('Editar orçamento');
    await form.findByLabelText('Sessões de Peeling');
    await user.click(form.getByRole('button', { name: /^Condições/ }));
    fireEvent.change(form.getByLabelText('Orçamento vale até', { selector: 'input' }), { target: { value: dayAfter(today, 25) } });
    expect(form.getByLabelText('Pagar até')).toHaveValue(dayAfter(today, 25));
  });

  it('diz o que falta, abre as condições com erro e não envia', async () => {
    const { called, user } = open({ routes: { 'GET /api/professionals': () => [{ id: 'u8', name: 'Ana' }, { id: 'u9', name: 'Rui' }] } });
    await user.click(await screen.findByRole('button', { name: 'Novo orçamento' }));
    const form = await dialog('Novo orçamento');
    await form.findByLabelText('Quem atende');
    await user.click(form.getByRole('button', { name: 'Salvar e ver prévia' }));
    expect(form.getByLabelText('Procedimento')).toHaveAccessibleDescription('Escolha ao menos um procedimento.');
    await waitFor(() => expect(form.getByLabelText('Procedimento')).toHaveFocus());
    expect(form.getByLabelText('Quem atende')).toHaveAccessibleDescription('Escolha quem vai atender.');
    await user.selectOptions(form.getByLabelText('Procedimento'), 'pr1');
    await user.selectOptions(form.getByLabelText('Quem atende'), 'u8');
    fireEvent.change(form.getByLabelText('Sessões de Peeling'), { target: { value: '1' } });
    await user.type(form.getByLabelText('Desconto (opcional)'), 'muito');
    fireEvent.change(form.getByLabelText('Orçamento vale até', { selector: 'input' }), { target: { value: dayAfter(today, -1) } });
    await user.click(form.getByRole('button', { name: 'Salvar e ver prévia' }));
    expect(form.getByText('Peeling: informe pelo menos 2 sessões.')).toBeInTheDocument();
    expect(form.getByLabelText('Desconto (opcional)')).toHaveAccessibleDescription(/como 10%\..*Escreva em reais/);
    expect(form.getByRole('button', { name: /^Condições/ })).toHaveAttribute('aria-expanded', 'true');
    expect(called('POST', '/api/quotes')).toHaveLength(0);
  });
});

describe('enviar', () => {
  it('catálogo mudou: volta ao rascunho com os valores de agora', async () => {
    const { called, user } = open({ quotes: [quote()], routes: { 'POST /api/quotes/q1/send': () => reply(409, { error: 'O catálogo mudou.', code: 'QUOTE_CATALOG_CHANGED' }), 'PUT /api/quotes/q1': () => quote() } });
    await user.click(await screen.findByRole('button', { name: 'Conferir e enviar' }));
    await user.click((await dialog('Orçamento nº 12')).getByRole('button', { name: 'Gerar link' }));
    const form = await dialog('Editar orçamento');
    expect(form.getByText(/O catálogo mudou depois deste rascunho/)).toBeInTheDocument();
    expect(form.getByLabelText('Desconto (opcional)')).toHaveValue('40,00');
    await waitFor(() => expect(form.getByRole('button', { name: 'Salvar e ver prévia' })).toBeEnabled());
    await form.findByLabelText('Sessões de Peeling');
    await user.click(form.getByRole('button', { name: 'Salvar e ver prévia' }));
    await waitFor(() => expect(called('PUT', '/api/quotes/q1')[0]?.body).toMatchObject({ discountCents: 4_000 }));
    expect(called('PUT', '/api/quotes/q1')[0]!.body).not.toHaveProperty('opportunityId');
  });

  it('reenviar avisa que o link anterior deixa de abrir, e enviado não se edita', async () => {
    const { called, user } = open({ quotes: [sent()], routes: { 'POST /api/quotes/q1/send': () => ({ url: LINK, validUntil, quote: sent() }) } });
    await user.click(await screen.findByRole('button', { name: 'Mais opções do orçamento nº 12' }));
    expect((await screen.findAllByRole('menuitem')).map((item) => item.textContent?.trim())).toEqual(['Ver orçamento', 'Fazer outro igual', 'Cancelar orçamento']);
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Enviar de novo' }));
    const review = await dialog('Orçamento nº 12');
    expect(review.getByRole('note')).toHaveTextContent('o anterior deixa de abrir');
    expect(called('POST', '/api/quotes/q1/send')).toHaveLength(0);
    await user.click(review.getByRole('button', { name: 'Gerar link novo' }));
    expect(await screen.findByLabelText('Link do orçamento')).toHaveValue(LINK);
  });

  it('com outro já enviado, pede para cancelar o anterior antes', async () => {
    let previous = sent({ id: 'q0', number: 11 });
    const { called, user } = open({ routes: { 'GET /api/quotes': () => [quote(), previous], 'POST /api/quotes/q0/cancel': () => (previous = { ...previous, status: 'cancelled', cancelledAt: `${today}T12:00:00Z` }) } });
    await user.click(await screen.findByRole('button', { name: 'Conferir e enviar' }));
    const review = await dialog('Orçamento nº 12');
    const cancel = await review.findByRole('button', { name: 'Cancelar o nº 11' });
    expect(review.getByRole('button', { name: 'Gerar link' })).toBeDisabled();
    await user.click(cancel);
    await waitFor(() => expect(review.getByRole('button', { name: 'Gerar link' })).toBeEnabled());
    expect(called('POST', '/api/quotes/q0/cancel')).toHaveLength(1);
  });
});

describe('cancelar e refazer', () => {
  it('não cancela o que o paciente acabou de aceitar', async () => {
    let status = sent();
    const { called, user } = open({ routes: {
      'GET /api/quotes': () => [status],
      'POST /api/quotes/q1/cancel': () => reply(409, { error: 'O orçamento mudou de situação. Confira antes de cancelar.', code: 'QUOTE_STATUS_CHANGED' }),
    } });
    await more(user, 'Cancelar orçamento');
    status = accepted();
    await user.click((await dialog('Cancelar o orçamento nº 12?')).getByRole('button', { name: 'Cancelar orçamento' }));
    expect(await screen.findByText(/mudou de situação enquanto você olhava/)).toBeInTheDocument();
    expect(called('POST', '/api/quotes/q1/cancel').map((call) => call.body)).toEqual([{ expectedStatus: 'sent' }]);
  });

  it('vencido se renova com outra validade, em um orçamento novo', async () => {
    const past = dayAfter(today, -3);
    const { called, user } = open({ quotes: [sent({ expired: true, validUntil: past, installments: { count: 1, firstDueOn: past, items: [{ dueOn: past, amountCents: 36_000 }] } })], routes: { 'POST /api/quotes': () => reply(201, quote({ id: 'q2', number: 13 })) } });
    expect(await screen.findByText('Vencido')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Renovar' }));
    const form = await dialog('Novo orçamento');
    await form.findByLabelText('Sessões de Peeling');
    await user.click(form.getByRole('button', { name: 'Salvar e ver prévia' }));
    await waitFor(() => expect(called('POST', '/api/quotes')[0]?.body).toMatchObject({ opportunityId: 'o1', discountCents: 4_000, validUntil, installments: { count: 1, firstDueOn: validUntil } }));
  });
});

describe('aceito', () => {
  const deposit = { depositCents: 10_000, installments: { count: 1, firstDueOn: validUntil, items: [{ dueOn: validUntil, amountCents: 26_000 }] } };
  it('abre o acompanhamento com a entrada recebida e leva até ele', async () => {
    let row = accepted(deposit);
    const { called, user } = open({ card: opportunity({ stage: 'won' }), routes: { 'GET /api/quotes': () => [row], 'POST /api/quotes/q1/open': () => (row = { ...row, status: 'opened', followupId: 'f1' }) } });
    expect(await screen.findByText(/Bia Moreira Lima aceitou em/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Abrir acompanhamento' }));
    const form = await dialog('Abrir acompanhamento');
    expect(form.getByRole('radio', { name: /Ainda não/ })).toBeChecked();
    await user.click(form.getByRole('radio', { name: 'Sim, já recebemos' }));
    await user.selectOptions(form.getByLabelText('Forma'), 'cash');
    const past = dayAfter(today, -1);
    fireEvent.change(form.getByLabelText('Recebida em'), { target: { value: dayAfter(today, 1) } });
    await user.click(form.getByRole('button', { name: 'Abrir acompanhamento' }));
    expect(form.getByLabelText('Recebida em')).toHaveAccessibleDescription('Escolha hoje ou um dia que já passou.');
    fireEvent.change(form.getByLabelText('Recebida em'), { target: { value: past } });
    await user.click(form.getByRole('button', { name: 'Abrir acompanhamento' }));
    const done = await dialog('Acompanhamento aberto');
    expect(done.getByRole('link', { name: 'Ver acompanhamento' })).toHaveAttribute('href', '/pacientes/p1?aba=acompanhamentos');
    expect(called('POST', '/api/quotes/q1/open').map((call) => call.body)).toEqual([{ depositReceived: { method: 'cash', receivedAt: `${past}T15:00:00.000Z` } }]);
  });

  it('sem ser paciente, leva à conversão', async () => {
    const { user } = open({ card: opportunity({ patientId: null, patient: null }), quotes: [accepted({ patientId: null })] });
    const section = within(await screen.findByRole('region', { name: 'Orçamentos' }));
    expect(section.queryByRole('button', { name: 'Abrir acompanhamento' })).not.toBeInTheDocument();
    await user.click(await section.findByRole('button', { name: 'Tornar paciente' }));
    expect(await screen.findByRole('dialog', { name: 'Tornar Bia Moreira paciente' })).toBeInTheDocument();
  });

  it.each([
    ['QUOTE_OFFER_ALREADY_OPEN', 'já tem “Peeling” em andamento'], ['PROFESSIONAL_PROFILE_REQUIRED', 'Dra. Paula, que precisa completar o perfil'], ['QUOTE_NOT_ACCEPTED', 'Recusa da API.'],
  ])('%s explica o que fazer', async (code, text) => {
    const { user } = open({ quotes: [accepted()], routes: { 'POST /api/quotes/q1/open': () => reply(409, { error: 'Recusa da API.', code }) } });
    await user.click(await screen.findByRole('button', { name: 'Abrir acompanhamento' }));
    const form = await dialog('Abrir acompanhamento');
    expect(form.queryByRole('radio')).not.toBeInTheDocument();
    await user.click(form.getByRole('button', { name: 'Abrir acompanhamento' }));
    expect(await form.findByRole('alert')).toHaveTextContent(text);
  });

  it('o cartão do quadro mostra a situação', async () => {
    open({ card: opportunity({ stage: 'won', quote: badge(accepted()) }), path: '/oportunidades' });
    expect(await screen.findByText('Orçamento aceito')).toHaveAttribute('data-state', 'accepted');
  });
});

describe('quem pode', () => {
  it('sem o recurso, a lista continua legível e criar mostra o convite do plano', async () => {
    const { user, called } = open({ role: 'admin', path: '/pacientes/p1?aba=orcamentos', quotes: [sent()], routes: { 'GET /api/saas/subscription': () => subscriptionFor('standard') } });
    expect(await screen.findByText(/Enviado em/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Enviar de novo' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancelar orçamento' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Ver orçamento' }));
    await user.click((await dialog('Orçamento nº 12')).getByRole('button', { name: 'Fechar' }));
    await user.click(screen.getByRole('button', { name: 'Novo orçamento' }));
    expect((await dialog('Orçamento online')).getByRole('note')).toHaveTextContent('disponível no Pró');
    expect(called('POST', '/api/quotes')).toHaveLength(0);
  });

  it('o profissional não vê a aba nem consulta orçamentos', async () => {
    const { called, user } = open({ role: 'professional', path: '/pacientes/p1?aba=orcamentos' });
    expect(await screen.findByRole('tab', { name: 'Acompanhamentos' })).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: 'Orçamentos' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Mais ações' }));
    expect(await screen.findByRole('menuitem', { name: 'Editar paciente' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Novo orçamento' })).not.toBeInTheDocument();
    expect(called('GET', '/api/quotes')).toHaveLength(0);
  });
});
