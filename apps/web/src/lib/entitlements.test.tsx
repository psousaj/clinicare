import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, renderHook, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { planEntitlements, subscriptionFor } from '../test-subscription';
import { api, ApiError, onSaasCapabilityRequired } from './api';
import { FeatureGate, useEntitlements, useFeatureNotice, useSaasSubscriptionPolling } from './entitlements';
import { SAAS_SUBSCRIPTION_REFETCH_MS, saasSubscriptionQuery } from './queries';

// Marca quando a assinatura terminou de carregar, para o teste não passar só porque o gate ainda negava.
function Loaded() { return useEntitlements().isPending ? null : <p>carregado</p>; }

let respond: () => Promise<unknown>;
let client: QueryClient;
const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;

beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  respond = async () => subscriptionFor('free', ['events']);
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: respond })));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('entitlements', () => {
  it('has returns true only for listed entitlements', async () => {
    const { result } = renderHook(() => useEntitlements(), { wrapper });
    await waitFor(() => expect(result.current.isPending).toBe(false));
    expect(result.current.has('events')).toBe(true);
    expect(result.current.has('contracts.editor')).toBe(false);
    expect(result.current.isError).toBe(false);
  });

  it('FeatureGate denies while subscription is loading', () => {
    respond = () => new Promise(() => undefined);
    render(<FeatureGate feature="events" fallback={<p>bloqueado</p>}><p>liberado</p></FeatureGate>, { wrapper });
    expect(screen.getByText('bloqueado')).toBeTruthy();
    expect(screen.queryByText('liberado')).toBeNull();
  });

  it('FeatureGate denies when the subscription request fails', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 500, json: async () => ({ error: 'falha' }) })));
    const { result } = renderHook(() => useEntitlements(), { wrapper });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.has('events')).toBe(false);
  });

  it('FeatureGate renders fallback without entitlement', async () => {
    render(<><Loaded /><FeatureGate feature="contracts.editor" fallback={<p>sem acesso</p>}><p>editor</p></FeatureGate></>, { wrapper });
    await waitFor(() => expect(screen.getByText('carregado')).toBeTruthy());
    expect(screen.getByText('sem acesso')).toBeTruthy();
    expect(screen.queryByText('editor')).toBeNull();
  });

  it('FeatureGate renders children with the entitlement', async () => {
    render(<><Loaded /><FeatureGate feature="events" fallback={<p>sem acesso</p>}><p>eventos</p></FeatureGate></>, { wrapper });
    await waitFor(() => expect(screen.getByText('eventos')).toBeTruthy());
    expect(screen.queryByText('sem acesso')).toBeNull();
  });
});

describe('assinatura ao vivo', () => {
  const subscriptionCalls = () => (fetch as unknown as { mock: { calls: [string][] } }).mock.calls.filter(([url]) => url === '/api/saas/subscription').length;
  const capabilityDenied = (code = 'SAAS_CAPABILITY_REQUIRED') => ({ ok: false, status: 403, json: async () => ({ error: 'Este recurso não está incluído no plano da clínica.', code }) });
  // Resposta por URL: a assinatura segue `respond`; qualquer outra rota responde 403 com o código dado.
  function stubRoutes(denied: () => ReturnType<typeof capabilityDenied>) {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (url === '/api/saas/subscription' ? { ok: true, status: 200, json: respond } : denied())));
  }
  const callOtherRoute = () => api('/api/contracts/x/publish', { method: 'POST', schema: z.unknown() }).catch((error: unknown) => error);

  afterEach(() => { vi.useRealTimers(); });

  it('a query recarrega ao focar a janela, mas o timer não está nas opções compartilhadas', () => {
    expect(saasSubscriptionQuery.refetchOnWindowFocus).toBe(true);
    // O intervalo vive só no observador do layout: cada observador com `refetchInterval` criaria um timer.
    expect((saasSubscriptionQuery as { refetchInterval?: unknown }).refetchInterval).toBeUndefined();
    expect(SAAS_SUBSCRIPTION_REFETCH_MS).toBe(60_000);
  });

  it('sem o observador de polling a assinatura não recarrega sozinha', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'] });
    renderHook(() => { useEntitlements(); useFeatureNotice(['events']); }, { wrapper });
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(180_000);
    expect(subscriptionCalls()).toBe(1);
  });

  it('com o observador de polling recarrega a cada 60 s (um só timer, mesmo com vários consumidores) e reflete a mudança', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'] });
    const { result } = renderHook(() => { useSaasSubscriptionPolling(); useEntitlements(); useFeatureNotice(['events']); return useEntitlements(); }, { wrapper });
    await vi.advanceTimersByTimeAsync(0);
    expect(result.current.has('events')).toBe(true);
    expect(subscriptionCalls()).toBe(1);

    respond = async () => subscriptionFor('free');
    await vi.advanceTimersByTimeAsync(59_000);
    expect(subscriptionCalls()).toBe(1);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(subscriptionCalls()).toBe(2);
    expect(result.current.has('events')).toBe(false);
  });

  it('recarga em segundo plano que falha mantém o último estado válido: sem perder recursos nem mostrar erro', async () => {
    let failing = false;
    vi.stubGlobal('fetch', vi.fn(async () => (failing
      ? { ok: false, status: 500, json: async () => ({ error: 'falha' }) }
      : { ok: true, status: 200, json: respond })));
    const { result } = renderHook(() => ({ entitlements: useEntitlements(), notice: useFeatureNotice(['events', 'contracts.editor']) }), { wrapper });
    await waitFor(() => expect(result.current.entitlements.isPending).toBe(false));
    expect(result.current.entitlements.has('events')).toBe(true);

    failing = true;
    await client.invalidateQueries({ queryKey: ['saas-subscription'] });
    // A query ficou em erro, mas o dado anterior segue valendo.
    expect(client.getQueryState(['saas-subscription'])?.status).toBe('error');
    expect(result.current.entitlements.has('events')).toBe(true);
    expect(result.current.entitlements.isError).toBe(false);
    expect(result.current.notice.reason).not.toBe('error');
    expect(result.current.notice.reason).toBe('plan');
  });

  it('falha na primeira carga continua negando e sinalizando erro', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 500, json: async () => ({ error: 'falha' }) })));
    const { result } = renderHook(() => ({ entitlements: useEntitlements(), notice: useFeatureNotice(['events']) }), { wrapper });
    await waitFor(() => expect(result.current.entitlements.isError).toBe(true));
    expect(result.current.entitlements.has('events')).toBe(false);
    expect(result.current.notice.reason).toBe('error');
  });

  it('um 403 SAAS_CAPABILITY_REQUIRED invalida a assinatura na hora', async () => {
    stubRoutes(() => capabilityDenied());
    const { result } = renderHook(() => useEntitlements(), { wrapper });
    await waitFor(() => expect(result.current.has('events')).toBe(true));
    expect(subscriptionCalls()).toBe(1);

    respond = async () => subscriptionFor('free');
    const error = await callOtherRoute();
    expect(error).toMatchObject({ status: 403, code: 'SAAS_CAPABILITY_REQUIRED' });
    await waitFor(() => expect(result.current.has('events')).toBe(false));
    expect(subscriptionCalls()).toBe(2);
  });

  it('403 repetido não dispara refetch em laço: respeita o intervalo mínimo entre invalidações', async () => {
    stubRoutes(() => capabilityDenied());
    const { result } = renderHook(() => useEntitlements(), { wrapper });
    await waitFor(() => expect(result.current.has('events')).toBe(true));

    await callOtherRoute();
    await waitFor(() => expect(subscriptionCalls()).toBe(2));
    await callOtherRoute();
    await callOtherRoute();
    await callOtherRoute();
    // Dentro do intervalo mínimo, os 403 seguintes não geram nova leitura da assinatura.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(subscriptionCalls()).toBe(2);
  });

  it('vários consumidores montados geram uma única leitura por 403', async () => {
    stubRoutes(() => capabilityDenied());
    renderHook(() => { useEntitlements(); useEntitlements(); useFeatureNotice(['events']); }, { wrapper });
    await waitFor(() => expect(subscriptionCalls()).toBe(1));
    await callOtherRoute();
    await waitFor(() => expect(subscriptionCalls()).toBe(2));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(subscriptionCalls()).toBe(2);
  });

  it('403 com outro código ou outro status não invalida a assinatura', async () => {
    let denial = capabilityDenied('FORBIDDEN');
    stubRoutes(() => denial);
    const { result } = renderHook(() => useEntitlements(), { wrapper });
    await waitFor(() => expect(result.current.has('events')).toBe(true));
    await callOtherRoute();
    denial = { ...capabilityDenied(), status: 500 };
    await callOtherRoute();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(subscriptionCalls()).toBe(1);
  });

  it('desmontar remove o ouvinte de 403: o 403 seguinte não lê a assinatura', async () => {
    stubRoutes(() => capabilityDenied());
    const { result, unmount } = renderHook(() => useEntitlements(), { wrapper });
    await waitFor(() => expect(result.current.has('events')).toBe(true));
    unmount();
    await callOtherRoute();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(subscriptionCalls()).toBe(1);
  });

  it('um ouvinte de 403 que lança não troca o ApiError recebido e não impede os demais', async () => {
    stubRoutes(() => capabilityDenied());
    const calls: string[] = [];
    const offThrowing = onSaasCapabilityRequired(() => { calls.push('lança'); throw new Error('ouvinte quebrado'); });
    const offOk = onSaasCapabilityRequired(() => { calls.push('ok'); });
    try {
      const error = await callOtherRoute();
      expect(error).toBeInstanceOf(ApiError);
      expect(error).toMatchObject({ status: 403, code: 'SAAS_CAPABILITY_REQUIRED', message: 'Este recurso não está incluído no plano da clínica.' });
      expect(calls).toEqual(['lança', 'ok']);
    } finally { offThrowing(); offOk(); }
  });

  it('resposta sem planFeatures (API anterior): funcionalidade faltante vira motivo neutro, sem upsell nem exceção', async () => {
    const { planFeatures: _omitted, ...legacy } = subscriptionFor('free');
    respond = async () => legacy;
    const { result } = renderHook(() => ({ notice: useFeatureNotice(['events']), entitlements: useEntitlements(), present: useFeatureNotice(['patients.crud']) }), { wrapper });
    await waitFor(() => expect(result.current.notice.reason).toBe('unknown'));
    expect(result.current.entitlements.has('patients.crud')).toBe(true);
    expect(result.current.entitlements.has('events')).toBe(false);
    expect(result.current.present.reason).toBe('available');
  });

  it('useFeatureNotice decide exceção ou plano só pela assinatura, sem a matriz de planos', async () => {
    // Pró sem `events` por exceção: o plano inclui (planFeatures), a clínica não tem (entitlements).
    respond = async () => subscriptionFor('pro', planEntitlements.pro.filter((feature) => feature !== 'events'));
    const { result } = renderHook(() => useFeatureNotice(['events']), { wrapper });
    await waitFor(() => expect(result.current.reason).toBe('exception'));
    // Free não inclui `events`: é o plano.
    respond = async () => subscriptionFor('free');
    client.clear();
    const free = renderHook(() => useFeatureNotice(['events']), { wrapper });
    await waitFor(() => expect(free.result.current.reason).toBe('plan'));
    const urls = (fetch as unknown as { mock: { calls: [string][] } }).mock.calls.map(([url]) => url);
    expect(urls.every((url) => url === '/api/saas/subscription')).toBe(true);
  });
});
