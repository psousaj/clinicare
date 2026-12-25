import '@testing-library/jest-dom/vitest';
import { focusManager } from '@tanstack/react-query';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApplicationPoint } from '@/components/application-map/types';
import { renderAt, reply, stubSession, type Routes } from '@/test-session';
import { subscriptionFor } from '@/test-subscription';

afterEach(() => { cleanup(); focusManager.setFocused(undefined); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const MAP = '/api/attendances/a1/applications';
const uuid = (number: number) => `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`;
const point = (number: number, extra: Partial<ApplicationPoint> = {}): ApplicationPoint => ({ id: uuid(number), view: 'face_front', x: 5000, y: 3000, product: 'Toxina', quantity: '4', unit: 'U', ...extra });
const planReason = { code: 'SAAS_CAPABILITY_REQUIRED', message: 'Este recurso não está incluído no plano da clínica.' };

/** Servidor em memória com a mesma regra de versão da API. */
let server: { version: number; points: ApplicationPoint[]; readOnlyReason: { code: string; message: string } | null };
let failNextSave: (() => unknown) | undefined;
let previous: unknown, products: Array<{ id: string; name: string; unit: string; active: boolean }>;
const mapBody = () => ({ attendanceId: 'a1', version: server.version, points: server.points, totals: [], canEdit: !server.readOnlyReason, readOnlyReason: server.readOnlyReason });
const routes: Routes = {
  'GET /api/patients': () => [{ id: 'p1', fullName: 'Marina Alves' }],
  'GET /api/attendances/a1': () => ({ id: 'a1', patientId: 'p1', procedureName: 'Toxina botulínica', performedAt: '2026-12-20T15:00:00Z', photos: [] }),
  [`GET ${MAP}`]: mapBody,
  [`PUT ${MAP}`]: (body) => {
    if (failNextSave) { const fail = failNextSave; failNextSave = undefined; return fail(); }
    const { version, points } = body as { version: number; points: ApplicationPoint[] };
    if (version !== server.version) return reply(409, { error: 'O mapa foi alterado em outra tela. Recarregue antes de salvar.', code: 'APPLICATION_MAP_VERSION_CONFLICT', currentVersion: server.version });
    server = { ...server, version: version + 1, points };
    return mapBody();
  },
  [`GET ${MAP}/previous`]: () => ({ previous }),
  'GET /api/application-products': () => products,
};
beforeEach(() => {
  server = { version: 0, points: [], readOnlyReason: null };
  failNextSave = undefined;
  previous = null;
  products = [{ id: 'x1', name: 'Toxina', unit: 'U', active: true }, { id: 'x2', name: 'Fio antigo', unit: 'ampoule', active: false }];
  window.scrollTo = vi.fn() as typeof window.scrollTo;
  Element.prototype.scrollIntoView = vi.fn();
});

async function openMap(role: Parameters<typeof stubSession>[0] = 'professional', extra: Routes = {}) {
  const session = stubSession(role, { ...routes, ...extra });
  const router = renderAt('/pacientes/p1/atendimentos/a1');
  const section = await screen.findByRole('region', { name: 'Mapa de aplicações' }, { timeout: 10_000 });
  await waitFor(() => expect(within(section).queryByText('Carregando o mapa…')).not.toBeInTheDocument());
  return { ...session, router, user: userEvent.setup(), map: within(section) };
}
type Opened = Awaited<ReturnType<typeof openMap>>;
async function addPoint({ user, map }: Pick<Opened, 'user' | 'map'>, product = 'Toxina', keep = false) {
  await user.click(await map.findByRole('button', { name: 'Adicionar pela lista' }));
  const dialog = within(await screen.findByRole('dialog'));
  await user.clear(dialog.getByLabelText('Produto'));
  await user.type(dialog.getByLabelText('Produto'), product);
  await user.clear(dialog.getByLabelText('Quantidade'));
  await user.type(dialog.getByLabelText('Quantidade'), '2,5');
  if (keep) await user.click(dialog.getByRole('checkbox', { name: /Salvar “.*” na lista/ }));
  await user.click(dialog.getByRole('button', { name: 'Marcar ponto' }));
}

describe('mapa no atendimento', () => {
  it('convida a marcar, salva só quando pedido e envia a versão lida', async () => {
    const page = await openMap();
    await page.user.click(await page.map.findByRole('button', { name: 'Marcar aplicações' }));
    await addPoint(page);
    expect(page.map.getByText('Alterações não salvas.')).toBeInTheDocument();
    expect(page.called('PUT', MAP)).toHaveLength(0);
    await page.user.click(page.map.getByRole('button', { name: 'Salvar mapa' }));
    expect(await page.map.findByText('Mapa salvo.')).toBeInTheDocument();
    expect(page.called('PUT', MAP)[0]!.body).toEqual({ version: 0, points: [expect.objectContaining({ id: expect.stringMatching(/^[\da-f]{8}-[\da-f]{4}-4/), product: 'Toxina', quantity: '2.5', unit: 'U' })] });
    await addPoint(page);
    await page.user.click(page.map.getByRole('button', { name: 'Salvar mapa' }));
    await waitFor(() => expect(server.points).toHaveLength(2));
    expect(page.called('PUT', MAP)[1]!.body).toMatchObject({ version: 1 });
  });

  it('falha de rede mantém as marcações e deixa tentar de novo', async () => {
    server = { ...server, version: 3, points: [point(1)] };
    const page = await openMap();
    await addPoint(page);
    failNextSave = () => { throw new TypeError('Failed to fetch'); };
    await page.user.click(page.map.getByRole('button', { name: 'Salvar mapa' }));
    expect(await page.map.findByRole('alert')).toHaveTextContent('O mapa não foi salvo. Sem conexão com o servidor. As suas marcações continuam aqui.');
    expect(within(page.map.getByRole('region', { name: 'Pontos marcados' })).getAllByRole('listitem')).toHaveLength(2);
    await page.user.click(page.map.getByRole('button', { name: 'Salvar mapa' }));
    await waitFor(() => expect(server.points).toHaveLength(2));
  });

  it('gravação que chegou sem a resposta voltar não vira conflito', async () => {
    const page = await openMap();
    await page.user.click(await page.map.findByRole('button', { name: 'Marcar aplicações' }));
    await addPoint(page);
    failNextSave = () => { throw new TypeError('Failed to fetch'); };
    await page.user.click(page.map.getByRole('button', { name: 'Salvar mapa' }));
    await page.map.findByRole('alert');
    server = { ...server, version: 1, points: (page.called('PUT', MAP)[0]!.body as { points: ApplicationPoint[] }).points };
    await page.user.click(page.map.getByRole('button', { name: 'Salvar mapa' }));
    expect(await page.map.findByText('Mapa salvo.')).toBeInTheDocument();
    expect(page.map.queryByRole('button', { name: 'Comparar' })).not.toBeInTheDocument();
    expect(server.version).toBe(1);
  });

  describe('releitura com uma edição em andamento', () => {
    /** Outra tela grava e a pessoa volta para esta aba. */
    async function savedElsewhere(page: Opened) {
      server = { ...server, version: 2, points: [point(1, { quantity: '10' })] };
      const reads = page.called('GET', MAP).length;
      focusManager.setFocused(false);
      focusManager.setFocused(true);
      await waitFor(() => expect(page.called('GET', MAP)).toHaveLength(reads + 1));
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    async function start(button: 'Editar ponto 1' | 'Mover ponto 1') {
      server = { ...server, version: 1, points: [point(1)] };
      const page = await openMap();
      await page.user.click(await page.map.findByRole('button', { name: button }));
      await savedElsewhere(page);
      return page;
    }
    it('confirmar o diálogo com mudança cai no conflito, sem gravar', async () => {
      const page = await start('Editar ponto 1');
      const dialog = within(screen.getByRole('dialog', { name: 'Editar ponto 1' }));
      await page.user.type(dialog.getByLabelText('Lote (opcional)'), 'L9');
      await page.user.click(dialog.getByRole('button', { name: 'Salvar ponto' }));
      expect(await page.map.findByRole('alert')).toHaveTextContent('foi salvo em outra tela enquanto você marcava');
      expect(page.map.queryByRole('button', { name: 'Salvar mapa' })).not.toBeInTheDocument();
      expect(page.called('PUT', MAP)).toHaveLength(0);
    });
    it('confirmar sem mudar nada não traz os valores antigos de volta', async () => {
      const page = await start('Editar ponto 1');
      await page.user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Salvar ponto' }));
      expect(await page.map.findByText('Mapa salvo.')).toBeInTheDocument();
      expect(within(page.map.getByRole('region', { name: 'Pontos marcados' })).getByRole('listitem')).toHaveTextContent('10 U');
    });
    it('mover um ponto também cai no conflito', async () => {
      const page = await start('Mover ponto 1');
      fireEvent.keyDown(page.map.getByRole('button', { name: /^Ponto 1:/ }), { key: 'ArrowRight' });
      expect(await page.map.findByRole('alert')).toHaveTextContent('foi salvo em outra tela enquanto você marcava');
      expect(page.called('PUT', MAP)).toHaveLength(0);
    });
  });

  describe('conflito de versão', () => {
    async function conflict() {
      server = { ...server, version: 1, points: [point(1)] };
      const page = await openMap();
      await addPoint(page);
      server = { ...server, version: 2, points: [point(1), point(8, { product: 'Ácido', unit: 'ml' }), point(9)] };
      await page.user.click(page.map.getByRole('button', { name: 'Salvar mapa' }));
      expect(await page.map.findByRole('alert')).toHaveTextContent('foi salvo em outra tela enquanto você marcava');
      await page.user.click(page.map.getByRole('button', { name: 'Comparar' }));
      const dialog = within(await screen.findByRole('dialog', { name: 'Qual mapa fica?' }));
      expect(dialog.getByRole('region', { name: 'Salvo na outra tela 3 pontos' })).toHaveTextContent('Ácido');
      expect(dialog.getByRole('region', { name: 'As suas marcações 2 pontos' })).toHaveTextContent('2,5 U');
      return { ...page, dialog };
    }
    it('grava as minhas por cima só depois de eu escolher', async () => {
      const { user, dialog, map, called } = await conflict();
      expect(server.points).toHaveLength(3);
      await user.click(dialog.getByRole('button', { name: 'Salvar as minhas no lugar' }));
      expect(await map.findByText('Mapa salvo.')).toBeInTheDocument();
      expect(called('PUT', MAP).at(-1)!.body).toMatchObject({ version: 2 });
      expect(server).toMatchObject({ version: 3, points: [{ id: uuid(1) }, { quantity: '2.5' }] });
    });
    it('voltar mantém as minhas; ficar com o salvo troca', async () => {
      const { user, dialog, map } = await conflict();
      const list = () => within(map.getByRole('region', { name: 'Pontos marcados' })).getAllByRole('listitem');
      await user.click(dialog.getByRole('button', { name: 'Voltar às minhas marcações' }));
      expect(list()).toHaveLength(2);
      await user.click(map.getByRole('button', { name: 'Comparar' }));
      await user.click(await screen.findByRole('button', { name: 'Ficar com o salvo' }));
      expect(list()).toHaveLength(3);
      expect(map.getByText('Mapa salvo.')).toBeInTheDocument();
    });
  });

  it('cancelado no meio: não salva, explica e mantém as marcações à vista', async () => {
    server = { ...server, version: 1, points: [point(1)] };
    const page = await openMap();
    await addPoint(page, 'Fio');
    const reason = { code: 'ATTENDANCE_CANCELLED', message: 'Atendimentos cancelados não podem ser alterados.' };
    server = { ...server, readOnlyReason: reason };
    failNextSave = () => reply(409, { error: reason.message, code: reason.code });
    await page.user.click(page.map.getByRole('button', { name: 'Salvar mapa' }));
    expect(await page.map.findByText('As suas alterações não foram salvas.')).toBeInTheDocument();
    expect(page.map.getByRole('list', { name: 'Totais por produto' })).toHaveTextContent('Fio');
    await page.user.click(page.map.getByRole('button', { name: 'Descartar e ver o mapa salvo' }));
    expect(page.map.getByRole('list', { name: 'Totais por produto' })).not.toHaveTextContent('Fio');
  });

  it('avisa antes de trocar de página com alterações e deixa salvar e sair', async () => {
    server = { ...server, version: 1, points: [point(1)] };
    const page = await openMap();
    await addPoint(page);
    await page.user.click(screen.getByRole('link', { name: /Marina Alves/ }));
    await page.user.click(within(await screen.findByRole('dialog', { name: 'Sair sem salvar o mapa?' })).getByRole('button', { name: 'Continuar aqui' }));
    expect(page.router.state.location.pathname).toBe('/pacientes/p1/atendimentos/a1');
    expect(page.map.getByText('Alterações não salvas.')).toBeInTheDocument();
    await page.user.click(screen.getByRole('link', { name: /Marina Alves/ }));
    await page.user.click(await screen.findByRole('button', { name: 'Salvar e sair' }));
    await waitFor(() => expect(page.router.state.location.pathname).toBe('/pacientes/p1'));
    expect(server.points).toHaveLength(2);
  });

  it('sem alterações, sai sem perguntar', async () => {
    server = { ...server, version: 1, points: [point(1)] };
    const page = await openMap();
    await page.user.click(screen.getByRole('link', { name: /Marina Alves/ }));
    await waitFor(() => expect(page.router.state.location.pathname).toBe('/pacientes/p1'));
  });

  it('respeita o limite de 200 pontos', async () => {
    server = { ...server, version: 1, points: Array.from({ length: 200 }, (_, index) => point(index + 1)) };
    const page = await openMap();
    await page.user.click(await page.map.findByRole('button', { name: 'Adicionar pela lista' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(page.map.getAllByText('O mapa aceita até 200 pontos. Apague um para marcar outro.')).not.toHaveLength(0);
  });
});

describe('só leitura', () => {
  const standard: Routes = { 'GET /api/saas/subscription': () => subscriptionFor('standard') };
  it('sem o recurso e sem mapa, só um aviso do Pró', async () => {
    server = { ...server, readOnlyReason: planReason };
    const { map, called } = await openMap('admin', standard);
    expect(await map.findByRole('note')).toHaveTextContent(/disponível no Pró.*Conheça os planos/);
    expect(map.queryByRole('button')).not.toBeInTheDocument();
    expect(called('GET', '/api/application-products')).toHaveLength(0);
    expect(called('GET', `${MAP}/previous`)).toHaveLength(0);
  });
  it('sem o recurso, o mapa que já existe continua visível', async () => {
    server = { version: 2, points: [point(1)], readOnlyReason: planReason };
    const { map } = await openMap('admin', standard);
    expect(await map.findByRole('note')).toHaveTextContent('Este mapa continua disponível para consulta.');
    expect(map.getByRole('img', { name: /Rosto de frente, com 1 ponto/ })).toBeInTheDocument();
    expect(map.queryByRole('button', { name: 'Salvar mapa' })).not.toBeInTheDocument();
  });
  it('atendimento cancelado explica o motivo e mostra o mapa', async () => {
    server = { version: 2, points: [point(1)], readOnlyReason: { code: 'ATTENDANCE_CANCELLED', message: 'Atendimentos cancelados não podem ser alterados.' } };
    const { map } = await openMap();
    expect(map.getByRole('note')).toHaveTextContent('Atendimentos cancelados não podem ser alterados.');
    expect(map.getByRole('img', { name: /Rosto de frente/ })).toBeInTheDocument();
  });
});

describe('produtos da clínica', () => {
  const saved = (body: unknown) => ({ id: 'x3', active: true, unit: 'U', name: 'Toxina', ...(body as object) });
  it('sugere só os ativos e guarda um novo quando pedido', async () => {
    const page = await openMap('professional', { 'POST /api/application-products': (body) => reply(201, saved(body)) });
    await page.user.click(await page.map.findByRole('button', { name: 'Marcar aplicações' }));
    await page.user.click(await page.map.findByRole('button', { name: 'Adicionar pela lista' }));
    await page.user.click(screen.getByLabelText('Produto'));
    expect(screen.getAllByRole('option', { name: /Toxina|Fio/ }).map((option) => option.textContent)).toEqual(['ToxinaU (unidades)']);
    await page.user.keyboard('{Escape}');
    if (screen.queryByRole('dialog')) await page.user.click(screen.getByRole('button', { name: 'Cancelar' }));
    await addPoint(page, 'Produto novo', true);
    await waitFor(() => expect(page.called('POST', '/api/application-products')).toHaveLength(1));
    expect(page.called('POST', '/api/application-products')[0]!.body).toEqual({ name: 'Produto novo', unit: 'U' });
    await addPoint(page, 'Outro novo');
    expect(page.called('POST', '/api/application-products')).toHaveLength(1);
  });
  it('renomeia, troca a unidade, desativa e reativa', async () => {
    const page = await openMap('professional', { 'PATCH /api/application-products/x1': saved, 'PATCH /api/application-products/x2': saved });
    await page.user.click(await page.map.findByRole('button', { name: 'Produtos da clínica' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Produtos da clínica' }));
    await page.user.click(await dialog.findByRole('button', { name: 'Editar Toxina' }));
    await page.user.type(dialog.getByLabelText('Nome'), ' A');
    await page.user.selectOptions(dialog.getByLabelText('Unidade'), 'ml');
    await page.user.click(dialog.getByRole('button', { name: 'Salvar produto' }));
    await page.user.click(await dialog.findByRole('button', { name: 'Desativar Toxina' }));
    await waitFor(() => expect(dialog.getByRole('button', { name: 'Reativar Fio antigo' })).toBeEnabled());
    await page.user.click(dialog.getByRole('button', { name: 'Reativar Fio antigo' }));
    await waitFor(() => expect(page.called('PATCH', '/api/application-products/x2')).toHaveLength(1));
    expect(page.called('PATCH', '/api/application-products/x1').map(({ body }) => body)).toEqual([{ name: 'Toxina A', unit: 'ml' }, { active: false }]);
    expect(page.called('PATCH', '/api/application-products/x2')[0]!.body).toEqual({ active: true });
  });
});

describe('histórico do paciente', () => {
  const summary = (points: number, quantity: string) => ({ points, totals: [{ product: 'Toxina', unit: 'U', quantity, points }] });
  const attendance = (id: string, extra: object) => ({ type: 'attendance', at: '2026-12-20T15:00:00Z', title: `Procedimento ${id} realizado`, details: { id, ...extra } });
  const history = { 'GET /api/patients/p1/history': () => ({ patient: { id: 'p1', fullName: 'Marina Alves' }, pending: [], events: [
    attendance('a1', { appointmentId: 'g1', applicationMap: summary(14, '42') }), attendance('a2', { appointmentId: 'g1', applicationMap: summary(1, '0.5') }), attendance('a3', {}),
  ] }) };
  it('resume cada atendimento, mesmo agrupado, e abre o mapa em leitura', async () => {
    server = { ...server, version: 1, points: [point(1)] };
    stubSession('professional', { ...routes, ...history });
    renderAt('/pacientes/p1?aba=atendimentos');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: /Toxina 42 U em 14 pontos/ }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Mapa de aplicações' }));
    expect(await dialog.findByRole('img', { name: /Rosto de frente/ })).toBeInTheDocument();
    expect(dialog.queryByRole('button', { name: /Salvar|Adicionar/ })).not.toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.getByRole('button', { name: /Toxina 0,5 U em 1 ponto/ })).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /Ver mapa/ })).toHaveLength(2);
  });
  it('a recepção não vê nem pede nada do mapa', async () => {
    const { calls } = stubSession('reception', { ...routes, 'GET /api/patients/p1': () => ({ id: 'p1', fullName: 'Marina Alves' }) });
    renderAt('/pacientes/p1');
    await screen.findByRole('heading', { name: 'Marina Alves' });
    expect(screen.queryByText(/mapa|aplicaç/i)).not.toBeInTheDocument();
    expect(calls.some(({ url }) => /application|history/.test(url))).toBe(false);
  });
});
