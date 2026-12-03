import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SaasPlansPage } from './planos-saas';

const { useQueryMock } = vi.hoisted(() => ({ useQueryMock: vi.fn() }));
vi.mock('@tanstack/react-query', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-query')>();
  return { ...actual, useQuery: useQueryMock };
});

describe('SaaS plan comparison', () => {
  afterEach(cleanup);
  beforeEach(() => {
    useQueryMock.mockReset();
    useQueryMock.mockImplementation((options: { queryKey: string[] }) => options.queryKey[0] === 'saas-plans'
      ? { data: [
          { id: 'free', name: 'Free', capabilities: ['attendances.single_sessions'], priceCents: null, billingInterval: null },
          { id: 'standard', name: 'Standard', capabilities: ['attendances.single_sessions', 'contracts.generation'], priceCents: null, billingInterval: null },
          { id: 'pro', name: 'Pró', capabilities: ['attendances.single_sessions', 'contracts.generation', 'events'], priceCents: null, billingInterval: null },
        ], isPending: false, isError: false }
      : { data: { effectivePlan: 'free', subscription: null }, isPending: false, isError: false });
  });

  it('shows all plans, configurable pricing status, and states that requesting does not grant access', () => {
    const queryClient = new QueryClient();
    render(<QueryClientProvider client={queryClient}><SaasPlansPage /></QueryClientProvider>);

    expect(screen.getByRole('heading', { name: 'Planos da Clínicare' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Free' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Standard' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Pró' })).toBeTruthy();
    expect(screen.getByText('Grátis')).toBeTruthy();
    expect(screen.getAllByText('Preço a definir')).toHaveLength(2);
    expect(screen.getByText(/Solicitar um plano não altera o acesso na hora/)).toBeTruthy();
    expect(screen.getByText('Plano efetivo')).toBeTruthy();
    expect(screen.getByText('Sem assinatura paga')).toBeTruthy();
    // Cada plano lista só o que acrescenta ao anterior.
    expect(screen.getAllByText('Atendimentos avulsos')).toHaveLength(1);
    expect(screen.getAllByText('Geração de contratos com dados do paciente')).toHaveLength(1);
    expect(screen.getByText('Tudo do Free, mais:')).toBeTruthy();
    expect(screen.getByText('Tudo do Standard, mais:')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Solicitar Standard' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Solicitar Pró' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Voltar ao Free' })).toBeNull();
  });

  it('formats a configured price with its billing interval', () => {
    useQueryMock.mockImplementation((options: { queryKey: string[] }) => options.queryKey[0] === 'saas-plans'
      ? { data: [
          { id: 'free', name: 'Free', capabilities: [], priceCents: null, billingInterval: null },
          { id: 'standard', name: 'Standard', capabilities: [], priceCents: 14990, billingInterval: 'month' },
        ], isPending: false, isError: false }
      : { data: { effectivePlan: 'free', subscription: null, pendingRequest: null }, isPending: false, isError: false });
    render(<QueryClientProvider client={new QueryClient()}><SaasPlansPage /></QueryClientProvider>);
    expect(screen.getByText(/R\$\s149,90 \/ mês/)).toBeTruthy();
  });

  it('sends a plan request to the API without changing the effective plan', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ id: 'request-1' }), { status: 201, headers: { 'content-type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);
    try {
      render(<QueryClientProvider client={new QueryClient()}><SaasPlansPage /></QueryClientProvider>);
      fireEvent.click(screen.getByRole('button', { name: 'Solicitar Standard' }));
      await waitFor(() => expect(fetchMock).toHaveBeenCalled());
      const [path, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
      expect(path).toBe('/api/saas/plan-requests');
      expect(init.method).toBe('POST');
      expect(JSON.parse(init.body as string)).toEqual({ planId: 'standard' });
      expect(screen.getByText('Plano efetivo da clínica:').parentElement?.textContent).toContain('Free');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('shows a pending request, blocks new requests, and offers to withdraw it', () => {
    useQueryMock.mockImplementation((options: { queryKey: string[] }) => options.queryKey[0] === 'saas-plans'
      ? { data: [
          { id: 'free', name: 'Free', capabilities: [], priceCents: null, billingInterval: null },
          { id: 'standard', name: 'Standard', capabilities: [], priceCents: null, billingInterval: null },
          { id: 'pro', name: 'Pró', capabilities: [], priceCents: null, billingInterval: null },
        ], isPending: false, isError: false }
      : { data: { effectivePlan: 'free', subscription: null, pendingRequest: { id: 'r1', requestedPlanId: 'standard', createdAt: '2026-12-01T10:00:00Z' } }, isPending: false, isError: false });
    render(<QueryClientProvider client={new QueryClient()}><SaasPlansPage /></QueryClientProvider>);
    expect(screen.getByText(/Você solicitou o plano Standard/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Retirar solicitação' })).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Solicitação enviada' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Solicitar Pró' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('offers returning to Free and hides the request button for the active paid plan', () => {
    useQueryMock.mockImplementation((options: { queryKey: string[] }) => options.queryKey[0] === 'saas-plans'
      ? { data: [
          { id: 'free', name: 'Free', capabilities: [], priceCents: null, billingInterval: null },
          { id: 'standard', name: 'Standard', capabilities: [], priceCents: null, billingInterval: null },
          { id: 'pro', name: 'Pró', capabilities: [], priceCents: null, billingInterval: null },
        ], isPending: false, isError: false }
      : { data: { effectivePlan: 'standard', subscription: { planId: 'standard', status: 'active', startedAt: '2026-01-01', endedAt: null }, pendingRequest: null }, isPending: false, isError: false });
    render(<QueryClientProvider client={new QueryClient()}><SaasPlansPage /></QueryClientProvider>);
    expect(screen.getByRole('button', { name: 'Voltar ao Free' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Solicitar Standard' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Solicitar Pró' })).toBeTruthy();
  });

  it('distinguishes paused from cancelled commercial status while access remains Free', () => {
    useQueryMock.mockImplementation((options: { queryKey: string[] }) => options.queryKey[0] === 'saas-plans'
      ? { data: [{ id: 'free', name: 'Free', capabilities: [], priceCents: null, billingInterval: null }], isPending: false, isError: false }
      : { data: { effectivePlan: 'free', subscription: { planId: 'standard', status: 'paused', startedAt: '2026-01-01', endedAt: null } }, isPending: false, isError: false });
    const queryClient = new QueryClient();
    render(<QueryClientProvider client={queryClient}><SaasPlansPage /></QueryClientProvider>);
    expect(screen.getByText('Pausada · acesso Free')).toBeTruthy();
    expect(screen.getAllByText(/Plano efetivo da clínica:/).at(-1)?.parentElement?.textContent).toContain('Free');
  });

  it.each([
    { status: 'active', effectivePlan: 'standard', label: 'Ativa' },
    { status: 'inactive', effectivePlan: 'free', label: 'Cancelada · acesso Free' },
  ] as const)('shows $label commercial state with effective plan $effectivePlan', ({ status, effectivePlan, label }) => {
    useQueryMock.mockImplementation((options: { queryKey: string[] }) => options.queryKey[0] === 'saas-plans'
      ? { data: [{ id: 'free', name: 'Free', capabilities: [], priceCents: null, billingInterval: null }, { id: 'standard', name: 'Standard', capabilities: [], priceCents: null, billingInterval: null }], isPending: false, isError: false }
      : { data: { effectivePlan, subscription: { planId: 'standard', status, startedAt: '2026-01-01', endedAt: status === 'inactive' ? '2026-02-01' : null } }, isPending: false, isError: false });
    render(<QueryClientProvider client={new QueryClient()}><SaasPlansPage /></QueryClientProvider>);
    expect(screen.getByText(label)).toBeTruthy();
    expect(screen.getByText('Plano efetivo da clínica:').parentElement?.textContent).toContain(effectivePlan === 'standard' ? 'Standard' : 'Free');
  });
});
