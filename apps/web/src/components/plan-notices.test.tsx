import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory, createRootRoute, createRouter } from '@tanstack/react-router';
import { cleanup, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { accountFor } from '@/test-session';
import { planEntitlements, subscriptionFor } from '@/test-subscription';
import { NewFollowupDialog } from './dialogs';
import { useFeatureTitle } from '@/lib/entitlements';
import { ProPlanNotice } from './ProPlanNotice';
import { StandardPlanNotice } from './StandardPlanNotice';

const unknownText = 'Este recurso não está disponível no momento.';
const exceptionText = 'Este recurso não está disponível para esta clínica. Fale com o suporte.';
const upsellStandard = /Combos, planos clínicos e acompanhamentos estão disponíveis no Standard/;
const upsellPro = /Eventos, Procedimentos do evento e inscrições estão disponíveis no Pró/;

const plans = (['free', 'standard', 'pro'] as const).map((id, rank) => ({
  id, name: id, rank, capabilities: [...planEntitlements[id]], priceCents: null, billingInterval: null,
}));

type Responses = { subscription?: () => Promise<unknown> | unknown; plans?: () => Promise<unknown> | unknown };

function stubApi({ subscription, plans: plansResponse }: Responses) {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url === '/api/auth/me') return { ok: true, status: 200, json: async () => accountFor('admin') };
    const handler = url === '/api/saas/subscription' ? subscription : url === '/api/saas/plans' ? plansResponse : undefined;
    if (!handler) return { ok: true, status: 200, json: async () => [] };
    try {
      const body = await handler();
      return { ok: true, status: 200, json: async () => body };
    } catch {
      return { ok: false, status: 500, json: async () => ({ error: 'falha' }) };
    }
  }));
}

function renderWithRouter(node: ReactNode) {
  const router = createRouter({ routeTree: createRootRoute({ component: () => node }), history: createMemoryHistory({ initialEntries: ['/'] }) });
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RouterProvider router={router} /></QueryClientProvider>);
}

const withoutCatalog = subscriptionFor('standard', planEntitlements.standard.filter((feature) => feature !== 'catalog.combos' && feature !== 'catalog.clinical_plans'));
const dialog = <NewFollowupDialog open patients={[]} combos={[]} plans={[]} events={[]} onClose={() => undefined} />;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function PanelTitle({ feature, planTitle }: { feature: string; planTitle: string }) {
  return <h2>{useFeatureTitle(feature, planTitle)}</h2>;
}

describe('avisos de plano', () => {
  it('Standard sem combos e sem planos por exceção explica que o recurso está indisponível, sem upsell', async () => {
    stubApi({ subscription: () => withoutCatalog, plans: () => plans });
    renderWithRouter(<StandardPlanNotice feature={['followups', 'catalog.combos', 'catalog.clinical_plans']} />);
    expect(await screen.findByText(exceptionText)).toBeInTheDocument();
    expect(screen.queryByText(upsellStandard)).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Conheça os planos' })).not.toBeInTheDocument();
  });

  it('NewFollowupDialog de Standard sem combos e sem planos mostra o aviso de exceção, nunca lista vazia muda', async () => {
    stubApi({ subscription: () => withoutCatalog, plans: () => plans });
    renderWithRouter(dialog);
    expect(await screen.findByText(exceptionText)).toBeInTheDocument();
    expect(screen.queryByText(upsellStandard)).not.toBeInTheDocument();
    // Standard não inclui eventos: o upsell do Pró continua valendo.
    expect(await screen.findByText(upsellPro)).toBeInTheDocument();
  });

  it('Free sem combos mostra o upsell do Standard', async () => {
    stubApi({ subscription: () => subscriptionFor('free'), plans: () => plans });
    renderWithRouter(<StandardPlanNotice feature="catalog.combos" />);
    expect(await screen.findByText(upsellStandard)).toBeInTheDocument();
    expect(await screen.findByRole('link', { name: 'Conheça os planos' })).toHaveAttribute('href', '/planos-saas');
    expect(screen.queryByText(exceptionText)).not.toBeInTheDocument();
  });

  it('Pró sem eventos por exceção explica sem mandar contratar o Pró; Standard recebe o upsell do Pró', async () => {
    stubApi({ subscription: () => subscriptionFor('pro', planEntitlements.pro.filter((feature) => feature !== 'events')), plans: () => plans });
    renderWithRouter(<ProPlanNotice />);
    expect(await screen.findByText(exceptionText)).toBeInTheDocument();
    expect(screen.queryByText(upsellPro)).not.toBeInTheDocument();
    cleanup();
    stubApi({ subscription: () => subscriptionFor('standard'), plans: () => plans });
    renderWithRouter(<ProPlanNotice />);
    expect(await screen.findByText(upsellPro)).toBeInTheDocument();
  });

  it('o motivo vem de planFeatures: exceção é explicada mesmo sem a matriz de planos (erro)', async () => {
    stubApi({ subscription: () => withoutCatalog, plans: () => { throw new Error('falha'); } });
    renderWithRouter(<StandardPlanNotice feature="catalog.combos" />);
    expect(await screen.findByRole('note')).toHaveTextContent(exceptionText);
    expect(screen.queryByText(upsellStandard)).not.toBeInTheDocument();
  });

  it('resposta sem planFeatures usa texto neutro, sem upsell e sem mandar falar com o suporte, e o título é "Recurso indisponível"', async () => {
    const { planFeatures: _omitted, ...legacy } = subscriptionFor('free');
    stubApi({ subscription: () => legacy, plans: () => plans });
    renderWithRouter(<><StandardPlanNotice feature="catalog.combos" /><ProPlanNotice /><PanelTitle feature="events" planTitle="Recurso Pró" /></>);
    expect(await screen.findByRole('heading', { name: 'Recurso indisponível' })).toBeInTheDocument();
    expect(screen.getAllByRole('note')).toHaveLength(2);
    for (const note of screen.getAllByRole('note')) expect(note).toHaveTextContent(unknownText);
    expect(screen.queryByText(upsellStandard)).not.toBeInTheDocument();
    expect(screen.queryByText(upsellPro)).not.toBeInTheDocument();
    expect(screen.queryByText(exceptionText)).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Conheça os planos' })).not.toBeInTheDocument();
  });

  it('o motivo não depende da matriz de planos nem a busca: nenhuma requisição a /api/saas/plans', async () => {
    stubApi({ subscription: () => withoutCatalog, plans: () => new Promise(() => undefined) });
    renderWithRouter(<StandardPlanNotice feature="catalog.combos" />);
    expect(await screen.findByRole('note')).toHaveTextContent(exceptionText);
    const urls = (fetch as unknown as { mock: { calls: [string][] } }).mock.calls.map(([url]) => url);
    expect(urls).not.toContain('/api/saas/plans');
  });

  it('durante o carregamento da assinatura mostra verificação e nunca libera nem faz upsell', async () => {
    stubApi({ subscription: () => new Promise(() => undefined), plans: () => plans });
    renderWithRouter(<StandardPlanNotice feature="catalog.combos" />);
    expect(await screen.findByRole('status')).toHaveTextContent('Verificando recursos do plano…');
    expect(screen.queryByRole('note')).not.toBeInTheDocument();
  });

  it('Standard padrão não mostra aviso de combos e planos', async () => {
    stubApi({ subscription: () => subscriptionFor('standard'), plans: () => plans });
    renderWithRouter(<StandardPlanNotice feature={['followups', 'catalog.combos', 'catalog.clinical_plans']} />);
    await vi.waitFor(() => expect(screen.queryByRole('status')).not.toBeInTheDocument());
    expect(screen.queryByRole('note')).not.toBeInTheDocument();
  });

  it('título do painel: exceção ou caso genérico usa "Recurso indisponível"; plano que não inclui mantém "Recurso Pró"', async () => {
    stubApi({ subscription: () => subscriptionFor('pro', planEntitlements.pro.filter((feature) => feature !== 'events')), plans: () => plans });
    renderWithRouter(<PanelTitle feature="events" planTitle="Recurso Pró" />);
    expect(await screen.findByRole('heading', { name: 'Recurso indisponível' })).toBeInTheDocument();
    cleanup();
    stubApi({ subscription: () => subscriptionFor('standard'), plans: () => plans });
    renderWithRouter(<PanelTitle feature="events" planTitle="Recurso Pró" />);
    expect(await screen.findByRole('heading', { name: 'Recurso Pró' })).toBeInTheDocument();
    cleanup();
    // Mesmo com a matriz de planos falhando, o plano efetivo da própria assinatura decide: Standard não inclui eventos.
    stubApi({ subscription: () => subscriptionFor('standard'), plans: () => { throw new Error('falha'); } });
    renderWithRouter(<PanelTitle feature="events" planTitle="Recurso Pró" />);
    expect(await screen.findByRole('heading', { name: 'Recurso Pró' })).toBeInTheDocument();
  });

  it('motivo misto: se parte do que falta não está no plano, mantém o upsell em vez da exceção', async () => {
    // Standard sem `catalog.combos` (exceção) e sem `events` (o Standard não o inclui).
    stubApi({ subscription: () => subscriptionFor('standard', planEntitlements.standard.filter((feature) => feature !== 'catalog.combos')), plans: () => plans });
    renderWithRouter(<StandardPlanNotice feature={['catalog.combos', 'events']} />);
    expect(await screen.findByText(upsellStandard)).toBeInTheDocument();
    expect(screen.queryByText(exceptionText)).not.toBeInTheDocument();
  });

  it('NewFollowupDialog com a assinatura carregando mostra um único status', async () => {
    stubApi({ subscription: () => new Promise(() => undefined), plans: () => plans });
    renderWithRouter(dialog);
    expect(await screen.findAllByText('Verificando recursos do plano…')).toHaveLength(1);
    expect(screen.queryByRole('note')).not.toBeInTheDocument();
  });

  it('NewFollowupDialog com erro na assinatura mostra um único alerta', async () => {
    stubApi({ subscription: () => { throw new Error('falha'); }, plans: () => plans });
    renderWithRouter(dialog);
    expect(await screen.findAllByText('Não foi possível verificar os recursos do plano.')).toHaveLength(1);
    expect(screen.queryByRole('note')).not.toBeInTheDocument();
    expect(screen.queryByText('Verificando recursos do plano…')).not.toBeInTheDocument();
  });

  it('NewFollowupDialog com só os combos indisponíveis por exceção avisa de combos e mantém planos e eventos sem aviso', async () => {
    stubApi({ subscription: () => subscriptionFor('pro', planEntitlements.pro.filter((feature) => feature !== 'catalog.combos')), plans: () => plans });
    renderWithRouter(dialog);
    expect(await screen.findByText('Combos não estão disponíveis para esta clínica.')).toBeInTheDocument();
    expect(screen.getAllByRole('note')).toHaveLength(1);
    expect(screen.queryByText(/Planos clínicos não estão disponíveis/)).not.toBeInTheDocument();
    expect(screen.queryByText(upsellStandard)).not.toBeInTheDocument();
    expect(screen.queryByText(exceptionText)).not.toBeInTheDocument();
  });

  it('NewFollowupDialog com só os planos clínicos indisponíveis por exceção avisa de planos e não de combos', async () => {
    stubApi({ subscription: () => subscriptionFor('pro', planEntitlements.pro.filter((feature) => feature !== 'catalog.clinical_plans')), plans: () => plans });
    renderWithRouter(dialog);
    expect(await screen.findByText('Planos clínicos não estão disponíveis para esta clínica.')).toBeInTheDocument();
    expect(screen.getAllByRole('note')).toHaveLength(1);
    expect(screen.queryByText(/Combos não estão disponíveis/)).not.toBeInTheDocument();
    expect(screen.queryByText(exceptionText)).not.toBeInTheDocument();
  });

  it('NewFollowupDialog com só combos por exceção, num plano sem eventos, mostra o aviso parcial e o upsell do Pró', async () => {
    stubApi({ subscription: () => subscriptionFor('standard', planEntitlements.standard.filter((feature) => feature !== 'catalog.combos')), plans: () => plans });
    renderWithRouter(dialog);
    expect(await screen.findByText('Combos não estão disponíveis para esta clínica.')).toBeInTheDocument();
    expect(await screen.findByText(upsellPro)).toBeInTheDocument();
    expect(screen.getAllByRole('note')).toHaveLength(2);
  });

  it('NewFollowupDialog com um catálogo parcial não mostra avisos durante o carregamento nem no erro', async () => {
    stubApi({ subscription: () => new Promise(() => undefined), plans: () => plans });
    renderWithRouter(dialog);
    expect(await screen.findAllByText('Verificando recursos do plano…')).toHaveLength(1);
    expect(screen.queryByText(/não estão disponíveis para esta clínica/)).not.toBeInTheDocument();
    cleanup();
    stubApi({ subscription: () => { throw new Error('falha'); }, plans: () => plans });
    renderWithRouter(dialog);
    expect(await screen.findAllByText('Não foi possível verificar os recursos do plano.')).toHaveLength(1);
    expect(screen.queryByText(/não estão disponíveis para esta clínica/)).not.toBeInTheDocument();
  });

  it('NewFollowupDialog no Free mostra os dois upsells (Standard e Pró)', async () => {
    stubApi({ subscription: () => subscriptionFor('free'), plans: () => plans });
    renderWithRouter(dialog);
    expect(await screen.findByText(upsellStandard)).toBeInTheDocument();
    expect(await screen.findByText(upsellPro)).toBeInTheDocument();
    expect(screen.getAllByRole('note')).toHaveLength(2);
  });
});
