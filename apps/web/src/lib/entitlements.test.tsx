import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, renderHook, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { subscriptionFor } from '../test-subscription';
import { FeatureGate, useEntitlements } from './entitlements';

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
