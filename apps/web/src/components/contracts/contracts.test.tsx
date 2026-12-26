import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { paragraph, testDocx } from '@/components/contract-editor/test-docx';
import { sha256Hex } from '@/lib/sha256';
import { renderAt, reply, stubSession, type Routes } from '@/test-session';
import { planEntitlements, subscriptionFor } from '@/test-subscription';

// O editor Eigenpal real não roda no jsdom: o componente lazy vira um stub que expõe a mesma API.
const editor = vi.hoisted(() => ({
  api: { insert: vi.fn((_text: string) => true), save: vi.fn(async (): Promise<ArrayBuffer | null> => null), hasUnsavedChanges: vi.fn(() => false), markSaved: vi.fn(), text: vi.fn(() => ''), onChange: (listener: () => void) => { editor.changed = listener; return () => { editor.changed = () => {}; }; } },
  changed: () => {},
  onDirtyChange: (_dirty: boolean) => {},
  sources: [] as unknown[],
  mounts: 0,
  dirty: false,
  failToLoad: false,
}));
vi.mock('@/components/contract-editor/ContractDocxEditor', async () => {
  const { useEffect } = await import('react');
  return {
    default: function DocxEditorStub({ source, onReady, onDirtyChange }: { source: unknown; onReady: (api: typeof editor.api) => void; onDirtyChange: (dirty: boolean) => void }) {
      if (editor.failToLoad) throw new Error('chunk');
      editor.onDirtyChange = onDirtyChange;
      useEffect(() => {
        editor.mounts += 1;
        editor.sources.push(source);
        editor.dirty = false;
        onReady(editor.api);
      }, []);
      return <div data-testid="docx-editor" />;
    },
  };
});

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const PRESIGN = 'POST /api/contracts/c1/draft/presign', UPLOAD = 'PUT https://storage.example/upload', DRAFT = 'PUT /api/contracts/c1/draft', PUBLISH = 'POST /api/contracts/c1/publish';
const docxFile = (content: BlobPart = 'docx', name = 'Contrato_de_prestacao.docx') => new File([content], name, { type: DOCX });
let editorDocx: ArrayBuffer;

/** Uma clínica com o contrato `c1`; a API falsa guarda o documento e publica como a real. */
function clinic({ contract = {}, plan = 'pro', entitlements, routes = {}, role = 'admin', empty = false }: { contract?: Record<string, unknown>; plan?: keyof typeof planEntitlements; entitlements?: string[]; routes?: Routes; role?: 'admin' | 'professional'; empty?: boolean } = {}) {
  const base = { id: 'c1', title: 'Contrato padrão', kind: 'standard', active: true, currentVersion: 0, draftDocxHash: null as string | null, versions: [] as { version: number; createdAt?: string; sourceDocxHash?: string | null; hasRenderedPdf?: boolean }[] };
  const server = { contracts: empty ? [] : [{ ...base, ...contract }] };
  const session = stubSession(role, {
    'GET /api/saas/subscription': () => subscriptionFor(plan, entitlements),
    'GET /api/procedures': () => [{ id: 'pr1', name: 'Peeling', baseSessions: 1, priceCents: 1000, versions: [] }],
    'GET /api/contracts': () => server.contracts,
    'POST /api/contracts': (body) => { server.contracts = [{ ...base, ...body as object }]; return { id: 'c1' }; },
    'PATCH /api/contracts/c1': (body) => { server.contracts = [{ ...server.contracts[0]!, ...body as object }].filter(({ active }) => active); return {}; },
    'GET /api/contracts/c1/draft/editor': () => ({ documentUrl: 'https://storage.example/saved.docx' }),
    'GET https://storage.example/saved.docx': () => ({ docx: true }),
    [PRESIGN]: () => ({ objectKey: 'object-1', uploadUrl: 'https://storage.example/upload' }),
    [UPLOAD]: () => ({}),
    [DRAFT]: (body) => { server.contracts = [{ ...server.contracts[0]!, draftDocxHash: (body as { contentHash: string }).contentHash }]; return {}; },
    [PUBLISH]: () => {
      const saved = server.contracts[0]!, current = saved.versions.at(-1);
      if (current && current.sourceDocxHash === saved.draftDocxHash) return current;
      const next = { version: saved.versions.length + 1, createdAt: '2026-12-01T10:00:00Z', sourceDocxHash: saved.draftDocxHash };
      server.contracts = [{ ...saved, currentVersion: next.version, versions: [...saved.versions, next] }];
      return next;
    },
    ...routes,
  });
  /** O que foi gravado, na ordem, sem as leituras. */
  const writes = () => session.calls.filter(({ method }) => method !== 'GET').map(({ method, url }) => `${method} ${url}`);
  return { ...session, server, writes };
}
const saved = { draftDocxHash: 'a'.repeat(64) };
const published = { ...saved, currentVersion: 1, versions: [{ version: 1, createdAt: '2026-01-01T10:00:00Z', sourceDocxHash: saved.draftDocxHash }] };
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const fileInput = () => document.querySelector<HTMLInputElement>('input[type="file"]')!;
const panel = () => screen.getByRole('complementary', { name: 'Variáveis' });
const status = () => document.querySelector('.contract-status')!;
const write = () => act(() => { editor.dirty = true; editor.onDirtyChange(true); });

async function openEditor(path = '/contratos/c1') {
  const user = userEvent.setup(), router = renderAt(path);
  await waitFor(() => expect(button('Salvar')).toBeEnabled());
  await waitFor(() => expect(button('Nome do paciente')).toBeEnabled());
  return { user, router };
}
async function more(user: ReturnType<typeof userEvent.setup>, item: string | RegExp) {
  await user.click(button('Mais ações'));
  await user.click(await screen.findByRole('menuitem', { name: item }));
}

beforeEach(async () => {
  editorDocx = await testDocx({ 'word/document.xml': paragraph('Contrato de {patient.name}.') });
  Object.assign(editor, { sources: [], mounts: 0, dirty: false, failToLoad: false });
  sessionStorage.clear();
  editor.api.text.mockReset().mockReturnValue('');
  editor.api.insert.mockReset().mockReturnValue(true);
  editor.api.save.mockReset().mockImplementation(async () => editorDocx);
  editor.api.hasUnsavedChanges.mockReset().mockImplementation(() => editor.dirty);
  editor.api.markSaved.mockReset().mockImplementation(() => { editor.dirty = false; });
});
afterEach(() => {
  cleanup();
  // O estado do Sonner é global: sem isso, os avisos de um teste apareceriam no seguinte.
  toast.dismiss();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Criar contrato', () => {
  it('cria em branco e vai direto para o editor', async () => {
    const { called, writes } = clinic({ empty: true });
    const user = userEvent.setup(), router = renderAt('/contratos/novo');
    await user.type(await screen.findByLabelText('Nome do contrato'), 'Termo de serviços');
    await user.click(button('Criar contrato'));
    expect(await screen.findByRole('heading', { level: 1, name: 'Termo de serviços' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/contratos/c1');
    expect(await screen.findByTestId('docx-editor')).toBeInTheDocument();
    expect(editor.sources).toEqual(['blank']);
    expect(called('POST', '/api/contracts')[0]!.body).toEqual({ title: 'Termo de serviços', kind: 'standard', procedureId: null, comboId: null });
    expect(writes()).toEqual(['POST /api/contracts']);
  });

  it('com arquivo, usa o nome dele, envia o documento e abre o editor', async () => {
    const { called, writes } = clinic({ empty: true });
    const user = userEvent.setup();
    renderAt('/contratos/novo');
    const name = await screen.findByLabelText('Nome do contrato');
    await waitFor(() => expect(fileInput()).toBeInTheDocument());
    await user.upload(fileInput(), docxFile());
    await waitFor(() => expect(name).toHaveValue('Contrato de prestacao'));
    expect(screen.getByText('Contrato_de_prestacao.docx')).toBeInTheDocument();
    await user.click(button('Criar contrato'));
    await waitFor(() => expect(editor.sources).toHaveLength(1));
    expect(editor.sources[0]).not.toBe('blank');
    expect(writes()).toEqual(['POST /api/contracts', PRESIGN, UPLOAD, DRAFT]);
    expect(called('PUT', '/api/contracts/c1/draft')[0]!.body).toEqual({ objectKey: 'object-1', contentType: DOCX, contentHash: await sha256Hex(docxFile()), size: 4 });
  });

  it('não troca o nome já escrito e deixa remover o arquivo escolhido', async () => {
    const { writes } = clinic({ empty: true });
    const user = userEvent.setup();
    renderAt('/contratos/novo');
    await user.type(await screen.findByLabelText('Nome do contrato'), 'Meu contrato');
    await waitFor(() => expect(fileInput()).toBeInTheDocument());
    await user.upload(fileInput(), docxFile());
    await user.click(await screen.findByRole('button', { name: 'Remover Contrato_de_prestacao.docx' }));
    expect(button('Escolher arquivo')).toHaveFocus();
    expect(screen.getByLabelText('Nome do contrato')).toHaveValue('Meu contrato');
    await user.click(button('Criar contrato'));
    await screen.findByTestId('docx-editor');
    expect(writes()).toEqual(['POST /api/contracts']);
  });

  it('se o envio falha depois de criar, abre o contrato criado, explica e importa de novo sem duplicar', async () => {
    let down = true;
    const { called } = clinic({ empty: true, routes: { [PRESIGN]: () => down ? reply(503, { error: 'Envio fora do ar.' }) : { objectKey: 'object-1', uploadUrl: 'https://storage.example/upload' } } });
    const user = userEvent.setup(), router = renderAt('/contratos/novo');
    await screen.findByLabelText('Nome do contrato');
    await waitFor(() => expect(fileInput()).toBeInTheDocument());
    await user.upload(fileInput(), docxFile());
    await screen.findByText('Contrato_de_prestacao.docx');
    await user.click(button('Criar contrato'));
    const notice = await screen.findByText('O contrato foi criado, mas o arquivo “Contrato_de_prestacao.docx” não foi importado.');
    expect(notice).toHaveFocus();
    expect(router.state.location.pathname).toBe('/contratos/c1');
    expect(screen.getByText(/^Envio fora do ar\. Você não precisa criar outro contrato/)).toBeInTheDocument();

    down = false;
    await user.click(button('Importar arquivo'));
    const dialog = await screen.findByRole('dialog', { name: 'Importar arquivo do Word' });
    await user.upload(fileInput(), docxFile());
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Importar' })).toBeEnabled());
    await user.click(within(dialog).getByRole('button', { name: 'Importar' }));
    await waitFor(() => expect(notice).not.toBeInTheDocument());
    expect(called('PUT', '/api/contracts/c1/draft')).toHaveLength(1);
    expect(called('POST', '/api/contracts')).toHaveLength(1);
  });

  it('com um arquivo recusado, cria o contrato mesmo assim e explica na tela dele, sem enviar o arquivo', async () => {
    const { writes } = clinic({ empty: true });
    const user = userEvent.setup();
    renderAt('/contratos/novo');
    await user.type(await screen.findByLabelText('Nome do contrato'), 'Meu contrato');
    await waitFor(() => expect(fileInput()).toBeInTheDocument());
    await user.upload(fileInput(), docxFile(await testDocx({ 'word/document.xml': paragraph('{nome do paciente}') })));
    await screen.findByRole('alert');
    await user.click(button('Criar contrato'));
    expect(await screen.findByText('O contrato foi criado, mas o arquivo “Contrato_de_prestacao.docx” não foi importado.')).toHaveFocus();
    expect(screen.getByText(/não funciona: \{nome do paciente\}\. .*Você não precisa criar outro contrato/)).toBeInTheDocument();
    expect(writes()).toEqual(['POST /api/contracts']);
  });

  it('exige o nome e o procedimento, com foco no que falta', async () => {
    const { called, writes } = clinic({ empty: true });
    const user = userEvent.setup();
    renderAt('/contratos/novo');
    const name = await screen.findByLabelText('Nome do contrato');
    await user.click(screen.getByRole('radio', { name: /^Procedimento/ }));
    await user.click(button('Criar contrato'));
    expect(screen.getByText('Escreva o nome do contrato.')).toBeInTheDocument();
    await waitFor(() => expect(name).toHaveFocus());
    await user.type(name, 'Contrato do peeling');
    await user.click(button('Criar contrato'));
    expect(screen.getByText('Escolha o procedimento.')).toBeInTheDocument();
    expect(writes()).toEqual([]);
    await screen.findByRole('option', { name: 'Peeling' });
    await user.selectOptions(screen.getByLabelText('Qual procedimento'), 'pr1');
    await user.click(button('Criar contrato'));
    await waitFor(() => expect(called('POST', '/api/contracts')[0]?.body).toEqual({ title: 'Contrato do peeling', kind: 'procedure', procedureId: 'pr1', comboId: null }));
  });

  it('recusa na hora o que não é .docx e o arquivo com campos inválidos', async () => {
    clinic({ empty: true });
    const user = userEvent.setup({ applyAccept: false });
    renderAt('/contratos/novo');
    await screen.findByLabelText('Nome do contrato');
    await waitFor(() => expect(fileInput()).toBeInTheDocument());
    await user.upload(fileInput(), new File(['pdf'], 'contrato.pdf', { type: 'application/pdf' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Escolha um arquivo do Word no formato .docx.');
    await user.upload(fileInput(), docxFile(await testDocx({ 'word/document.xml': paragraph('{paciente.apelido}') })));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('um campo entre chaves que não funciona: {paciente.apelido}. Corrija no Word'));
    expect(screen.getByLabelText('Nome do contrato')).toHaveValue('');
  });
});

describe('Editar contrato', () => {
  it('lista as variáveis em grupos que abrem e fecham, e lembra os abertos', async () => {
    clinic({ contract: published });
    const { user, router } = await openEditor();
    const headings = () => within(panel()).getAllByRole('heading', { level: 3 }).map(({ textContent }) => textContent);
    expect(headings()).toEqual(['Paciente 10 variáveis', 'Clínica 4 variáveis', 'Profissional 5 variáveis', 'Contratação 6 variáveis', 'Valores 6 variáveis', 'Datas 3 variáveis']);
    expect(button(/^Paciente/)).toHaveAttribute('aria-expanded', 'true');
    expect(button(/^Valores/)).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('button', { name: 'Valor total' })).not.toBeInTheDocument();
    await user.click(button(/^Valores/));
    expect(button('Valor total')).toHaveAccessibleDescription('Exemplo: R$ 1.500,00');
    // O que sai em branco é dito no próprio item.
    expect(button('Parcelas e vencimentos opcional')).toBeInTheDocument();
    await user.click(button(/^Paciente/));
    expect(screen.queryByRole('button', { name: 'Nome do paciente' })).not.toBeInTheDocument();

    await act(() => router.navigate({ to: '/contratos' }));
    await act(() => router.navigate({ to: '/contratos/$contractId', params: { contractId: 'c1' } }));
    expect(await screen.findByRole('button', { name: /^Valores/ })).toHaveAttribute('aria-expanded', 'true');
    expect(button(/^Paciente/)).toHaveAttribute('aria-expanded', 'false');
  });

  it('com o painel embaixo do editor, começa com os grupos fechados', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(max-width: 1100px)', media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
    clinic({ contract: published });
    renderAt('/contratos/c1');
    expect(await screen.findByRole('button', { name: /^Paciente/ })).toHaveAttribute('aria-expanded', 'false');
  });

  it('a busca abre os grupos com resultado e, sem resultado, mostra como voltar', async () => {
    clinic({ contract: published });
    const { user } = await openEditor();
    const search = screen.getByRole('searchbox', { name: 'Buscar variável' });
    await user.type(search, 'ENDERECO');
    expect(within(panel()).getAllByRole('heading', { level: 3 }).map(({ textContent }) => textContent)).toEqual(['Paciente 1 variável', 'Clínica 1 variável']);
    expect(button('Endereço da clínica')).toBeInTheDocument();
    expect(within(panel()).getByText('2 variáveis encontradas')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(search).toHaveValue('');
    expect(button(/^Clínica/)).toHaveAttribute('aria-expanded', 'false');

    await user.type(search, 'xyz');
    expect(within(panel()).getByText('Nenhuma variável com “xyz”')).toBeInTheDocument();
    await user.click(button('Ver todas'));
    expect(search).toHaveValue('');
    expect(search).toHaveFocus();
    expect(button('Nome do paciente')).toBeInTheDocument();
  });

  it('insere no cursor sem tirar o foco do documento', async () => {
    const { calls } = clinic({ contract: published });
    const { user } = await openEditor();
    // O mousedown não pode tirar o foco nem a seleção do documento.
    expect(fireEvent.mouseDown(button('CPF'))).toBe(false);
    await user.click(button('CPF'));
    expect(editor.api.insert).toHaveBeenCalledWith('{paciente.cpf}');
    expect(screen.getByText('CPF: entrou no contrato.')).toBeInTheDocument();
    expect(calls.some(({ url }) => /placeholders|configuration/.test(url))).toBe(false);
  });

  it('sem cursor escolhido, avisa em vez de inserir; o aviso sai quando dá certo', async () => {
    clinic({ contract: published });
    editor.api.insert.mockReturnValue(false);
    const { user } = await openEditor();
    await user.click(button('Nome do paciente'));
    expect(await screen.findByText(/Clique no contrato, no ponto onde a variável deve entrar/)).toBeInTheDocument();
    expect(screen.queryByText(/entrou no contrato/)).not.toBeInTheDocument();
    editor.api.insert.mockReturnValue(true);
    await user.click(button('Nome do paciente'));
    expect(screen.getByText('Nome do paciente: entrou no contrato.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText(/Clique no contrato, no ponto/)).not.toBeInTheDocument());
  });

  it('marca as variáveis que o documento já usa e relê uma vez só quando a pessoa para de escrever', async () => {
    clinic({ contract: published });
    editor.api.text.mockReturnValue('Contrato de {patient.name}.');
    await openEditor();
    expect(button('Nome do paciente')).toHaveAccessibleDescription(/Já está no contrato$/);
    expect(button('CPF')).not.toHaveAccessibleDescription(/Já está/);
    editor.api.text.mockClear().mockReturnValue('CPF {paciente.cpf}.');
    act(() => { for (let key = 0; key < 5; key += 1) editor.changed(); });
    expect(editor.api.text).not.toHaveBeenCalled();
    await waitFor(() => expect(button('CPF')).toHaveAccessibleDescription(/Já está no contrato$/));
    expect(button('Nome do paciente')).not.toHaveAccessibleDescription(/Já está/);
    expect(editor.api.text).toHaveBeenCalledTimes(1);
  });

  it('salva sem remontar o editor e mostra a situação no topo', async () => {
    const { called } = clinic({ contract: published });
    const { user } = await openEditor();
    expect(status()).toHaveTextContent(/^PadrãoPublicado v1$/);
    write();
    expect(status()).toHaveTextContent('Alterações não salvas');
    await user.click(button('Salvar'));
    await waitFor(() => expect(status()).toHaveTextContent('Há mudanças ainda não publicadas'));
    expect(called('PUT', '/api/contracts/c1/draft')[0]!.body).toEqual({ objectKey: 'object-1', contentType: DOCX, contentHash: await sha256Hex(new Blob([editorDocx])), size: editorDocx.byteLength });
    expect(editor.api.markSaved).toHaveBeenCalledTimes(1);
    expect(editor.mounts).toBe(1);
  });

  it('não envia nada quando não há alterações, nem publica um contrato em branco', async () => {
    const { writes } = clinic();
    const { user } = await openEditor();
    expect(status()).toHaveTextContent('Nunca publicado');
    await user.click(button('Publicar'));
    expect(await screen.findByText(/^O contrato ainda está em branco/)).toBeInTheDocument();
    await user.click(button('Salvar'));
    expect(writes()).toEqual([]);
  });

  it('publicar salva primeiro o que está no editor, sem remontá-lo', async () => {
    const { writes } = clinic({ contract: published });
    const { user } = await openEditor();
    write();
    await user.click(button('Publicar'));
    expect(await screen.findByText('Versão 2 publicada.')).toBeInTheDocument();
    expect(writes()).toEqual([PRESIGN, UPLOAD, DRAFT, PUBLISH]);
    await waitFor(() => expect(status()).toHaveTextContent(/^PadrãoPublicado v2$/));
    expect(editor.mounts).toBe(1);
  });

  it('publicar sem mudanças diz que a versão atual continua valendo', async () => {
    const { writes } = clinic({ contract: published });
    const { user } = await openEditor();
    await user.click(button('Publicar'));
    expect(await screen.findByText('Nada mudou desde a versão 1. Ela continua valendo.')).toBeInTheDocument();
    expect(writes()).toEqual([PUBLISH]);
  });

  it.each([
    ['o envio falha', UPLOAD, reply(500, {}), 'O arquivo não foi recebido. Tente de novo.'],
    ['a API recusa o documento', DRAFT, reply(400, { error: 'Documento recusado.' }), 'Documento recusado.'],
  ])('não publica quando %s, e o texto continua no editor', async (_when, route, failure, message) => {
    const { called, server } = clinic({ contract: published, routes: { [route]: () => failure } });
    const { user } = await openEditor();
    write();
    await user.click(button('Publicar'));
    expect(await screen.findByText(message)).toBeInTheDocument();
    await waitFor(() => expect(button('Publicar')).toBeEnabled());
    expect(called('POST', '/api/contracts/c1/publish')).toHaveLength(0);
    expect(server.contracts[0]!.draftDocxHash).toBe(saved.draftDocxHash);
    expect(status()).toHaveTextContent('Alterações não salvas');
    expect(editor.api.markSaved).not.toHaveBeenCalled();
    expect(editor.mounts).toBe(1);
  });

  it('bloqueia salvar e publicar com campos que não funcionam, com foco no aviso', async () => {
    const { writes } = clinic({ contract: published });
    editor.api.save.mockResolvedValue(await testDocx({ 'word/document.xml': paragraph('{ patient.name }, {paciente.apelido} e {patient.cpf}'), 'word/footer1.xml': '<w:ftr><w:t>{endereço</w:t></w:ftr>' }));
    const { user } = await openEditor();
    write();
    await user.click(button('Publicar'));
    const summary = await screen.findByRole('alert');
    expect(summary).toHaveTextContent('Contrato não salvo: há campos entre chaves que não funcionam.');
    expect(summary).toHaveFocus();
    expect(within(screen.getByRole('list', { name: 'Campos que não funcionam' })).getAllByRole('listitem').map(({ textContent }) => textContent)).toEqual(['{ patient.name }', '{paciente.apelido}', '{endereço']);
    expect(writes()).toEqual([]);

    editor.api.save.mockResolvedValue(editorDocx);
    await user.click(button('Salvar'));
    await waitFor(() => expect(writes()).toEqual([PRESIGN, UPLOAD, DRAFT]));
    expect(summary).not.toBeInTheDocument();
  });

  it('não envia um documento que não conseguiu conferir e deixa baixar exatamente o que o editor gerou', async () => {
    const { writes } = clinic({ contract: published });
    const generated = new TextEncoder().encode('não é um DOCX').buffer;
    editor.api.save.mockResolvedValue(generated);
    // jsdom não implementa object URLs nem download.
    const created: Blob[] = [], clicked: string[] = [];
    vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL: (blob: Blob) => { created.push(blob); return 'blob:contrato'; }, revokeObjectURL: () => {} }));
    const { user } = await openEditor();
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { clicked.push(`${this.href} ${this.download}`); });
    write();
    await user.click(button('Salvar'));
    const summary = await screen.findByRole('alert');
    expect(summary).toHaveTextContent('não foi possível conferir o documento');
    expect(summary).toHaveFocus();
    await user.click(button('Baixar minha versão'));
    expect(clicked).toEqual(['blob:contrato Contrato padrão.docx']);
    expect(new Uint8Array(await created[0]!.arrayBuffer())).toEqual(new Uint8Array(generated));
    expect(writes()).toEqual([]);
  });

  it('na importação, explica os campos inválidos antes de trocar o documento', async () => {
    const { writes } = clinic({ contract: published });
    const { user } = await openEditor();
    await more(user, 'Importar arquivo do Word');
    const dialog = await screen.findByRole('dialog');
    await user.upload(fileInput(), docxFile(await testDocx({ 'word/document.xml': paragraph('{patient.name }') })));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('não funciona: {patient.name }.');
    expect(within(dialog).getByRole('button', { name: 'Importar' })).toBeDisabled();
    expect(writes()).toEqual([]);
  });

  it('avisa antes de importar por cima do que não foi salvo; cancelar não envia nada', async () => {
    const { writes } = clinic({ contract: published });
    const { user } = await openEditor();
    write();
    await more(user, 'Importar arquivo do Word');
    let dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('note')).toHaveTextContent('Se importar agora, elas se perdem.');
    await user.click(within(dialog).getByRole('button', { name: 'Cancelar' }));
    await waitFor(() => expect(button('Mais ações')).toHaveFocus());
    expect(writes()).toEqual([]);

    await more(user, 'Importar arquivo do Word');
    dialog = await screen.findByRole('dialog');
    await user.upload(fileInput(), docxFile('outro'));
    const confirm = within(dialog).getByRole('button', { name: 'Descartar alterações e importar' });
    await waitFor(() => expect(confirm).toBeEnabled());
    await user.click(confirm);
    await waitFor(() => expect(editor.mounts).toBe(2));
    expect(writes()).toEqual([PRESIGN, UPLOAD, DRAFT]);
  });

  it('reabre o editor ao importar de novo o mesmo documento que já estava salvo', async () => {
    const original = docxFile('original');
    clinic({ contract: { draftDocxHash: await sha256Hex(original) } });
    const { user } = await openEditor();
    write();
    await more(user, 'Importar arquivo do Word');
    await user.upload(fileInput(), original);
    const confirm = await screen.findByRole('button', { name: 'Descartar alterações e importar' });
    await waitFor(() => expect(confirm).toBeEnabled());
    await user.click(confirm);
    await waitFor(() => expect(editor.mounts).toBe(2));
    expect(status()).not.toHaveTextContent('Alterações não salvas');
  });

  it('com a importação recusada, explica no próprio diálogo e mantém o editor', async () => {
    clinic({ contract: published, routes: { [DRAFT]: () => reply(400, { error: 'Arquivo inválido.' }) } });
    const { user } = await openEditor();
    await more(user, 'Importar arquivo do Word');
    const dialog = await screen.findByRole('dialog');
    await user.upload(fileInput(), docxFile());
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Importar' })).toBeEnabled());
    await user.click(within(dialog).getByRole('button', { name: 'Importar' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('O arquivo não foi importado. Arquivo inválido.');
    expect(editor.mounts).toBe(1);
  });

  it('ao recarregar ou fechar a aba, o navegador só avisa com alterações não salvas', async () => {
    clinic({ contract: published });
    await openEditor();
    const leave = () => { const event = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(event); return event.defaultPrevented; };
    expect(leave()).toBe(false);
    write();
    expect(leave()).toBe(true);
  });

  it('pergunta antes de seguir um link do app com alterações não salvas', async () => {
    const { writes } = clinic({ contract: published });
    const { user, router } = await openEditor();
    const back = () => user.click(document.querySelector('.contract-back')!);
    write();
    await back();
    await user.click(within(await screen.findByRole('dialog', { name: 'Sair sem salvar o contrato?' })).getByRole('button', { name: 'Continuar aqui' }));
    expect(router.state.location.pathname).toBe('/contratos/c1');
    expect(editor.mounts).toBe(1);
    await back();
    await user.click(await screen.findByRole('button', { name: 'Salvar e sair' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/contratos'));
    expect(writes()).toEqual([PRESIGN, UPLOAD, DRAFT]);
  });

  it('se salvar ao sair falha, fica na tela; sair sem salvar não envia nada', async () => {
    const { called } = clinic({ contract: published, routes: { [UPLOAD]: () => reply(500, {}) } });
    const { user, router } = await openEditor();
    const back = () => user.click(document.querySelector('.contract-back')!);
    write();
    await back();
    await user.click(await screen.findByRole('button', { name: 'Salvar e sair' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(router.state.location.pathname).toBe('/contratos/c1');
    await back();
    await user.click(await screen.findByRole('button', { name: 'Sair sem salvar' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/contratos'));
    expect(called('PUT', '/api/contracts/c1/draft')).toHaveLength(0);
  });

  it('sem alterações, segue o link sem perguntar', async () => {
    clinic({ contract: published });
    const { user, router } = await openEditor();
    await user.click(document.querySelector('.contract-back')!);
    await waitFor(() => expect(router.state.location.pathname).toBe('/contratos'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('edita nome e uso num diálogo, sem mexer no documento', async () => {
    const { called, writes } = clinic({ contract: published });
    const { user } = await openEditor();
    await user.click(button('Editar dados'));
    const name = within(await screen.findByRole('dialog', { name: 'Editar dados' })).getByLabelText('Nome do contrato');
    await user.clear(name);
    await user.type(name, 'Contrato novo');
    await user.click(button('Salvar dados'));
    expect(await screen.findByRole('heading', { level: 1, name: 'Contrato novo' })).toBeInTheDocument();
    expect(called('PATCH', '/api/contracts/c1')[0]!.body).toMatchObject({ title: 'Contrato novo', kind: 'standard', procedureId: null, comboId: null });
    expect(writes()).toEqual(['PATCH /api/contracts/c1']);
    expect(editor.mounts).toBe(1);
  });

  it('explica quando o contrato salvo não abre e mantém baixar e importar', async () => {
    clinic({ contract: published, routes: { 'GET https://storage.example/saved.docx': () => { throw new TypeError('Failed to fetch'); } } });
    const user = userEvent.setup();
    renderAt('/contratos/c1');
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Não foi possível abrir o contrato salvo.');
    expect(within(alert).getByRole('button', { name: 'Tentar de novo' })).toBeInTheDocument();
    expect(button('Nome do paciente')).toBeDisabled();
    await user.click(button('Mais ações'));
    expect(await screen.findByRole('menuitem', { name: 'Importar arquivo do Word' })).not.toHaveAttribute('aria-disabled');
    expect(screen.getByRole('menuitem', { name: 'Baixar em Word' })).not.toHaveAttribute('aria-disabled');
  });

  it('se o editor não carrega, o resto da tela continua', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    editor.failToLoad = true;
    clinic({ contract: published });
    renderAt('/contratos/c1');
    expect(await screen.findByText('Não foi possível carregar o editor.')).toBeInTheDocument();
    expect(button('Recarregar página')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Contrato padrão' })).toBeInTheDocument();
  });

  it('diz que o contrato não existe só depois de carregar a lista', async () => {
    clinic();
    renderAt('/contratos/outro');
    expect(await screen.findByRole('alert')).toHaveTextContent('Contrato não encontrado.');
  });
});

describe('O que muda com o plano', () => {
  it('sem o editor: importa, baixa e copia as variáveis, com o aviso do plano', async () => {
    const { called, calls } = clinic({ plan: 'free', contract: published });
    const user = userEvent.setup();
    renderAt('/contratos/c1');
    expect(await screen.findByRole('heading', { name: 'Arquivo do contrato' })).toBeInTheDocument();
    expect(screen.getByRole('note')).toHaveTextContent('Com o Standard ou o Pró, você escreve o contrato aqui mesmo');
    expect(button('Baixar em Word')).toBeInTheDocument();
    expect(screen.queryByTestId('docx-editor')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Salvar' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Publicar' })).not.toBeInTheDocument();
    expect(button('Nome do paciente')).toHaveAccessibleDescription('Exemplo: Maria Souza Lima');
    await user.click(button('Nome do paciente'));
    expect(await navigator.clipboard.readText()).toBe('{paciente.nome}');
    expect(await screen.findByText('Nome do paciente: copiado. Agora cole no Word.')).toBeInTheDocument();

    await user.click(button('Importar outro arquivo'));
    await user.upload(fileInput(), docxFile());
    await waitFor(() => expect(button('Importar')).toBeEnabled());
    await user.click(button('Importar'));
    await waitFor(() => expect(called('PUT', '/api/contracts/c1/draft')).toHaveLength(1));
    expect(calls.some(({ url }) => url === '/api/contracts/c1/draft/editor')).toBe(false);
  });

  it('sem geração: edita e salva, não publica, e as variáveis ficam para a API conferir', async () => {
    const { writes } = clinic({ contract: published, entitlements: planEntitlements.pro.filter((key) => key !== 'contracts.generation') });
    editor.api.save.mockResolvedValue(await testDocx({ 'word/document.xml': paragraph('{paciente.apelido}') }));
    const { user } = await openEditor();
    expect(screen.queryByRole('button', { name: 'Publicar' })).not.toBeInTheDocument();
    write();
    await user.click(button('Salvar'));
    await waitFor(() => expect(writes()).toEqual([PRESIGN, UPLOAD, DRAFT]));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('sem importação: nem na criação nem no menu do contrato', async () => {
    clinic({ contract: published, entitlements: planEntitlements.pro.filter((key) => key !== 'contracts.docx_import') });
    const { user, router } = await openEditor();
    await user.click(button('Mais ações'));
    expect(await screen.findByRole('menuitem', { name: 'Baixar em Word' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: /Importar/ })).not.toBeInTheDocument();
    await user.keyboard('{Escape}');
    await act(() => router.navigate({ to: '/contratos/novo' }));
    await screen.findByLabelText('Nome do contrato');
    expect(fileInput()).toBeNull();
  });
});

describe('Lista de contratos', () => {
  it('mostra onde é usado e a situação, com o histórico no menu', async () => {
    clinic({ contract: { ...published, draftDocxHash: 'b'.repeat(64), kind: 'procedure', procedureId: 'pr1' } });
    const user = userEvent.setup();
    renderAt('/contratos');
    expect(await screen.findByText('Publicado v1')).toBeInTheDocument();
    expect(await screen.findByText('Procedimento: Peeling · Há mudanças ainda não publicadas')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Editar Contrato padrão' })).toHaveAttribute('href', '/contratos/c1');
    await user.click(button('Mais ações de Contrato padrão'));
    await user.click(await screen.findByRole('menuitem', { name: 'Histórico de versões' }));
    const dialog = await screen.findByRole('dialog', { name: 'Histórico de versões' });
    expect(within(dialog).getByText('v1')).toBeInTheDocument();
    expect(within(dialog).getByText('Atual')).toBeInTheDocument();
  });

  it('confirma antes de excluir e mostra a lista vazia com o caminho para criar', async () => {
    const { called } = clinic({ contract: published });
    const confirm = vi.spyOn(window, 'confirm'), user = userEvent.setup();
    renderAt('/contratos');
    await user.click(await screen.findByRole('button', { name: 'Mais ações de Contrato padrão' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Excluir' }));
    await screen.findByRole('dialog', { name: 'Excluir este contrato?' });
    expect(called('PATCH', '/api/contracts/c1')).toHaveLength(0);
    await user.click(button('Excluir contrato'));
    expect(await screen.findByText('Nenhum contrato ainda')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Criar o primeiro contrato' })).toHaveAttribute('href', '/contratos/novo');
    expect(called('PATCH', '/api/contracts/c1')[0]!.body).toEqual({ active: false });
    expect(confirm).not.toHaveBeenCalled();
  });

  it('quem só consulta o catálogo vê a lista sem ações', async () => {
    clinic({ role: 'professional', contract: published });
    renderAt('/contratos');
    expect(await screen.findByText('Contrato padrão')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Editar|Novo contrato/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Mais ações/ })).not.toBeInTheDocument();
  });
});
