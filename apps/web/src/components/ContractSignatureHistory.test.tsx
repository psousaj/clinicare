import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ContractSignatureHistory } from './ContractSignatureHistory';

const historyResponse = () => ({
  process: { id: 'p1', status: 'pending', statusLabel: 'Pendente', followupContractId: 'c1' },
  contract: { id: 'c1', title: 'Contrato Teste', version: 1, required: true, status: 'pending' },
  document: {
    id: 'd1', currentRevisionId: 'r2', hasExternalSignatures: true,
    revisions: [
      { id: 'r1', version: 1, originLabel: 'Original', hash: 'a'.repeat(64), size: 100, parentRevisionId: null, createdAt: '2026-10-06T09:00:00.000Z', promotedBy: null, downloadUrl: '/api/signature-participants/pp1/revisions/r1/pdf' },
      { id: 'r2', version: 2, originLabel: 'Externa GOV.BR', hash: 'b'.repeat(64), size: 200, parentRevisionId: 'r1', createdAt: '2026-10-06T10:00:00.000Z', promotedBy: { role: 'patient', method: 'govbr_external', methodLabel: 'Externa GOV.BR' }, downloadUrl: '/api/signature-participants/pp1/revisions/r2/pdf' },
    ],
  },
  participants: [
    { id: 'pp1', role: 'patient', roleLabel: 'Paciente', status: 'signed', statusLabel: 'Assinada', signedAt: '2026-10-06T10:00:00.000Z' as string | null, identity: { fullName: 'Paciente Teste' }, methods: [] },
    { id: 'pp2', role: 'professional', roleLabel: 'Representante da clínica', status: 'pending', statusLabel: 'Pendente', signedAt: null, identity: { role: 'professional' }, methods: [] },
  ],
  operations: [],
  externalAttempts: [{ id: 'a1', lifecycleLabel: 'Concluída', validationLabel: 'validada' }],
  events: [{ id: 'e1', type: 'signed', label: 'Assinatura confirmada', occurredAt: '2026-10-06T10:00:00.000Z', participantId: 'pp1', actor: { role: 'patient', name: 'Paciente Teste' }, method: 'Externa GOV.BR', revision: 'revisão 2' }],
  notice: 'Assinatura eletrônica simples. Este histórico não constitui certificado ICP-Brasil.',
});

describe('ContractSignatureHistory', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  const mockHistory = (body: unknown) => {
    globalThis.fetch = vi.fn(async () => ({ ok: true, status: 200, json: async () => body })) as unknown as typeof fetch;
  };
  const openPanel = async () => {
    const user = userEvent.setup();
    render(<QueryClientProvider client={new QueryClient()}><ContractSignatureHistory followupContractId="c1" title="Contrato Teste" /></QueryClientProvider>);
    await user.click(screen.getByRole('button', { name: 'Histórico de assinaturas' }));
    return user;
  };
  // O jsdom não tira da árvore acessível o conteúdo de um <details> fechado.
  const visibleDownloads = () => screen.getAllByRole('link', { name: /baixar/i }).filter((link) => {
    const details = link.closest('details');
    return !details || details.open;
  });

  it('highlights one current document and keeps the revisions collapsed', async () => {
    mockHistory(historyResponse());
    await openPanel();

    const current = await screen.findByRole('region', { name: 'Documento atual' });
    expect(within(current).getByText('Já assinou: Paciente. Falta assinar: Representante da clínica.')).toBeInTheDocument();
    expect(within(current).getByRole('link', { name: 'Baixar PDF' })).toHaveAttribute('href', '/api/signature-participants/pp1/revisions/r2/pdf');
    expect(visibleDownloads()).toHaveLength(1);
    expect(screen.getByText('Ver histórico de revisões').closest('details')).not.toHaveAttribute('open');
    expect(screen.getByText(/Assinatura confirmada/)).not.toBeVisible();
    const request = (fetch as ReturnType<typeof vi.fn>).mock.calls[0][0] as string;
    expect(request).toContain('/api/signature-history?followupContractId=c1');
  });

  it('opens the history with the previous revisions, attempts, participants and timeline', async () => {
    mockHistory(historyResponse());
    const user = await openPanel();
    await user.click(await screen.findByText('Ver histórico de revisões'));

    const [original, latest] = within(screen.getByRole('list', { name: 'Revisões preservadas' })).getAllByRole('listitem');
    expect(original).toHaveTextContent('Revisão 1 · Original');
    expect(within(original!).getByRole('link', { name: 'Baixar PDF da revisão 1' })).toHaveAttribute('href', '/api/signature-participants/pp1/revisions/r1/pdf');
    expect(latest).toHaveTextContent(/Revisão 2 · Externa GOV.BR.*Documento atual/);
    expect(within(latest!).queryByRole('link')).not.toBeInTheDocument();
    expect(visibleDownloads()).toHaveLength(2);
    expect(within(screen.getByRole('list', { name: 'Participantes' })).getAllByRole('listitem')).toHaveLength(2);
    expect(within(screen.getByRole('list', { name: 'Tentativas pelo GOV.BR' })).getByText('Concluída · validada')).toBeVisible();
    expect(within(screen.getByRole('list', { name: 'Linha do tempo' })).getByRole('listitem')).toHaveTextContent('Paciente Teste (Paciente) · Assinatura confirmada · Externa GOV.BR · revisão 2');
    expect(screen.getByText(/não constitui certificado ICP-Brasil/)).toBeVisible();
  });

  it('shows only the notice while the document is still being generated', async () => {
    mockHistory({ ...historyResponse(), document: null, participants: [], externalAttempts: [], events: [], notice: 'O documento do contrato ainda está sendo gerado.' });
    await openPanel();

    expect(await screen.findByText('O documento do contrato ainda está sendo gerado.')).toBeVisible();
    expect(screen.queryByRole('region', { name: 'Documento atual' })).not.toBeInTheDocument();
    expect(screen.queryByText('Ver histórico de revisões')).not.toBeInTheDocument();
  });

  it('shows the patient link action without expanding and copies the link', async () => {
    const pending = historyResponse();
    pending.participants[0].status = 'pending';
    pending.participants[0].statusLabel = 'Pendente';
    pending.participants[0].signedAt = null;
    const writeText = vi.fn(async () => undefined);
    // Instala o mock imediatamente antes do clique: algo no setup do
    // user-event/render substitui navigator.clipboard no meio do caminho.
    const installClipboard = () => Object.defineProperty(window.navigator, 'clipboard', { value: { writeText }, configurable: true });
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    globalThis.fetch = vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      if (url.includes('/refresh')) return { ok: true, status: 200, json: async () => ({ participantId: 'pp1', token: 'tok123' }) };
      return { ok: true, status: 200, json: async () => pending };
    }) as unknown as typeof fetch;
    const user = userEvent.setup();
    render(<QueryClientProvider client={new QueryClient()}><ContractSignatureHistory followupContractId="c1" title="Contrato Teste" /></QueryClientProvider>);

    // Sem abrir o histórico: rótulo, nome, status e ação de copiar já visíveis.
    expect(screen.getByText('Contrato')).toBeInTheDocument();
    const copy = await screen.findByRole('button', { name: /copiar link de assinatura/i });
    expect(calls[0]?.url).toContain('/api/signature-history?followupContractId=c1');
    installClipboard();

    await user.click(copy);
    expect(await screen.findByRole('textbox', { name: 'Link de assinatura' })).toHaveValue(`${location.origin}/assinatura/tok123`);
    expect(writeText).toHaveBeenCalledWith(`${location.origin}/assinatura/tok123`);
    expect(screen.getByRole('button', { name: /copiado!/i })).toBeInTheDocument();
  });
});
