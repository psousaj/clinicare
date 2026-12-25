import '@testing-library/jest-dom/vitest';
import { QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppRouter, createQueryClient } from '../router';

const signatureResponse = () => ({
  participantId: 'participant-1',
  role: 'patient',
  status: 'pending',
  expiresAt: '2026-10-12T00:00:00.000Z',
  document: { id: 'document-1', revisionId: 'revision-1', version: 1, hash: 'a'.repeat(64), size: 100, url: '/public/signatures/test-token/pdf' },
  contract: { id: 'contract-1', title: 'Contrato de teste', version: 1, content: 'Leia este contrato.' },
});

const renderPage = () => {
  const queryClient = createQueryClient();
  const router = createAppRouter(createMemoryHistory({ initialEntries: ['/assinatura/test-token'] }));
  render(<QueryClientProvider client={queryClient}><RouterProvider router={router} /></QueryClientProvider>);
  return queryClient;
};

const { renderPdfPage, triggerSignatureStroke, setSignatureStrokeListener, clearSignatureStrokeListener } = vi.hoisted(() => {
  let signatureStrokeListener: (() => void) | undefined;
  return {
    renderPdfPage: vi.fn(() => ({ promise: Promise.resolve() })),
    triggerSignatureStroke: () => signatureStrokeListener?.(),
    setSignatureStrokeListener: (listener: () => void) => { signatureStrokeListener = listener; },
    clearSignatureStrokeListener: () => { signatureStrokeListener = undefined; },
  };
});

vi.mock('pdfjs-dist', () => ({
  GlobalWorkerOptions: { workerSrc: '' },
  getDocument: () => ({
    promise: Promise.resolve({
      numPages: 2,
      getPage: async () => ({
        getViewport: () => ({ width: 612, height: 792 }),
         render: renderPdfPage,
      }),
    }),
  }),
}));

vi.mock('signature_pad', () => ({
  default: class SignaturePadMock {
    off() {}
    clear() {}
    isEmpty() { return false; }
    addEventListener(event: string, listener: () => void) { if (event === 'endStroke') setSignatureStrokeListener(listener); }
    removeEventListener() { clearSignatureStrokeListener(); }
    toDataURL() { return 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='; }
  },
}));

describe('patient signature workspace', () => {
  beforeEach(() => {
    cleanup();
    renderPdfPage.mockClear();
    clearSignatureStrokeListener();
    globalThis.fetch = vi.fn(async (url: string) => {
      if (url === '/public/signatures/test-token') return { ok: true, status: 200, json: async () => signatureResponse() };
      if (url === '/public/signatures/test-token/confirm') return { ok: true, status: 200, json: async () => ({ signed: true }) };
      if (url === '/public/signatures/test-token/preview') return { ok: true, status: 200, headers: { get: () => 'a'.repeat(64) }, blob: async () => new Blob(['%PDF-1.4']) };
      return { ok: true, status: 200, json: async () => ({}) };
    }) as unknown as typeof fetch;
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('walks read, sign and confirm steps and submits normalized placement after explicit confirmation', async () => {
    const user = userEvent.setup();
    const queryClient = renderPage();

    expect(await screen.findByRole('heading', { name: 'Contrato de teste' })).toBeInTheDocument();
    // Leitura contínua das páginas (passo 1 de 3).
    expect(await screen.findByText(/Página 1 de 2/)).toBeInTheDocument();
    await user.click((await screen.findAllByRole('button', { name: 'Continuar para assinatura' }))[0]!);
    // Assinatura com canvas grande (passo 2 de 3); o mock nunca está vazio,
    // então o Continuar captura o traço como um desenho real faria no onEnd.
    expect(await screen.findByLabelText('Área para desenhar sua assinatura')).toBeInTheDocument();
    await user.click((await screen.findAllByRole('button', { name: 'Continuar' }))[0]!);
    // Confirmação com prévia automática (passo 3 de 3).
    await waitFor(() => expect(screen.getByLabelText('Página 1 de 2 da prévia')).toBeInTheDocument());
    await waitFor(() => expect((fetch as ReturnType<typeof vi.fn>).mock.calls.some(([url]) => url === '/public/signatures/test-token/preview')).toBe(true));
    queryClient.setQueryData(['signature', 'test-token'], {
      ...signatureResponse(),
      document: { ...signatureResponse().document, revisionId: 'revision-2', version: 2, hash: 'b'.repeat(64) },
    });
    await user.click(screen.getByRole('checkbox', { name: /li e concordo/i }));
    await user.click((await screen.findAllByRole('button', { name: 'Assinar documento' }))[0]!);

    await waitFor(() => expect(screen.getByRole('heading', { name: 'Documento assinado!' })).toBeInTheDocument());
    const request = (fetch as ReturnType<typeof vi.fn>).mock.calls.find(([url, init]) => url === '/public/signatures/test-token/confirm' && init?.method === 'POST');
    expect(request).toBeDefined();
    const body = JSON.parse(request![1].body as string);
    expect(body.evidence.baseRevisionId).toBe('revision-1');
    expect(body.evidence.documentId).toBe('document-1');
    expect(body.evidence.signaturePng).toMatch(/^data:image\/png;base64,/);
    expect(body.evidence.placement.pageIndex).toBe(1);
    expect(body.evidence.placement.x).toBeGreaterThanOrEqual(0);
    expect(body.evidence.placement.x + body.evidence.placement.width).toBeLessThanOrEqual(1);
    expect(body.evidence.confirmed).toBe(true);
    const previewRequest = (fetch as ReturnType<typeof vi.fn>).mock.calls.find(([url]) => url === '/public/signatures/test-token/preview');
    const previewBody = JSON.parse(previewRequest![1].body as string);
    expect(body.evidence).toMatchObject({
      documentId: previewBody.documentId,
      baseRevisionId: previewBody.baseRevisionId,
      signaturePng: previewBody.signaturePng,
      idempotencyKey: previewBody.idempotencyKey,
      fingerprint: previewBody.fingerprint,
      previewHash: 'a'.repeat(64),
    });
  });

  it('explains a preview mismatch without claiming the document revision is stale', async () => {
    globalThis.fetch = vi.fn(async (url: string) => {
      if (url === '/public/signatures/test-token') return { ok: true, status: 200, json: async () => signatureResponse() };
      if (url === '/public/signatures/test-token/preview') return { ok: true, status: 200, headers: { get: () => 'a'.repeat(64) }, blob: async () => new Blob(['%PDF-1.4']) };
      if (url === '/public/signatures/test-token/confirm') return { ok: false, status: 409, json: async () => ({ code: 'SIGNATURE_PREVIEW_MISMATCH', error: 'A prévia do PDF não corresponde à confirmação.' }) };
      return { ok: true, status: 200, json: async () => ({}) };
    }) as unknown as typeof fetch;
    const user = userEvent.setup();
    renderPage();

    expect(await screen.findByRole('heading', { name: 'Contrato de teste' })).toBeInTheDocument();
    expect(await screen.findByText(/Página 1 de 2/)).toBeInTheDocument();
    await user.click((await screen.findAllByRole('button', { name: 'Continuar para assinatura' }))[0]!);
    await user.click((await screen.findAllByRole('button', { name: 'Continuar' }))[0]!);
    await waitFor(() => expect(screen.getByLabelText('Página 1 de 2 da prévia')).toBeInTheDocument());
    await user.click(screen.getByRole('checkbox', { name: /li e concordo/i }));
    await user.click((await screen.findAllByRole('button', { name: 'Assinar documento' }))[0]!);

    expect(await screen.findByText('A prévia não corresponde aos dados da assinatura. Gere uma nova prévia antes de confirmar.')).toBeInTheDocument();
    expect(screen.queryByText(/O documento foi atualizado antes da confirmação/)).not.toBeInTheDocument();
  });

  it('asks the participant to review the current document when preview creation is stale', async () => {
    globalThis.fetch = vi.fn(async (url: string) => {
      if (url === '/public/signatures/test-token') return { ok: true, status: 200, json: async () => signatureResponse() };
      if (url === '/public/signatures/test-token/preview') return { ok: false, status: 409, json: async () => ({ code: 'STALE_DOCUMENT_REVISION', currentRevisionId: 'revision-2', currentVersion: 2 }) };
      return { ok: true, status: 200, json: async () => ({}) };
    }) as unknown as typeof fetch;
    const user = userEvent.setup();
    renderPage();

    expect(await screen.findByRole('heading', { name: 'Contrato de teste' })).toBeInTheDocument();
    expect(await screen.findByText(/Página 1 de 2/)).toBeInTheDocument();
    await user.click((await screen.findAllByRole('button', { name: 'Continuar para assinatura' }))[0]!);
    await user.click((await screen.findAllByRole('button', { name: 'Continuar' }))[0]!);

    expect(await screen.findByText('O documento foi atualizado antes da prévia. Recarregue a página para revisar a versão atual.')).toBeInTheDocument();
  });

  it('keeps a downgraded public signing link read-only and explains the restriction', async () => {
    globalThis.fetch = vi.fn(async (url: string) => {
      if (url === '/public/signatures/test-token') return { ok: true, status: 200, json: async () => ({ ...signatureResponse(), canSign: false }) };
      return { ok: true, status: 200, json: async () => ({}) };
    }) as unknown as typeof fetch;
    renderPage();
    expect(await screen.findByRole('heading', { name: 'Este link está temporariamente em modo de consulta' })).toBeInTheDocument();
    expect(screen.getByText(/nenhuma assinatura ou alteração foi registrada/i)).toBeInTheDocument();
    expect(screen.queryByLabelText('Área para desenhar sua assinatura')).not.toBeInTheDocument();
    expect((fetch as ReturnType<typeof vi.fn>).mock.calls.some(([url]) => String(url).endsWith('/confirm') || String(url).endsWith('/preview'))).toBe(false);
  });

  it('closes mobile fullscreen before the explicit Continue advances to confirmation', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {}, addListener() {} }));
    const user = userEvent.setup();
    renderPage();

    expect(await screen.findByRole('heading', { name: 'Contrato de teste' })).toBeInTheDocument();
    expect(await screen.findByText(/Página 1 de 2/)).toBeInTheDocument();
    await user.click((await screen.findAllByRole('button', { name: 'Continuar para assinatura' }))[0]!);
    const canvas = await screen.findByLabelText('Área para desenhar sua assinatura');
    fireEvent.pointerDown(canvas);
    fireEvent.pointerUp(canvas);
    expect(await screen.findByRole('button', { name: 'Fechar modo ampliado' })).toBeInTheDocument();
    act(() => triggerSignatureStroke());
    fireEvent.click(screen.getByRole('button', { name: 'Fechar modo ampliado' }));
    expect(screen.queryByRole('button', { name: 'Fechar modo ampliado' })).not.toBeInTheDocument();
    expect((fetch as ReturnType<typeof vi.fn>).mock.calls.some(([url]) => url === '/public/signatures/test-token/confirm')).toBe(false);
    await user.click((await screen.findAllByRole('button', { name: 'Continuar' }))[0]!);
    await waitFor(() => expect(screen.getByLabelText('Página 1 de 2 da prévia')).toBeInTheDocument());
    await waitFor(() => expect((fetch as ReturnType<typeof vi.fn>).mock.calls.some(([url]) => url === '/public/signatures/test-token/preview')).toBe(true));
    const previewRequest = (fetch as ReturnType<typeof vi.fn>).mock.calls.find(([url]) => url === '/public/signatures/test-token/preview');
    const previewBody = JSON.parse(previewRequest![1].body as string);
    expect(previewBody.signaturePng).toMatch(/^data:image\/png;base64,/);
    await user.click(screen.getByRole('checkbox', { name: /li e concordo/i }));
    await user.click((await screen.findAllByRole('button', { name: 'Assinar documento' }))[0]!);
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Documento assinado!' })).toBeInTheDocument());
    const confirmRequest = (fetch as ReturnType<typeof vi.fn>).mock.calls.find(([url]) => url === '/public/signatures/test-token/confirm');
    const confirmBody = JSON.parse(confirmRequest![1].body as string);
    expect(confirmBody.evidence.signaturePng).toBe(previewBody.signaturePng);
  });

  it('keeps the PDF mounted when dragging the signature box and never auto-loads a hidden preview', async () => {
    const user = userEvent.setup();
    renderPage();

    expect(await screen.findByRole('heading', { name: 'Contrato de teste' })).toBeInTheDocument();
    expect(await screen.findByText(/Página 1 de 2/)).toBeInTheDocument();
    await user.click((await screen.findAllByRole('button', { name: 'Continuar para assinatura' }))[0]!);
    await user.click((await screen.findAllByRole('button', { name: 'Continuar' }))[0]!);
    await waitFor(() => expect(screen.getByLabelText('Página 1 de 2 da prévia')).toBeInTheDocument());
    // O blob candidato não pode ser carregado num iframe escondido: no mobile
    // isso dispara o download do PDF sozinho.
    expect(screen.queryByTitle('Prévia do PDF candidato')).not.toBeInTheDocument();
    const slider = await screen.findByRole('slider', { name: 'Posição da assinatura' });
    fireEvent.pointerDown(slider, { clientX: 100, clientY: 100, pointerId: 1 });
    fireEvent.pointerMove(window, { clientX: 140, clientY: 130 });
    fireEvent.pointerUp(window);
    // Arrastar a caixinha invalida a evidência, mas a prévia interativa
    // continua montada para reposicionar antes de confirmar.
    expect(await screen.findByLabelText('Página 1 de 2 da prévia')).toBeInTheDocument();
    expect(await screen.findByRole('slider', { name: 'Posição da assinatura' })).toBeInTheDocument();
  });

  it('renders the PDF again when returning from signing to reading', async () => {
    const user = userEvent.setup();
    renderPage();

    expect(await screen.findByRole('heading', { name: 'Contrato de teste' })).toBeInTheDocument();
    expect(await screen.findByText(/Página 1 de 2/)).toBeInTheDocument();
    await waitFor(() => expect(renderPdfPage).toHaveBeenCalled());
    const initialRenderCount = renderPdfPage.mock.calls.length;
    await user.click((await screen.findAllByRole('button', { name: 'Continuar para assinatura' }))[0]!);
    expect(await screen.findByLabelText('Área para desenhar sua assinatura')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Voltar à leitura' }));
    await waitFor(() => expect(renderPdfPage.mock.calls.length).toBeGreaterThan(initialRenderCount));
    expect(screen.getByText(/Página 1 de 2/)).toBeInTheDocument();
  });

  it('allows only backward navigation from the signing breadcrumb', async () => {
    const user = userEvent.setup();
    renderPage();

    expect(await screen.findByText(/Página 1 de 2/)).toBeInTheDocument();
    await user.click((await screen.findAllByRole('button', { name: 'Continuar para assinatura' }))[0]!);
    expect(await screen.findByRole('button', { name: 'Voltar para Revisar' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Voltar para Concluir' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Voltar para Revisar' }));
    expect(await screen.findByRole('region', { name: 'Leitura do documento' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Voltar para Assinar' })).not.toBeInTheDocument();
  });

  it('notifies the patient and suggests reloading on a stale-document conflict', async () => {
    globalThis.fetch = vi.fn(async (url: string) => {
      if (url === '/public/signatures/test-token') return { ok: true, status: 200, json: async () => signatureResponse() };
      if (url === '/public/signatures/test-token/confirm') return { ok: false, status: 409, json: async () => ({ error: 'STALE_DOCUMENT_REVISION', code: 'STALE_DOCUMENT_REVISION' }) };
      if (url === '/public/signatures/test-token/preview') return { ok: true, status: 200, headers: { get: () => 'a'.repeat(64) }, blob: async () => new Blob(['%PDF-1.4']) };
      return { ok: true, status: 200, json: async () => ({}) };
    }) as unknown as typeof fetch;

    const user = userEvent.setup();
    renderPage();
    expect(await screen.findByRole('heading', { name: 'Contrato de teste' })).toBeInTheDocument();
    expect(await screen.findByText(/Página 1 de 2/)).toBeInTheDocument();
    await user.click((await screen.findAllByRole('button', { name: 'Continuar para assinatura' }))[0]!);
    await user.click((await screen.findAllByRole('button', { name: 'Continuar' }))[0]!);
    await waitFor(() => expect(screen.getByLabelText('Página 1 de 2 da prévia')).toBeInTheDocument());
    await user.click(screen.getByRole('checkbox', { name: /li e concordo/i }));
    await user.click((await screen.findAllByRole('button', { name: 'Assinar documento' }))[0]!);

    expect(await screen.findByText(/O documento foi atualizado antes da confirmação/i)).toBeInTheDocument();
  });

  it('walks through the GOV.BR export, import and validated acceptance', async () => {
    globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/public/signatures/test-token') return { ok: true, status: 200, json: async () => signatureResponse() };
      if (url === '/public/signatures/test-token/external/export') return { ok: true, status: 200, json: async () => ({ attemptId: 'attempt-1', exportHash: 'a'.repeat(64), exportSize: 100, expiresAt: new Date(Date.now() + 3600000).toISOString() }) };
      if (url === '/public/signatures/test-token/external/import') return { ok: true, status: 200, json: async () => ({ receiptId: 'receipt-1', attemptId: 'attempt-1', validationStatus: 'validada', reason: 'ok', signer: { commonName: 'Paciente Teste' }, certificateFingerprint: 'b'.repeat(64) }) };
      if (url === '/public/signatures/test-token/external/confirm') {
        const body = JSON.parse(init?.body as string);
        expect(body.confirmed).toBe(true);
        expect(body.attemptId).toBe('attempt-1');
        return { ok: true, status: 200, json: async () => ({ signed: true }) };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    }) as unknown as typeof fetch;

    const user = userEvent.setup();
    renderPage();
    expect(await screen.findByRole('heading', { name: 'Contrato de teste' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /usar assinatura gov\.br/i }));
    expect(await screen.findByRole('heading', { name: 'Assinar pelo GOV.BR' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Exportar revisão para o GOV.BR' }));
    expect(await screen.findByText(/Baixar o PDF exato da revisão/i)).toBeInTheDocument();
    const file = new File(['%PDF-1.4 signed'], 'retorno.pdf', { type: 'application/pdf' });
    await user.upload(screen.getByLabelText(/PDF retornado pelo GOV.BR/i), file);
    expect(await screen.findByText(/validada/i)).toBeInTheDocument();
    expect(await screen.findByText(/Paciente Teste/i)).toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: /assinei este documento no GOV.BR/i }));
    await user.click(screen.getByRole('button', { name: 'Confirmar retorno validado' }));
    expect(await screen.findByText(/Retorno validado e incorporado/i)).toBeInTheDocument();
  });

  const mockHistory = (history: () => { ok: boolean; status: number; json: () => Promise<unknown> }) => {
    globalThis.fetch = vi.fn(async (url: string) => {
      if (url === '/public/signatures/test-token') return { ok: true, status: 200, json: async () => signatureResponse() };
      if (url === '/public/signatures/test-token/history') return history();
      return { ok: true, status: 200, json: async () => ({}) };
    }) as unknown as typeof fetch;
  };
  const historyResponse = () => ({
    process: { id: 'p1', status: 'pending', statusLabel: 'Pendente', followupContractId: 'c1' },
    participants: [
      { id: 'participant-1', roleLabel: 'Paciente', status: 'pending', statusLabel: 'Pendente', signedAt: null },
      { id: 'participant-2', roleLabel: 'Representante da clínica', status: 'signed', statusLabel: 'Assinada', signedAt: '2026-10-06T10:00:00.000Z' },
    ],
    document: {
      currentRevisionId: 'r2',
      revisions: [
        { id: 'r1', version: 1, originLabel: 'Original', createdAt: '2026-10-06T09:00:00.000Z', downloadUrl: '/public/signatures/test-token/revisions/r1/pdf', promotedBy: null },
        { id: 'r2', version: 2, originLabel: 'Manuscrita local', createdAt: '2026-10-06T10:00:00.000Z', downloadUrl: '/public/signatures/test-token/revisions/r2/pdf', promotedBy: { methodLabel: 'Manuscrita local' } },
      ],
    },
    events: [{ id: 'e1', label: 'Assinatura confirmada', occurredAt: '2026-10-06T10:00:00.000Z', method: 'Manuscrita local', revision: 'revisão 2', actor: { role: 'professional', name: 'Representante da clínica' } }],
    notice: 'Assinatura eletrônica simples. Este histórico não constitui certificado ICP-Brasil.',
  });

  // O jsdom não tira da árvore acessível o conteúdo de um <details> fechado.
  const visibleDownloads = () => screen.getAllByRole('link', { name: /baixar/i }).filter((link) => {
    const details = link.closest('details');
    return !details || details.open;
  });

  it('shows a single current document with who signed and keeps the revisions collapsed', async () => {
    mockHistory(() => ({ ok: true, status: 200, json: async () => historyResponse() }));
    renderPage();

    const current = await screen.findByRole('region', { name: 'Documento atual' });
    expect(await within(current).findByText('Já assinou: Representante da clínica. Falta assinar: você.')).toBeInTheDocument();
    expect(within(current).getByRole('link', { name: 'Baixar PDF' })).toHaveAttribute('href', '/public/signatures/test-token/pdf');
    // Fechado, o histórico não oferece nenhum outro PDF.
    expect(visibleDownloads()).toHaveLength(1);
    expect(screen.getByText('Ver histórico de revisões').closest('details')).not.toHaveAttribute('open');
    expect(screen.getByText(/Assinatura confirmada/)).not.toBeVisible();
  });

  it('opens the history with the previous revisions, events and neutral notice', async () => {
    mockHistory(() => ({ ok: true, status: 200, json: async () => historyResponse() }));
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByText('Ver histórico de revisões'));
    const revisions = await screen.findByRole('list', { name: 'Revisões preservadas' });
    const [original, latest] = within(revisions).getAllByRole('listitem');
    expect(original).toHaveTextContent('Revisão 1 · Original');
    expect(within(original!).getByRole('link', { name: 'Baixar PDF da revisão 1' })).toHaveAttribute('href', '/public/signatures/test-token/revisions/r1/pdf');
    expect(latest).toHaveTextContent(/Revisão 2 · Manuscrita local.*Documento atual/);
    expect(within(latest!).queryByRole('link')).not.toBeInTheDocument();
    expect(within(screen.getByRole('list', { name: 'Participantes' })).getAllByRole('listitem')).toHaveLength(2);
    expect(visibleDownloads()).toHaveLength(2);
    expect(screen.getByText(/Assinatura confirmada · Manuscrita local · revisão 2/)).toBeVisible();
    expect(screen.getByText(/não constitui certificado ICP-Brasil/i)).toBeVisible();
  });

  it('keeps the current document downloadable when the history fails and retries on demand', async () => {
    let fail = true;
    mockHistory(() => fail
      ? { ok: false, status: 500, json: async () => ({ error: 'falhou' }) }
      : { ok: true, status: 200, json: async () => historyResponse() });
    const user = userEvent.setup();
    renderPage();

    expect(await screen.findByText('Não foi possível verificar quem já assinou.', {}, { timeout: 5_000 })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Baixar PDF' })).toBeInTheDocument();
    fail = false;
    await user.click(screen.getByText('Ver histórico de revisões'));
    expect(await screen.findByRole('link', { name: 'Baixar PDF da revisão 1' })).toBeInTheDocument();
  });

  it('warns against covering previous external signatures', async () => {
    globalThis.fetch = vi.fn(async (url: string) => {
      if (url === '/public/signatures/test-token') return { ok: true, status: 200, json: async () => ({ ...signatureResponse(), hasExternalSignatures: true }) };
      return { ok: true, status: 200, json: async () => ({}) };
    }) as unknown as typeof fetch;

    renderPage();
    expect(await screen.findByText(/sem cobrir as assinaturas anteriores/i)).toBeInTheDocument();
  });

  it('hides GOV.BR option when canGovBr is false', async () => {
    globalThis.fetch = vi.fn(async (url: string) => {
      if (url === '/public/signatures/test-token') return { ok: true, status: 200, json: async () => ({ ...signatureResponse(), canGovBr: false }) };
      return { ok: true, status: 200, json: async () => ({}) };
    }) as unknown as typeof fetch;

    renderPage();
    expect(await screen.findByRole('heading', { name: 'Contrato de teste' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Prefere o GOV\.BR\?/i })).not.toBeInTheDocument();
    expect(screen.getByText('Ver histórico de revisões')).toBeInTheDocument();
  });
});
