import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ClinicRole } from '@/lib/permissions';
import { renderAt, reply, stubSession, type Routes } from '@/test-session';
import { planEntitlements, subscriptionFor } from '@/test-subscription';

const LIST = '/api/patients/p1/attachments', PRESIGN = `${LIST}/presign`;
const paula = { id: 'u1', name: 'Dra. Paula' }, rui = { id: 'u2', name: 'Dr. Rui' };
const attachment = (id: string, title: string, extra: object = {}) => ({ id, patientId: 'p1', attendanceId: null, title, fileName: `${id}.pdf`, category: 'exam', documentDate: null, contentType: 'application/pdf', size: 1_250_000, uploadedBy: paula, createdAt: '2026-12-10T15:00:00Z', deleted: null, ...extra });
const exam = attachment('x1', 'Hemograma', { documentDate: '2026-12-01', attendanceId: 'a1' });
const recipe = attachment('x2', 'Receita da pomada', { category: 'prescription', contentType: 'image/jpeg', size: 800, uploadedBy: rui });
const removed = attachment('x3', 'Exame trocado', { deleted: { at: '2026-12-11T15:00:00Z', by: rui, reason: 'Era de outra pessoa.' } });
const patient = { id: 'p1', fullName: 'Marina Alves', phone: '(88) 99999-0000', birthDate: '1990-01-01', cpf: '12345678901', active: true };
const events = [
  { type: 'attendance', at: '2026-12-10T14:00:00Z', title: 'Peeling realizado', details: { id: 'a1', status: 'performed', standalone: false, photos: [] } },
  { type: 'attendance', at: '2026-12-09T14:00:00Z', title: 'Botox cancelado', details: { id: 'a2', status: 'cancelled', standalone: false, photos: [] } },
];

/** Envio ao storage: guarda cada PUT e só termina quando o teste manda. */
class Storage {
  static puts: Storage[] = [];
  /** `null` deixa o envio em andamento. */
  static answer: number | 'offline' | null = 200;
  upload: { onprogress?: (event: object) => void } = {};
  onload?: () => void; onerror?: () => void; onabort?: () => void;
  status = 0; url = ''; headers: Record<string, string> = {}; body?: File; aborted = false;
  open(_method: string, url: string) { this.url = url; }
  setRequestHeader(name: string, value: string) { this.headers[name] = value; }
  send(body: File) { this.body = body; Storage.puts.push(this); if (Storage.answer !== null) this.finish(Storage.answer); }
  finish(answer: number | 'offline') { if (answer === 'offline') this.onerror?.(); else { this.status = answer; this.onload?.(); } }
  abort() { this.aborted = true; this.onabort?.(); }
}
beforeEach(() => { Storage.puts = []; Storage.answer = 200; vi.stubGlobal('XMLHttpRequest', Storage); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function open(role: ClinicRole, { attachments = [], active = true, plan = 'standard', routes = {} }: { attachments?: unknown[]; active?: boolean; plan?: 'free' | 'standard'; routes?: Routes } = {}) {
  let presigned = 0;
  const session = stubSession(role, {
    'GET /api/patients': () => active ? [patient] : [], 'GET /api/patients/p1': () => ({ ...patient, active }),
    'GET /api/patients/p1/history': () => ({ patient: { ...patient, active }, events, pending: [] }),
    'GET /api/saas/subscription': () => subscriptionFor(plan),
    [`GET ${LIST}`]: () => attachments,
    [`POST ${PRESIGN}`]: () => { presigned += 1; return { uploadUrl: `https://storage.test/${presigned}`, uploadToken: `envio-${presigned}`, expiresInSeconds: 300 }; },
    [`POST ${LIST}`]: () => reply(201, exam), ...routes,
  }, role === 'reception' ? [/attachments|history/] : []);
  return { ...session, user: userEvent.setup({ applyAccept: false }), router: renderAt('/pacientes/p1?aba=anexos') };
}
const area = async () => within(await screen.findByRole('region', { name: 'Anexos' }));
const pdf = (name = 'hemograma_dezembro 2026.pdf') => new File(['%PDF-1.7'], name, { type: 'application/pdf' });

/** Abre o envio com arquivo e categoria escolhidos. */
async function fill(user: ReturnType<typeof userEvent.setup>, file = pdf()) {
  await user.click(await (await area()).findByRole('button', { name: 'Enviar anexo' }));
  const dialog = within(await screen.findByRole('dialog', { name: 'Enviar anexo' }));
  await user.upload(dialog.getByLabelText('Arquivo'), file);
  await user.selectOptions(dialog.getByLabelText('Categoria'), 'exam');
  return dialog;
}
const closed = () => waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

describe('lista', () => {
  it('mostra categoria, data, tamanho e quem enviou, e filtra por categoria', async () => {
    const { user } = open('professional', { attachments: [exam, recipe] });
    const list = within(await (await area()).findByRole('list', { name: 'Arquivos' }));
    expect(list.getAllByRole('listitem').map((item) => item.querySelector('small')!.textContent)).toEqual([
      'Exame · 01/12/2026 · 1,3 MB · enviado por Dra. Paula', 'Receita · 10/12/2026 · 1 KB · enviado por Dr. Rui',
    ]);
    expect(list.getByRole('link', { name: 'Peeling, 10/12/2026' })).toHaveAttribute('href', '/pacientes/p1/atendimentos/a1');
    const filter = screen.getByLabelText('Filtrar por categoria');
    expect(within(filter).getAllByRole('option').map((option) => option.textContent)).toEqual(['Todas', 'Exame', 'Receita']);
    await user.selectOptions(filter, 'prescription');
    expect(list.getAllByRole('listitem')).toHaveLength(1);
    expect(list.getByRole('button', { name: /^Receita da pomada/ })).toBeInTheDocument();
  });

  it('com uma categoria só não há filtro, e os excluídos ficam recolhidos e não abrem', async () => {
    const { user } = open('admin', { attachments: [exam, removed] });
    const panel = await area();
    await panel.findByRole('list', { name: 'Arquivos' });
    expect(screen.queryByLabelText('Filtrar por categoria')).not.toBeInTheDocument();
    expect(screen.queryByText('Exame trocado')).not.toBeInTheDocument();
    await user.click(panel.getByRole('button', { name: 'Excluídos (1)', expanded: false }));
    const list = within(panel.getByRole('list', { name: 'Anexos excluídos' }));
    expect(list.getByRole('listitem')).toHaveTextContent(/Exame trocado.*excluído por Dr\. Rui em 11\/12\/2026.*Motivo: Era de outra pessoa\./);
    expect(list.queryByRole('button')).not.toBeInTheDocument();
  });

  it('trata lista vazia e falha ao carregar', async () => {
    let fails = true;
    const { user } = open('admin', { routes: { [`GET ${LIST}`]: () => fails ? reply(400, { error: 'Falhou.' }) : [] } });
    const retry = await (await area()).findByRole('button', { name: /Tentar/ });
    expect(screen.queryByText(/Nenhum anexo/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Enviar anexo' })).not.toBeInTheDocument();
    fails = false;
    await user.click(retry);
    expect(await screen.findByText(/Nenhum anexo/)).toBeInTheDocument();
  });

  it('a recepção não vê a aba nem consulta', async () => {
    const { refused, calls } = open('reception');
    expect(await screen.findByRole('tab', { name: 'Resumo', selected: true })).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: 'Anexos' })).not.toBeInTheDocument();
    expect([refused, calls.filter(({ url }) => url.includes('attachments'))]).toEqual([[], []]);
  });
});

describe('enviar', () => {
  it('prepara, envia o arquivo e salva com os dados; dois cliques fazem um envio só', async () => {
    const { user, called } = open('professional');
    Storage.answer = null;
    const file = pdf(), dialog = await fill(user, file);
    expect(dialog.getByLabelText('Título')).toHaveValue('hemograma dezembro 2026');
    expect(within(dialog.getByLabelText('Atendimento (opcional)')).getAllByRole('option').map((option) => option.textContent)).toEqual(['Nenhum', expect.stringMatching(/^Peeling, 10\/12\/2026/)]);
    fireEvent.change(dialog.getByLabelText('Data do documento (opcional)'), { target: { value: '2026-12-01' } });
    await user.selectOptions(dialog.getByLabelText('Atendimento (opcional)'), 'a1');
    const form = dialog.getByRole('button', { name: 'Enviar anexo' }).closest('form')!;
    act(() => { fireEvent.submit(form); fireEvent.submit(form); });
    await waitFor(() => expect(Storage.puts).toHaveLength(1));
    const put = Storage.puts[0]!;
    act(() => put.upload.onprogress!({ lengthComputable: true, loaded: 4, total: 8 }));
    expect(dialog.getByRole('progressbar')).toHaveAttribute('value', '50');
    expect(dialog.getByRole('button', { name: 'Enviando…' })).toBeDisabled();
    act(() => put.finish(200));
    await closed();
    expect([put.url, put.headers, put.body]).toEqual(['https://storage.test/1', { 'content-type': 'application/pdf' }, file]);
    expect(called('POST', PRESIGN).map(({ body }) => body)).toEqual([{ contentType: 'application/pdf', size: file.size }]);
    expect(called('POST', LIST).map(({ body }) => body)).toEqual([{ uploadToken: 'envio-1', title: 'hemograma dezembro 2026', category: 'exam', documentDate: '2026-12-01', attendanceId: 'a1', fileName: file.name }]);
    await waitFor(() => expect(called('GET', LIST)).toHaveLength(2));
  });

  it('confere tipo, tamanho e campos antes de chamar a API', async () => {
    const { user, called } = open('admin');
    await user.click(await (await area()).findByRole('button', { name: 'Enviar anexo' }));
    const dialog = within(await screen.findByRole('dialog')), input = dialog.getByLabelText('Arquivo');
    await user.click(dialog.getByRole('button', { name: 'Enviar anexo' }));
    for (const text of ['Escolha um arquivo.', 'Informe o título.', 'Escolha a categoria.']) expect(dialog.getByText(text)).toBeInTheDocument();
    expect(dialog.getByRole('button', { name: 'Escolher arquivo' })).toHaveFocus();
    await user.upload(input, new File(['x'], 'laudo.docx', { type: 'application/msword' }));
    expect(dialog.getByText(/Escolha um PDF ou uma imagem/)).toBeInTheDocument();
    const big = pdf();
    Object.defineProperty(big, 'size', { value: 20_000_001 });
    await user.upload(input, big);
    expect(dialog.getByText('Este arquivo tem 20,1 MB. O limite é 20 MB.')).toBeInTheDocument();
    expect(called('POST', PRESIGN)).toHaveLength(0);
  });

  it.each([
    ['campo recusado', () => reply(400, { error: 'Data do documento inválida.', code: 'ATTACHMENT_INVALID' }), 'Data do documento inválida.'],
    ['rede', () => { throw new TypeError('Failed to fetch'); }, 'Sem conexão com o servidor'],
    ['armazenamento fora', () => reply(503, { error: 'O armazenamento de arquivos está indisponível.' }), 'O armazenamento de arquivos está indisponível.'],
  ] as const)('falha ao salvar (%s): corrigir e tentar de novo não reenvia o arquivo', async (_name, failure, message) => {
    let attempts = 0;
    const { user, called } = open('admin', { routes: { [`POST ${LIST}`]: () => (attempts += 1) === 1 ? failure() : reply(201, exam) } });
    const dialog = await fill(user);
    await user.click(dialog.getByRole('button', { name: 'Enviar anexo' }));
    expect(await dialog.findByRole('alert')).toHaveTextContent(message);
    expect(dialog.getByLabelText('Categoria')).toHaveValue('exam');
    await user.clear(dialog.getByLabelText('Título'));
    await user.type(dialog.getByLabelText('Título'), 'Hemograma');
    await user.click(dialog.getByRole('button', { name: 'Tentar de novo' }));
    await closed();
    expect([Storage.puts.length, called('POST', PRESIGN).length]).toEqual([1, 1]);
    expect(called('POST', LIST).map(({ body }) => (body as { uploadToken: string; title: string }))).toMatchObject([{ uploadToken: 'envio-1' }, { uploadToken: 'envio-1', title: 'Hemograma' }]);
  });

  it('envio que não vale mais: tentar de novo prepara outro e reenvia o arquivo', async () => {
    const { user, called } = open('admin', { routes: { [`POST ${LIST}`]: (body) => (body as { uploadToken: string }).uploadToken === 'envio-1' ? reply(400, { error: 'O envio não vale mais. Envie o arquivo de novo.', code: 'ATTACHMENT_INVALID' }) : reply(201, exam) } });
    const dialog = await fill(user);
    await user.click(dialog.getByRole('button', { name: 'Enviar anexo' }));
    await user.click(await dialog.findByRole('button', { name: 'Tentar de novo' }));
    await closed();
    expect(Storage.puts.map(({ url }) => url)).toEqual(['https://storage.test/1', 'https://storage.test/2']);
    expect(called('POST', LIST).at(-1)!.body).toMatchObject({ uploadToken: 'envio-2' });
  });

  it('resposta perdida: a segunda tentativa reconhece que já tinha salvado', async () => {
    let attempts = 0;
    const { user } = open('admin', { routes: { [`POST ${LIST}`]: () => { if ((attempts += 1) === 1) throw new TypeError('Failed to fetch'); return reply(409, { error: 'Este envio já foi salvo.', code: 'ATTACHMENT_UPLOAD_USED' }); } } });
    const dialog = await fill(user);
    await user.click(dialog.getByRole('button', { name: 'Enviar anexo' }));
    await user.click(await dialog.findByRole('button', { name: 'Tentar de novo' }));
    await closed();
    expect(await screen.findByText(/já tinha sido salvo na tentativa anterior/)).toBeInTheDocument();
    expect(Storage.puts).toHaveLength(1);
  });

  it.each([[403], ['offline']] as const)('o storage não recebeu (%s): mantém os campos e envia de novo', async (answer) => {
    Storage.answer = answer;
    const { user, called } = open('admin');
    const dialog = await fill(user);
    await user.click(dialog.getByRole('button', { name: 'Enviar anexo' }));
    expect(await dialog.findByRole('alert')).toHaveTextContent('O que você preencheu continua aqui.');
    expect([dialog.getByLabelText('Título'), dialog.getByLabelText('Categoria')].map((field) => (field as HTMLInputElement).value)).toEqual(['hemograma dezembro 2026', 'exam']);
    expect(called('POST', LIST)).toHaveLength(0);
    Storage.answer = 200;
    await user.click(dialog.getByRole('button', { name: 'Tentar de novo' }));
    await closed();
    expect([Storage.puts.length, called('POST', LIST).length]).toEqual([2, 1]);
  });

  it('fechar no meio do envio pede confirmação, e confirmar interrompe', async () => {
    const { user, called } = open('admin');
    Storage.answer = null;
    const dialog = await fill(user);
    await user.click(dialog.getByRole('button', { name: 'Enviar anexo' }));
    await waitFor(() => expect(Storage.puts).toHaveLength(1));
    await user.keyboard('{Escape}');
    await user.click(within(await screen.findByRole('dialog', { name: 'Cancelar o envio?' })).getByRole('button', { name: 'Voltar' }));
    expect(Storage.puts[0]!.aborted).toBe(false);
    await user.keyboard('{Escape}');
    await user.click(within(await screen.findByRole('dialog', { name: 'Cancelar o envio?' })).getByRole('button', { name: 'Cancelar envio' }));
    await closed();
    expect([Storage.puts[0]!.aborted, called('POST', LIST).length]).toEqual([true, 0]);
  });

  it('sair da página no meio do envio também pede confirmação, e confirmar segue para lá', async () => {
    const { user, router } = open('admin');
    Storage.answer = null;
    const dialog = await fill(user);
    await user.click(dialog.getByRole('button', { name: 'Enviar anexo' }));
    await waitFor(() => expect(Storage.puts).toHaveLength(1));
    act(() => { void router.navigate({ to: '/pacientes' }); });
    const confirm = within(await screen.findByRole('dialog', { name: 'Cancelar o envio?' }));
    expect(router.state.location.pathname).toBe('/pacientes/p1');
    await user.click(confirm.getByRole('button', { name: 'Cancelar envio' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/pacientes'));
    expect(Storage.puts[0]!.aborted).toBe(true);
  });
});

describe('abrir', () => {
  const fakeTab = () => ({ opener: window as unknown, closed: false, document: { title: '', body: { textContent: '' } }, location: { replace: vi.fn() }, close: vi.fn() });
  const FILE = '/api/patient-attachments/x1/file';

  it('reserva a aba no clique e pede um endereço novo a cada vez', async () => {
    let links = 0;
    const tab = fakeTab(), openTab = vi.fn(() => tab);
    const { user, called } = open('admin', { attachments: [exam], routes: { [`GET ${FILE}`]: () => ({ url: `https://storage.test/arquivo-${links += 1}`, expiresInSeconds: 300 }) } });
    vi.stubGlobal('open', openTab);
    const button = await (await area()).findByRole('button', { name: /^Hemograma/ });
    act(() => { fireEvent.click(button); });
    // Antes de qualquer resposta: depois de uma espera, o navegador barraria a aba.
    expect([openTab.mock.calls.length, tab.opener]).toEqual([1, null]);
    await waitFor(() => expect(tab.location.replace).toHaveBeenLastCalledWith('https://storage.test/arquivo-1'));
    await waitFor(() => expect(button).toHaveAttribute('aria-busy', 'false'));
    await user.click(button);
    await waitFor(() => expect(tab.location.replace).toHaveBeenLastCalledWith('https://storage.test/arquivo-2'));
    expect(called('GET', FILE)).toHaveLength(2);
  });

  it('aba barrada: oferece abrir com outro clique, sem dar à aba acesso a esta', async () => {
    const openTab = vi.fn(() => null);
    const { user } = open('admin', { attachments: [exam], routes: { [`GET ${FILE}`]: () => ({ url: 'https://storage.test/arquivo', expiresInSeconds: 300 }) } });
    vi.stubGlobal('open', openTab);
    await user.click(await (await area()).findByRole('button', { name: /^Hemograma/ }));
    // Só o clique: o Sonner usa `setPointerCapture`, que o jsdom não tem.
    fireEvent.click(await screen.findByRole('button', { name: 'Abrir arquivo' }));
    expect(openTab).toHaveBeenLastCalledWith('https://storage.test/arquivo', '_blank', 'noopener,noreferrer');
  });

  it('se não der para abrir, fecha a aba e explica', async () => {
    const tab = fakeTab();
    const { user } = open('admin', { attachments: [exam], routes: { [`GET ${FILE}`]: () => reply(503, { error: 'Armazenamento indisponível agora.' }) } });
    vi.stubGlobal('open', () => tab);
    await user.click(await (await area()).findByRole('button', { name: /^Hemograma/ }));
    expect(await screen.findByText('Armazenamento indisponível agora.')).toBeInTheDocument();
    expect([tab.close.mock.calls.length, tab.location.replace.mock.calls.length]).toEqual([1, 0]);
  });
});

describe('excluir', () => {
  const ITEM = '/api/patient-attachments/x1';
  async function ask(user: ReturnType<typeof userEvent.setup>) {
    await user.click(await (await area()).findByRole('button', { name: 'Excluir Hemograma' }));
    return within(await screen.findByRole('dialog', { name: 'Excluir anexo' }));
  }

  it('exige o motivo, e o anexo passa para os excluídos', async () => {
    let gone = false;
    const { user, called } = open('professional', { routes: { [`GET ${LIST}`]: () => gone ? [removed] : [exam], [`DELETE ${ITEM}`]: () => { gone = true; return removed; } } });
    const dialog = await ask(user);
    await user.click(dialog.getByRole('button', { name: 'Excluir anexo' }));
    expect(dialog.getByRole('alert')).toHaveTextContent('Escreva o motivo.');
    expect(called('DELETE', ITEM)).toHaveLength(0);
    await user.type(dialog.getByLabelText('Motivo'), '  Era de outra pessoa.  ');
    await user.click(dialog.getByRole('button', { name: 'Excluir anexo' }));
    await closed();
    expect(called('DELETE', ITEM).map(({ body }) => body)).toEqual([{ reason: 'Era de outra pessoa.' }]);
    expect(await screen.findByRole('button', { name: 'Excluídos (1)' })).toBeInTheDocument();
  });

  it('já excluído por outra pessoa: explica e relê a lista', async () => {
    const { user, called } = open('admin', { attachments: [exam], routes: { [`DELETE ${ITEM}`]: () => reply(409, { error: 'Este anexo já foi excluído.', code: 'ATTACHMENT_DELETED' }) } });
    const dialog = await ask(user);
    await user.type(dialog.getByLabelText('Motivo'), 'Engano');
    await user.click(dialog.getByRole('button', { name: 'Excluir anexo' }));
    expect(await dialog.findByRole('alert')).toHaveTextContent('Outra pessoa já excluiu este anexo.');
    await waitFor(() => expect(called('GET', LIST)).toHaveLength(2));
  });
});

describe('sem escrita', () => {
  it('paciente arquivado: abre, mas não envia nem exclui', async () => {
    open('admin', { attachments: [exam], active: false });
    const panel = await area();
    expect(await panel.findByRole('button', { name: /^Hemograma/ })).toBeInTheDocument();
    expect(panel.queryByRole('button', { name: /Enviar anexo|^Excluir/ })).not.toBeInTheDocument();
  });

  it('sem a funcionalidade no plano: convite no lugar do envio, e o resto continua', async () => {
    expect(planEntitlements.free).not.toContain('patient.attachments');
    open('admin', { attachments: [exam], plan: 'free' });
    const panel = await area();
    expect(await panel.findByRole('button', { name: /^Hemograma/ })).toBeInTheDocument();
    expect(await screen.findByText(/Enviar exames e documentos está disponível no Standard/)).toBeInTheDocument();
    expect(panel.getByRole('button', { name: 'Excluir Hemograma' })).toBeInTheDocument();
    expect(panel.queryByRole('button', { name: 'Enviar anexo' })).not.toBeInTheDocument();
  });

  it('o plano muda no meio do envio: mostra a recusa e o convite aparece', async () => {
    let plan: 'free' | 'standard' = 'standard';
    const { user } = open('admin', { routes: {
      'GET /api/saas/subscription': () => subscriptionFor(plan),
      [`POST ${PRESIGN}`]: () => { plan = 'free'; return reply(403, { error: 'Seu plano não inclui anexos.', code: 'SAAS_CAPABILITY_REQUIRED' }); },
    } });
    const dialog = await fill(user);
    await user.click(dialog.getByRole('button', { name: 'Enviar anexo' }));
    expect(await dialog.findByRole('alert')).toHaveTextContent('Seu plano não inclui anexos.');
    expect(await screen.findByText(/disponível no Standard/)).toBeInTheDocument();
    expect(dialog.getByLabelText('Título')).toHaveValue('hemograma dezembro 2026');
  });
});
