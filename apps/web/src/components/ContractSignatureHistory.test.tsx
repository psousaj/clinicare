import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ComponentProps } from 'react';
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
  type Props = Partial<ComponentProps<typeof ContractSignatureHistory>>;
  const tree = (client: QueryClient, props: Props = {}) => <QueryClientProvider client={client}><ContractSignatureHistory followupContractId="c1" patientId="p1" title="Contrato Teste" {...props} /></QueryClientProvider>;
  const show = (props?: Props) => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = render(tree(client, props));
    return { user: userEvent.setup(), update: (next: Props) => view.rerender(tree(client, next)) };
  };
  const nobodySigned = () => {
    const body = historyResponse();
    Object.assign(body.participants[0]!, { status: 'pending', statusLabel: 'Pendente', signedAt: null });
    return body;
  };
  const generatingResponse = () => ({ ...historyResponse(), process: { ...historyResponse().process, status: 'generating', statusLabel: 'Gerando documento' }, document: null, participants: [], externalAttempts: [], events: [], notice: 'O documento do contrato ainda está sendo gerado.' });
  const historyToggle = () => screen.queryByRole('button', { name: 'Histórico de Contrato Teste' });
  const openMenu = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(await screen.findByRole('button', { name: 'Mais ações de Contrato Teste' }));
    return screen.findByRole('menu');
  };

  it('says once who is missing and offers the current PDF', async () => {
    mockHistory(historyResponse());
    show({ signedAt: '2026-10-06T10:00:00.000Z' });

    expect(await screen.findByText('Falta assinar: Representante da clínica')).toBeVisible();
    expect(screen.getAllByText(/assina|pendente/i)).toHaveLength(1);
    expect(screen.getAllByText('Contrato Teste')).toHaveLength(1);
    expect(screen.getAllByRole('link')).toHaveLength(1);
    expect(screen.getByRole('link', { name: 'Baixar PDF de Contrato Teste' })).toHaveAttribute('href', '/api/signature-participants/pp1/revisions/r2/pdf');
    expect(screen.queryByRole('button', { name: /mais ações/i })).not.toBeInTheDocument();
    expect(historyToggle()).toHaveAttribute('aria-expanded', 'false');
    const request = (fetch as ReturnType<typeof vi.fn>).mock.calls[0][0] as string;
    expect(request).toContain('/api/signature-history?followupContractId=c1');
  });

  it('says when everyone signed', async () => {
    const body = historyResponse();
    body.participants[1]!.status = 'signed';
    mockHistory(body);
    show();
    expect(await screen.findByText('Assinado por todos')).toBeVisible();
  });

  it('opens revisions, attempts, participants and events in a single step', async () => {
    mockHistory(historyResponse());
    const { user } = show();
    await screen.findByText('Falta assinar: Representante da clínica');
    historyToggle()!.focus();
    await user.keyboard('{Enter}');

    expect(historyToggle()).toHaveAttribute('aria-expanded', 'true');
    const panel = within(screen.getByRole('region', { name: 'Histórico de Contrato Teste' }));
    const [original, latest] = within(panel.getByRole('list', { name: 'Revisões preservadas' })).getAllByRole('listitem');
    expect(original).toHaveTextContent('Revisão 1 · Original');
    expect(within(original!).getByRole('link', { name: 'Baixar PDF da revisão 1' })).toHaveAttribute('href', '/api/signature-participants/pp1/revisions/r1/pdf');
    expect(latest).toHaveTextContent(/Revisão 2 · Externa GOV.BR.*Documento atual/);
    expect(within(latest!).queryByRole('link')).not.toBeInTheDocument();
    expect(within(panel.getByRole('list', { name: 'Participantes' })).getAllByRole('listitem')).toHaveLength(2);
    expect(within(panel.getByRole('list', { name: 'Tentativas pelo GOV.BR' })).getByText('Concluída · validada')).toBeVisible();
    expect(within(panel.getByRole('list', { name: 'Linha do tempo' })).getByRole('listitem')).toHaveTextContent('Paciente Teste (Paciente) · Assinatura confirmada · Externa GOV.BR · revisão 2');
    expect(panel.getByText(/não constitui certificado ICP-Brasil/)).toBeVisible();
    expect(screen.queryByText('Ver histórico de revisões')).not.toBeInTheDocument();

    await user.keyboard('{Enter}');
    expect(screen.queryByRole('list', { name: 'Participantes' })).not.toBeInTheDocument();
  });

  it('explains that the document is being generated and keeps the rare actions in the menu', async () => {
    mockHistory(generatingResponse());
    const { user } = show({ status: 'generating', reprocessable: true });

    expect(await screen.findByText(/^Gerando o documento\. As assinaturas começam/)).toBeVisible();
    const menu = within(await openMenu(user));
    expect(historyToggle()).not.toBeInTheDocument();
    expect(menu.getByRole('menuitem', { name: /reprocessar pdf/i })).toBeVisible();
    await user.click(menu.getByRole('menuitem', { name: 'Gerar documento agora' }));
    expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/api/followup-contracts/c1/generate'), expect.objectContaining({ method: 'POST' }));
  });

  it('says why the generation failed, with the retry beside it, and reads the reason again if it fails once more', async () => {
    const reasons = ['Falta o CPF do paciente. Complete o cadastro e gere o contrato de novo.', 'Não foi possível gerar o PDF. Tente de novo; se continuar, fale com o suporte.'];
    let attempts = 0;
    globalThis.fetch = vi.fn(async (url: string) => String(url).endsWith('/generate')
      ? (attempts += 1, { ok: false, status: 400, json: async () => ({ error: 'x' }) })
      : { ok: true, status: 200, json: async () => ({ ...generatingResponse(), generationError: reasons[attempts] }) }) as unknown as typeof fetch;
    const { user } = show({ status: 'failed' });

    expect(screen.getByText('Falha na geração')).toBeVisible();
    expect(await screen.findByText(reasons[0]!)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Tentar gerar de novo' }));
    expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/api/followup-contracts/c1/generate'), expect.objectContaining({ method: 'POST' }));
    expect(await screen.findByText(reasons[1]!)).toBeVisible();
  });

  it('asks before reprocessing the PDF from the menu', async () => {
    mockHistory(nobodySigned());
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const { user } = show({ reprocessable: true });
    const reprocessed = () => (fetch as ReturnType<typeof vi.fn>).mock.calls.some(([url]) => String(url).endsWith('/c1/reprocess'));

    await screen.findByText('Faltam assinar: Paciente e Representante da clínica');
    expect(screen.queryByText('Reprocessar PDF')).not.toBeInTheDocument();
    await user.click(within(await openMenu(user)).getByRole('menuitem', { name: /reprocessar pdf/i }));
    expect(confirm).toHaveBeenCalledOnce();
    expect(reprocessed()).toBe(false);

    confirm.mockReturnValue(true);
    await user.click(within(await openMenu(user)).getByRole('menuitem', { name: /reprocessar pdf/i }));
    await waitFor(() => expect(reprocessed()).toBe(true));
  });

  it('blocks what changes the contract while the followup is frozen, but still downloads', async () => {
    mockHistory(nobodySigned());
    const { user } = show({ reprocessable: true, frozen: true });

    expect(await screen.findByRole('link', { name: 'Baixar PDF de Contrato Teste' })).toBeVisible();
    expect(screen.queryByRole('button', { name: /copiar link/i })).not.toBeInTheDocument();
    const item = within(await openMenu(user)).getByRole('menuitem', { name: /reprocessar pdf/i });
    expect(item).toHaveAttribute('aria-disabled', 'true');
    expect(item).toHaveTextContent('Acompanhamento congelado no plano Free.');
  });

  it('updates the line when the patient signs with the page open', async () => {
    let body = nobodySigned();
    globalThis.fetch = vi.fn(async () => ({ ok: true, status: 200, json: async () => body })) as unknown as typeof fetch;
    const { update } = show({ status: 'ready', signedAt: null });
    await screen.findByText('Faltam assinar: Paciente e Representante da clínica');

    body = historyResponse();
    update({ status: 'ready', signedAt: '2026-10-06T10:00:00.000Z' });
    expect(await screen.findByText('Falta assinar: Representante da clínica')).toBeVisible();
  });

  it('keeps the known state and offers a retry when the details do not load', async () => {
    globalThis.fetch = vi.fn(async () => ({ ok: false, status: 500, json: async () => ({ error: 'Falhou.' }) })) as unknown as typeof fetch;
    const { user } = show({ signedAt: '2026-10-06T10:00:00.000Z' });
    const retry = await screen.findByRole('button', { name: 'Tentar de novo' });
    expect(screen.getByText('Assinado pelo paciente. Não foi possível carregar os detalhes.')).toBeVisible();

    mockHistory(historyResponse());
    await user.click(retry);
    expect(await screen.findByText('Falta assinar: Representante da clínica')).toBeVisible();
  });

  it('without a phone it can read, keeps copying the link as the visible action', async () => {
    const pending = nobodySigned();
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
    const { user } = show();

    // Sem abrir o histórico, a ação de copiar já está visível.
    const copy = await screen.findByRole('button', { name: /copiar link de assinatura/i });
    expect(calls[0]?.url).toContain('/api/signature-history?followupContractId=c1');
    installClipboard();

    await user.click(copy);
    expect(await screen.findByRole('textbox', { name: 'Link de assinatura' })).toHaveValue(`${location.origin}/assinatura/tok123`);
    expect(writeText).toHaveBeenCalledWith(`${location.origin}/assinatura/tok123`);
    expect(screen.getByRole('button', { name: /copiado!/i })).toBeInTheDocument();
  });
});
