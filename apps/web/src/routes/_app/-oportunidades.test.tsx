import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderAt, reply, stubSession, type Routes } from '@/test-session';
import { subscriptionFor } from '@/test-subscription';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const STAGES = ['new', 'contacted', 'evaluation_scheduled', 'quote', 'won', 'lost'];
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
const card = (id: string, name: string, stage: string, extra: Record<string, unknown> = {}) => ({
  id, name, stage, origin: 'manual', interest: null, procedureId: null, procedureName: null, valueCents: null, patientId: null, lostReason: null, lastMovedAt: daysAgo(0), createdAt: daysAgo(9), ...extra,
});
const bia = card('o1', 'Bia Moreira', 'new', { valueCents: 90_000, interest: 'Peeling', origin: 'site' });
const caio = card('o2', 'Caio Reis', 'new', { valueCents: 10_000 });
const vera = card('o3', 'Vera Castro', 'quote', { procedureName: 'Toxina botulínica', lastMovedAt: daysAgo(5) });
const boardOf = (...cards: Array<ReturnType<typeof card>>) => ({
  closedDays: 30,
  columns: STAGES.map((stage) => { const opportunities = cards.filter((item) => item.stage === stage); return { stage, count: opportunities.length, valueCents: opportunities.reduce((total, item) => total + Number(item.valueCents ?? 0), 0), opportunities }; }),
});
const details = (item: ReturnType<typeof card>, extra: Record<string, unknown> = {}) => ({
  ...item, phone: '85988880001', notes: null, lostNote: null, patient: null, createdBy: null,
  events: [{ id: 'e1', type: 'created', fromStage: null, toStage: 'new', createdAt: daysAgo(9), actor: null }], ...extra,
});
const start = (routes: Routes = {}, role: 'admin' | 'reception' = 'reception') => {
  const session = stubSession(role, { 'GET /api/crm/opportunities': () => boardOf(bia, caio, vera), 'GET /api/crm/opportunities/o1': () => details(bia), ...routes });
  renderAt('/oportunidades');
  return session;
};
const column = async (name: RegExp) => within(await screen.findByRole('region', { name }));
const move = async (user: ReturnType<typeof userEvent.setup>, name: string, item: string) => {
  await user.click(await screen.findByRole('button', { name: `Mover ${name}` }));
  await user.click(await screen.findByRole('menuitem', { name: item }));
};

describe('quadro de oportunidades', () => {
  it('mostra contagem, soma e o orçamento parado, e busca no navegador', async () => {
    const { called } = start();
    const user = userEvent.setup();
    const novo = await column(/^Novo 2/);
    expect(novo.getByText(/1\.000,00/)).toBeInTheDocument();
    expect(novo.getByText('Peeling')).toBeInTheDocument();
    expect((await column(/^Orçamento/)).getByText(/parado/)).toHaveTextContent('parado há 5 dias');
    expect((await column(/^Fechado/)).getByRole('combobox')).toHaveDisplayValue('Últimos 30 dias');
    await user.type(screen.getByLabelText('Buscar oportunidade por nome'), 'bia');
    expect(await column(/^Novo 1 de 2/)).toBeTruthy();
    expect(screen.queryByText('Caio Reis')).not.toBeInTheDocument();
    expect(called('GET', '/api/crm/opportunities')).toHaveLength(1);
  });

  it('move pelo menu na hora, devolve quando a API recusa e diz por quê', async () => {
    const { called } = start({ 'POST /api/crm/opportunities/o1/move': () => reply(500, { error: 'Ocorreu um erro inesperado.' }) });
    const user = userEvent.setup();
    await move(user, 'Bia Moreira', 'Orçamento');
    expect(await screen.findByText('Bia Moreira voltou para Novo. Ocorreu um erro inesperado.')).toBeInTheDocument();
    expect(called('POST', '/api/crm/opportunities/o1/move')[0]!.body).toEqual({ stage: 'quote', beforeId: null });
    expect((await column(/^Novo 2/)).getAllByRole('link').map((link) => link.textContent)).toEqual(['Bia Moreira', 'Caio Reis']);
  });

  it('desce na coluna e avisa quando o vizinho tinha saído do lugar', async () => {
    const { called } = start({ 'POST /api/crm/opportunities/o1/move': () => ({ placement: 'end_fallback', opportunity: bia }) });
    const user = userEvent.setup();
    await move(user, 'Bia Moreira', 'Descer na coluna');
    expect(await screen.findByText('Bia Moreira foi para o fim de Novo.')).toBeInTheDocument();
    expect(called('POST', '/api/crm/opportunities/o1/move')[0]!.body).toEqual({ stage: 'new', beforeId: null });
    await waitFor(() => expect(called('GET', '/api/crm/opportunities')).toHaveLength(2));
  });

  it('arrasta até antes de outro cartão; soltar no mesmo lugar não grava', async () => {
    const { called } = start({ 'POST /api/crm/opportunities/o2/move': () => ({ placement: 'before', opportunity: caio }) });
    const dragged = (await screen.findByRole('link', { name: 'Caio Reis' })).closest('li')!, target = screen.getByRole('link', { name: 'Vera Castro' }).closest('li')!;
    vi.spyOn(target, 'getBoundingClientRect').mockReturnValue({ top: 100, height: 80 } as DOMRect);
    const dataTransfer = { setData() {}, effectAllowed: '', dropEffect: '' };
    fireEvent.dragStart(dragged, { dataTransfer });
    fireEvent.drop(dragged.closest('section')!, { dataTransfer, clientY: 900 });
    expect(called('POST', '/api/crm/opportunities/o2/move')).toHaveLength(0);
    fireEvent.dragStart(dragged, { dataTransfer });
    const over = new MouseEvent('dragover', { bubbles: true, cancelable: true, clientY: 110 });
    Object.defineProperty(over, 'dataTransfer', { value: dataTransfer });
    fireEvent(target, over);
    await waitFor(() => expect(target).toHaveAttribute('data-drop-before'));
    const drop = new MouseEvent('drop', { bubbles: true, cancelable: true, clientY: 110 });
    Object.defineProperty(drop, 'dataTransfer', { value: dataTransfer });
    fireEvent(target, drop);
    await waitFor(() => expect(called('POST', '/api/crm/opportunities/o2/move')[0]?.body).toEqual({ stage: 'quote', beforeId: 'o3' }));
    expect(await screen.findByText('Caio Reis foi de Novo para Orçamento.')).toBeInTheDocument();
  });

  it('se o movimento para Perdido falhar, o motivo e a observação continuam no diálogo', async () => {
    let attempts = 0;
    const { called } = start({ 'POST /api/crm/opportunities/o1/move': () => { if (++attempts === 1) throw new TypeError('Failed to fetch'); return { placement: 'end', opportunity: { ...bia, stage: 'lost', lostReason: 'timing' } }; } });
    const user = userEvent.setup();
    await move(user, 'Bia Moreira', 'Perdido');
    const dialog = within(await screen.findByRole('dialog'));
    await user.click(dialog.getByRole('radio', { name: 'Momento inadequado' }));
    await user.type(dialog.getByLabelText('Observação (opcional)'), 'Volta em março');
    await user.click(dialog.getByRole('button', { name: 'Mover para Perdido' }));
    expect(await dialog.findByRole('alert')).toHaveTextContent('Sem conexão com o servidor');
    expect(dialog.getByLabelText('Observação (opcional)')).toHaveValue('Volta em março');
    expect(dialog.getByRole('radio', { name: 'Momento inadequado' })).toBeChecked();
    await user.click(dialog.getByRole('button', { name: 'Mover para Perdido' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(called('POST', '/api/crm/opportunities/o1/move')[1]!.body).toEqual({ stage: 'lost', beforeId: null, lostReason: 'timing', lostNote: 'Volta em março' });
  });

  it('Perdido pede o motivo antes de gravar, e cancelar devolve o cartão', async () => {
    const { called } = start({ 'POST /api/crm/opportunities/o1/move': () => ({ placement: 'end', opportunity: { ...bia, stage: 'lost', lostReason: 'timing' } }) });
    const user = userEvent.setup();
    await move(user, 'Bia Moreira', 'Perdido');
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancelar' }));
    expect((await column(/^Novo 2/)).getByText('Bia Moreira')).toBeInTheDocument();
    expect(called('POST', '/api/crm/opportunities/o1/move')).toHaveLength(0);
    await move(user, 'Bia Moreira', 'Perdido');
    const dialog = within(await screen.findByRole('dialog', { name: 'Por que Bia Moreira não fechou?' }));
    await user.click(dialog.getByRole('button', { name: 'Mover para Perdido' }));
    expect(dialog.getByRole('alert')).toHaveTextContent('Escolha o motivo.');
    await user.click(dialog.getByLabelText('Momento inadequado'));
    await user.type(dialog.getByLabelText('Observação (opcional)'), 'Volta em março');
    await user.click(dialog.getByRole('button', { name: 'Mover para Perdido' }));
    await waitFor(() => expect(called('POST', '/api/crm/opportunities/o1/move')[0]?.body).toEqual({ stage: 'lost', beforeId: null, lostReason: 'timing', lostNote: 'Volta em março' }));
  });

  it('vazio orienta o primeiro uso; erro permite tentar de novo', async () => {
    start({ 'GET /api/crm/opportunities': () => boardOf() });
    expect(await screen.findByRole('heading', { name: 'O quadro está vazio' })).toBeInTheDocument();
    cleanup();
    start({ 'GET /api/crm/opportunities': () => reply(500, { error: 'Ocorreu um erro inesperado.' }) });
    expect(await screen.findByRole('button', { name: 'Tentar novamente' })).toBeInTheDocument();
  });
});

describe('cadastro e detalhe', () => {
  it('escolher um paciente preenche nome e telefone, e o valor vai em centavos', async () => {
    const { called } = start({ 'GET /api/patients': () => [{ id: 'p1', fullName: 'Marina Alves', phone: '11999990000' }], 'POST /api/crm/opportunities': () => details(card('o9', 'Marina Alves', 'new')) });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Nova oportunidade' }));
    const dialog = within(await screen.findByRole('dialog'));
    await user.type(dialog.getByLabelText('Nome'), 'mari');
    await user.click(await dialog.findByRole('button', { name: /Marina Alves/ }));
    expect(dialog.getByLabelText('Nome')).toHaveValue('Marina Alves');
    await user.type(dialog.getByLabelText('Valor estimado (R$)'), 'mil');
    await user.click(dialog.getByRole('button', { name: 'Criar oportunidade' }));
    expect(dialog.getByLabelText('Valor estimado (R$)')).toHaveAccessibleDescription('Escreva o valor em reais, como 350,00.');
    await user.clear(dialog.getByLabelText('Valor estimado (R$)'));
    await user.type(dialog.getByLabelText('Valor estimado (R$)'), '1.234,50');
    await user.click(dialog.getByRole('button', { name: 'Criar oportunidade' }));
    await waitFor(() => expect(called('POST', '/api/crm/opportunities')[0]?.body).toMatchObject({ patientId: 'p1', name: 'Marina Alves', phone: '11999990000', valueCents: 123_450, origin: 'manual' }));
  });

  it('o detalhe mostra o histórico, atribui o cartão do site e avisa se foi excluído', async () => {
    const { called } = start({ 'GET /api/crm/opportunities/sumiu': () => reply(404, { error: 'Oportunidade não encontrada.' }) });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('link', { name: 'Bia Moreira' }));
    const panel = within(await screen.findByRole('dialog', { name: 'Bia Moreira' }));
    expect(await panel.findByText('Criada em Novo')).toHaveTextContent('Formulário do site');
    expect(panel.getByRole('link', { name: 'WhatsApp' })).toHaveAttribute('href', expect.stringContaining('wa.me/5585988880001'));
    expect(called('GET', '/api/patients')).toHaveLength(0);
    cleanup();
    stubSession('reception', { 'GET /api/crm/opportunities': () => boardOf(bia), 'GET /api/crm/opportunities/sumiu': () => reply(404, { error: 'Oportunidade não encontrada.' }) });
    renderAt('/oportunidades?oportunidade=sumiu');
    expect(await screen.findByText(/não está mais no quadro/)).toBeInTheDocument();
  });
});

describe('tornar paciente', () => {
  const CONVERT = 'POST /api/crm/opportunities/o1/convert';
  const choice = (...candidates: unknown[]) => reply(409, { code: 'CRM_PATIENT_CHOICE_REQUIRED', error: 'Escolha.', candidates });
  const open = async () => {
    const user = userEvent.setup();
    await user.click(await screen.findByRole('link', { name: 'Bia Moreira' }));
    await user.click(await screen.findByRole('button', { name: 'Tornar paciente' }));
    const dialog = await screen.findByRole('dialog', { name: 'Tornar Bia Moreira paciente' });
    expect(within(dialog).getByRole('note')).toHaveTextContent('não pode ser desfeito');
    await user.click(within(dialog).getByRole('button', { name: 'Tornar paciente' }));
    return user;
  };

  it.each([
    ['created', 'Bia Moreira agora é paciente'], ['linked', 'Vinculada a Bia Moreira'], ['already_linked', 'Já estava vinculada a Bia Moreira'],
  ])('%s termina com o link da ficha', async (outcome, title) => {
    const { called } = start({ [CONVERT]: () => ({ outcome, patient: { id: 'p1', fullName: 'Bia Moreira' } }) });
    await open();
    const done = within(await screen.findByRole('dialog', { name: title }));
    expect(done.getByRole('link', { name: 'Abrir a ficha' })).toHaveAttribute('href', '/pacientes/p1');
    expect(called('POST', '/api/crm/opportunities/o1/convert')[0]!.body).toEqual({ patient: { fullName: 'Bia Moreira', phone: '85988880001' } });
  });

  const fulana = { id: 'p7', fullName: 'Fulana Moreira', phone: '5585988880001' };
  it('nome diferente: pergunta de quem é o telefone e vincula só com a confirmação', async () => {
    const { called } = start({ 'GET /api/patients': () => [fulana], [CONVERT]: (body) => (body as { patientId?: string }).patientId ? { outcome: 'linked', patient: fulana } : choice(fulana) });
    const user = await open();
    const dialog = within(await screen.findByRole('dialog', { name: 'Este telefone é de Fulana Moreira. É a mesma pessoa?' }));
    await user.click(dialog.getByRole('button', { name: 'É a mesma pessoa' }));
    expect(await screen.findByRole('dialog', { name: 'Vinculada a Fulana Moreira' })).toBeInTheDocument();
    expect(called('POST', '/api/crm/opportunities/o1/convert')[1]!.body).toEqual({ patientId: 'p7' });
  });

  it('outra pessoa: cadastra sem o telefone repetido e, se o vínculo falhar, tenta de novo sem criar outro cadastro', async () => {
    let failures = 1;
    const { called } = start({
      'GET /api/patients': () => [fulana], 'POST /api/patients': () => ({ id: 'p8' }),
      [CONVERT]: (body) => !(body as { patientId?: string }).patientId ? choice(fulana) : failures-- > 0 ? reply(500, { error: 'Ocorreu um erro inesperado.' }) : { outcome: 'linked', patient: { id: 'p8', fullName: 'Bia Moreira' } },
    });
    const user = await open();
    await screen.findByRole('dialog', { name: /Este telefone é de Fulana/ });
    await user.click(screen.getByRole('button', { name: 'É outra pessoa' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Cadastrar outra pessoa' }));
    expect(dialog.getByLabelText('Telefone (opcional)')).toHaveValue('');
    await user.click(dialog.getByRole('button', { name: 'Cadastrar e vincular' }));
    expect(await dialog.findByRole('alert')).toHaveTextContent('O cadastro foi criado, mas ainda não está vinculado');
    await user.click(dialog.getByRole('button', { name: 'Tentar vincular de novo' }));
    expect(await screen.findByRole('dialog', { name: 'Bia Moreira agora é paciente' })).toBeInTheDocument();
    expect(called('POST', '/api/patients').map((call) => call.body)).toEqual([{ fullName: 'Bia Moreira' }]);
    expect(called('POST', '/api/crm/opportunities/o1/convert').at(-1)!.body).toEqual({ patientId: 'p8' });
  });

  it('vários candidatos exigem escolha; desativado só cria outro com confirmação', async () => {
    const { called } = start({ [CONVERT]: (body) => (body as { patientId?: string }).patientId ? { outcome: 'linked', patient: { id: 'p2', fullName: 'Bia M.' } } : choice(fulana, { id: 'p2', fullName: 'Bia M.' }) });
    const user = await open();
    const dialog = within(await screen.findByRole('dialog', { name: 'Qual destes pacientes é?' }));
    await user.click(dialog.getByRole('button', { name: 'Vincular a este paciente' }));
    expect(dialog.getByRole('alert')).toHaveTextContent('Escolha um paciente.');
    await user.click(dialog.getByLabelText('Bia M.'));
    await user.click(dialog.getByRole('button', { name: 'Vincular a este paciente' }));
    await waitFor(() => expect(called('POST', '/api/crm/opportunities/o1/convert')[1]?.body).toEqual({ patientId: 'p2' }));
    cleanup();
    const second = start({ [CONVERT]: (body) => (body as { createNew?: boolean }).createNew ? { outcome: 'created', patient: { id: 'p3', fullName: 'Bia Moreira' } } : reply(409, { code: 'CRM_PATIENT_INACTIVE_MATCH', error: 'Desativado.', candidates: [fulana] }) });
    const again = await open();
    await again.click(await screen.findByRole('button', { name: 'Criar cadastro novo' }));
    expect(await screen.findByRole('dialog', { name: 'Bia Moreira agora é paciente' })).toBeInTheDocument();
    expect(second.called('POST', '/api/crm/opportunities/o1/convert')[1]!.body).toMatchObject({ createNew: true, patient: { fullName: 'Bia Moreira' } });
  });
});

describe('acesso e plano', () => {
  it('sem o recurso, mostra o que é o quadro e não consulta a API', async () => {
    const { called } = start({ 'GET /api/saas/subscription': () => subscriptionFor('standard') }, 'admin');
    expect(await screen.findByText(/está disponível no Pró/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Conheça os planos' })).toBeInTheDocument();
    expect(screen.getByText('Exemplo de quadro, com nomes fictícios')).toBeInTheDocument();
    expect(called('GET', '/api/crm/opportunities')).toHaveLength(0);
  });

  it('o profissional não vê o item no menu nem abre a tela', async () => {
    const { called } = stubSession('professional');
    renderAt('/oportunidades');
    expect(await screen.findByRole('status', { name: 'Sem acesso' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Oportunidades' })).not.toBeInTheDocument();
    expect(called('GET', '/api/crm/opportunities')).toHaveLength(0);
  });
});
