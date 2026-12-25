import '@testing-library/jest-dom/vitest';
import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ClinicSiteShortcut } from '@/components/clinic-site/ClinicSiteShortcut';
import type { SiteContent } from '@/lib/clinicSite';
import { exportSitePhoto, ImageFileError, openImage } from '@/lib/imageFile';
import { measurePlate } from '@/lib/logoPlate';
import type { ClinicSite } from '@/lib/schemas';
import { createQueryClient } from '@/router';
import { accountFor, renderAt, reply, stubSession, type Routes } from '@/test-session';
import { subscriptionFor } from '@/test-subscription';

vi.mock('@/lib/imageFile', async (load) => ({ ...await load<typeof import('@/lib/imageFile')>(), openImage: vi.fn(), exportSitePhoto: vi.fn() }));
vi.mock('@/lib/logoPlate', async (load) => ({ ...await load<typeof import('@/lib/logoPlate')>(), measurePlate: vi.fn(() => 'dark') }));

const SITE = '/api/clinic/site';
const procedures = [
  { id: 'x1', name: 'Peeling', durationMinutes: 40, priceCents: 25000, active: true }, { id: 'x2', name: 'Drenagem', durationMinutes: 50, priceCents: 0, active: true },
  { id: 'x3', name: 'Antigo', durationMinutes: 30, priceCents: 100, active: false },
];
let site: ClinicSite;
let nextSave: (() => unknown) | undefined;
const photo = (id: string, alt = '') => ({ id, url: `${SITE}/photos/${id}`, alt, width: 1600, height: 1200 });
const created = (extra: Partial<ClinicSite> = {}): ClinicSite => ({
  ...site, saved: true, ...extra,
  site: { ...site.site, title: 'Bem-vinda', description: 'Cuidado com calma.', whatsapp: '5588999990000', services: [{ procedureId: 'x1', showPrice: true, name: 'Peeling', durationMinutes: 40, priceCents: 25000, active: true }], ...extra.site },
});
/** Servidor em memória com o contrato de `clinic-site-editor.ts`. */
const routes: Routes = {
  'GET /api/procedures': () => procedures,
  'GET /api/clinic/profile': () => ({ name: 'Clínica Essenza', cnpj: null, address: 'Rua A, 10', phone: '88999990000' }),
  [`GET ${SITE}`]: () => site,
  [`PUT ${SITE}`]: (body) => {
    if (nextSave) { const run = nextSave; nextSave = undefined; return run(); }
    const { services, ...content } = body as SiteContent & { logoPlate: ClinicSite['site']['logoPlate'] };
    site = { ...site, saved: true, publicUrl: `https://app.exemplo.com.br/c/${content.slug}`, site: { ...content, services: services.map((service) => ({ ...service, ...procedures.find(({ id }) => id === service.procedureId)!, id: undefined })) } };
    return site;
  },
  [`POST ${SITE}/publish`]: () => (site = { ...site, published: true }),
  [`POST ${SITE}/unpublish`]: () => (site = { ...site, published: false }),
  [`POST ${SITE}/preview`]: (body) => ({ html: `<!doctype html><h1>${(body as SiteContent).title}</h1>`, csp: '' }),
  [`GET ${SITE}/slug`]: () => ({ value: 'agenda', available: false, problem: 'reserved', suggestion: 'clinica-agenda' }),
  [`POST ${SITE}/photos`]: () => ({ photos: (site = { ...site, photos: [...site.photos, photo(`f${site.photos.length + 1}`)] }).photos }),
  [`PUT ${SITE}/photos/order`]: (body) => ({ photos: (site = { ...site, photos: (body as { ids: string[] }).ids.map((id) => site.photos.find((item) => item.id === id)!) }).photos }),
  [`PATCH ${SITE}/photos/f1`]: (body) => ({ photos: (site = { ...site, photos: site.photos.map((item) => item.id === 'f1' ? { ...item, alt: (body as { alt: string }).alt } : item) }).photos }),
  [`DELETE ${SITE}/photos/f1`]: () => ({ photos: (site = { ...site, photos: site.photos.filter(({ id }) => id !== 'f1') }).photos }),
};
beforeEach(() => {
  site = {
    saved: false, published: false, publicUrl: 'https://app.exemplo.com.br/c/clinica-essenza', interestForm: true, clinic: { name: 'Clínica Essenza', logoUrl: null },
    site: { slug: 'clinica-essenza', title: '', description: '', about: null, theme: 'rosa', hours: null, address: null, instagram: null, whatsapp: null, logoPlate: null, services: [] }, photos: [],
  };
  nextSave = undefined;
  window.scrollTo = vi.fn() as typeof window.scrollTo;
  vi.mocked(openImage).mockReset().mockResolvedValue(document.createElement('canvas'));
  vi.mocked(exportSitePhoto).mockReset().mockResolvedValue(new Blob(['x'], { type: 'image/jpeg' }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

async function openSite(extra: Routes = {}) {
  const session = stubSession('admin', { ...routes, ...extra });
  const router = renderAt('/site-da-clinica');
  await screen.findByRole('textbox', { name: 'Frase de destaque' });
  return { ...session, router, user: userEvent.setup(), saves: () => session.called('PUT', SITE) };
}
const field = (name: string | RegExp) => screen.getByRole('textbox', { name });
const button = (name: string | RegExp) => screen.getByRole('button', { name });
async function retype(user: ReturnType<typeof userEvent.setup>, name: string | RegExp, value: string) { await user.clear(field(name)); await user.type(field(name), value); }

describe('primeiro uso', () => {
  it('parte do cadastro, mostra a prévia e publica salvando antes', async () => {
    const page = await openSite();
    expect(screen.getByText('Já deixamos um começo pronto')).toBeInTheDocument();
    expect(field('WhatsApp')).toHaveValue('(88) 99999-0000');
    expect(field(/^Endereço da clínica/)).toHaveValue('Rua A, 10');
    const frame = await screen.findByTitle('Prévia do site da clínica');
    expect(frame).toHaveAttribute('sandbox', 'allow-same-origin');
    expect(frame.getAttribute('srcdoc')).toContain('Marque seu horário pelo WhatsApp');
    expect(page.saves()).toHaveLength(0);
    await page.user.click(button('Publicar site'));
    const dialog = within(await screen.findByRole('dialog', { name: 'Colocar o site no ar?' }));
    expect(dialog.getByText(/tudo o que você salvar aparece no site na hora/)).toBeInTheDocument();
    await page.user.click(dialog.getByRole('button', { name: 'Publicar' }));
    expect(await screen.findByText('Seu site está no ar')).toBeInTheDocument();
    expect(page.saves()[0]!.body).toMatchObject({ slug: 'clinica-essenza', whatsapp: '5588999990000', services: [{ procedureId: 'x1', showPrice: false }, { procedureId: 'x2', showPrice: false }] });
    expect(screen.getByRole('link', { name: 'Abrir o site' })).toHaveAttribute('href', 'https://app.exemplo.com.br/c/clinica-essenza');
  });
  it('sem WhatsApp não publica: leva ao campo', async () => {
    const page = await openSite();
    await page.user.clear(field('WhatsApp'));
    await page.user.click(button('Publicar site'));
    expect(field('WhatsApp')).toHaveAccessibleDescription(/precisa de um WhatsApp/);
    await waitFor(() => expect(field('WhatsApp')).toHaveFocus());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
  it('sair sem ter mexido em nada não pergunta', async () => {
    const page = await openSite();
    await page.router.navigate({ to: '/planos-saas' });
    await waitFor(() => expect(page.router.state.location.pathname).toBe('/planos-saas'));
  });
});

describe('site no ar', () => {
  beforeEach(() => { site = created({ published: true }); });
  it('avisa antes que salvar vale na hora e mostra o erro da API no campo', async () => {
    const page = await openSite();
    expect(button('Salvar no site')).toHaveAttribute('aria-disabled', 'true');
    await retype(page.user, 'Frase de destaque', 'Nova frase');
    expect(screen.getByText(/Ao salvar, elas aparecem na hora/)).toBeInTheDocument();
    nextSave = () => reply(400, { error: 'Revise os campos destacados.', code: 'SITE_INVALID', fields: { title: 'Motivo da API.' } });
    await page.user.click(button('Salvar no site'));
    await waitFor(() => expect(field('Frase de destaque')).toHaveAccessibleDescription(/Motivo da API/));
    expect(field('Frase de destaque')).toHaveValue('Nova frase');
    await page.user.click(button('Salvar no site'));
    expect(await screen.findByText(/já vê esta versão/)).toBeInTheDocument();
  });
  it('trocar o endereço pede confirmação e só então salva', async () => {
    const page = await openSite({ [`GET ${SITE}/slug`]: () => ({ value: 'essenza', available: true, problem: null, suggestion: null }) });
    await retype(page.user, 'Endereço do site', 'Essenza');
    expect(screen.getByText('O endereço atual vai parar de abrir.')).toBeInTheDocument();
    await page.user.click(button('Salvar no site'));
    const dialog = within(await screen.findByRole('dialog', { name: 'Trocar o endereço do site?' }));
    expect(dialog.getByText(/não leva ao novo.*continua reservado/)).toBeInTheDocument();
    expect(page.saves()).toHaveLength(0);
    await page.user.click(dialog.getByRole('button', { name: 'Trocar e salvar' }));
    await waitFor(() => expect(site.site.slug).toBe('essenza'));
  });
  it('endereço recusado: explica e oferece outro', async () => {
    const page = await openSite();
    await retype(page.user, 'Endereço do site', 'agenda');
    expect(await screen.findByText('Este endereço não pode ser usado.')).toBeInTheDocument();
    await page.user.click(button('Usar clinica-agenda'));
    expect(field('Endereço do site')).toHaveValue('clinica-agenda');
  });
  it('tira do ar depois de confirmar', async () => {
    const page = await openSite();
    await page.user.click(button('Tirar do ar'));
    await page.user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Tirar do ar' }));
    expect(await screen.findByText('Seu site está fora do ar')).toBeInTheDocument();
    expect(site.published).toBe(false);
  });
});

describe('nada do que foi digitado se perde', () => {
  beforeEach(() => { site = created(); });
  it('o que é escrito durante o salvamento continua na tela e fica por salvar', async () => {
    const page = await openSite();
    let release: () => void = () => {};
    const original = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (url === SITE && init?.method === 'PUT') await new Promise<void>((resolve) => { release = resolve; });
      return original(url, init);
    });
    await retype(page.user, 'Frase de destaque', 'Nova frase');
    await page.user.click(button('Salvar'));
    expect(await screen.findByText('Salvando…')).toBeInTheDocument();
    await page.user.type(field('Frase de destaque'), ' e mais');
    release();
    await waitFor(() => expect(screen.getByText('Alterações não salvas.')).toBeInTheDocument());
    expect(site.site.title).toBe('Nova frase');
    expect(field('Frase de destaque')).toHaveValue('Nova frase e mais');
    expect(screen.queryByRole('button', { name: 'Comparar' })).not.toBeInTheDocument();
    await page.user.click(button('Salvar'));
    release = () => {};
    await waitFor(() => expect(page.saves()).toHaveLength(1));
  });
  it('falha de rede: continua na tela e salva na segunda vez', async () => {
    const page = await openSite();
    await retype(page.user, 'Frase de destaque', 'Nova frase');
    nextSave = () => { throw new TypeError('Failed to fetch'); };
    await page.user.click(button('Salvar'));
    expect(await screen.findByRole('alert')).toHaveTextContent(/Sem conexão com o servidor.*Nada do que você escreveu se perdeu/);
    expect(field('Frase de destaque')).toHaveValue('Nova frase');
    await page.user.click(button('Salvar'));
    await waitFor(() => expect(site.site.title).toBe('Nova frase'));
  });
  it('gravação que chegou sem a resposta voltar não vira conflito', async () => {
    const page = await openSite();
    await retype(page.user, 'Frase de destaque', 'Nova frase');
    nextSave = () => { site = created({ site: { ...site.site, title: 'Nova frase' } }); throw new TypeError('Failed to fetch'); };
    site = created();
    await page.user.click(button('Salvar'));
    await screen.findByRole('alert');
    site = { ...site, site: { ...site.site, title: 'Nova frase' } };
    await page.user.click(button('Salvar'));
    expect(await screen.findByText(/Tudo salvo/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Comparar' })).not.toBeInTheDocument();
  });
  it.each([['Ficar com o salvo', 'De outra tela'], ['Salvar o meu no lugar', 'Nova frase']])('site salvo em outra tela: %s', async (choice, result) => {
    const page = await openSite();
    await retype(page.user, 'Frase de destaque', 'Nova frase');
    site = { ...site, site: { ...site.site, title: 'De outra tela' } };
    await page.user.click(button('Salvar'));
    expect(await screen.findByRole('alert')).toHaveTextContent('salvo em outra tela enquanto você editava');
    expect(page.saves()).toHaveLength(0);
    await page.user.click(button('Comparar'));
    const dialog = within(await screen.findByRole('dialog', { name: 'Qual versão fica?' }));
    expect(dialog.getAllByRole('region')).toHaveLength(1);
    expect(dialog.getByRole('region', { name: 'Frase de destaque' })).toHaveTextContent('Salvo na outra telaDe outra telaO seuNova frase');
    if (choice === 'Salvar o meu no lugar') {
      nextSave = () => { throw new TypeError('Failed to fetch'); };
      await page.user.click(dialog.getByRole('button', { name: choice }));
      expect(await screen.findByText(/A última tentativa falhou: Sem conexão/)).toBeInTheDocument();
      expect(field('Frase de destaque')).toHaveValue('Nova frase');
      await page.user.click(button('Comparar'));
    }
    await page.user.click(await screen.findByRole('button', { name: choice }));
    expect(await screen.findByText(/Tudo salvo/)).toBeInTheDocument();
    expect(site.site.title).toBe(result);
    expect(field('Frase de destaque')).toHaveValue(result);
  });
  it('sair com alterações pergunta; salvar e sair grava antes', async () => {
    const page = await openSite();
    await retype(page.user, 'Frase de destaque', 'Nova frase');
    void page.router.navigate({ to: '/planos-saas' });
    await page.user.click(await screen.findByRole('button', { name: 'Continuar aqui' }));
    expect(field('Frase de destaque')).toHaveValue('Nova frase');
    void page.router.navigate({ to: '/planos-saas' });
    await page.user.click(await screen.findByRole('button', { name: 'Salvar e sair' }));
    await waitFor(() => expect(page.router.state.location.pathname).toBe('/planos-saas'));
    expect(site.site.title).toBe('Nova frase');
  });
  it('plano perdido no meio: não salva, explica e mantém o texto', async () => {
    let plan = subscriptionFor('pro');
    const page = await openSite({ 'GET /api/saas/subscription': () => plan });
    await retype(page.user, 'Frase de destaque', 'Nova frase');
    plan = subscriptionFor('standard');
    nextSave = () => reply(403, { error: 'Recurso indisponível.', code: 'SAAS_CAPABILITY_REQUIRED' });
    await page.user.click(button('Salvar'));
    expect(await screen.findByText(/O plano da clínica mudou/)).toBeInTheDocument();
    expect(field('Frase de destaque')).toHaveValue('Nova frase');
    expect(screen.queryByRole('button', { name: 'Salvar' })).not.toBeInTheDocument();
  });
});

describe('procedimentos e fotos', () => {
  beforeEach(() => { site = created({ photos: [photo('f1'), photo('f2')] }); });
  it('inclui, ordena, mostra preço e tira; desativado não é oferecido', async () => {
    const page = await openSite();
    expect(screen.queryByText('Antigo')).not.toBeInTheDocument();
    await page.user.click(button('Incluir Drenagem no site'));
    await page.user.click(button('Drenagem: mover para cima'));
    await page.user.click(screen.getByRole('checkbox', { name: 'Mostrar o preço de Peeling' }));
    await page.user.click(button('Salvar'));
    await waitFor(() => expect(page.saves()[0]?.body).toMatchObject({ services: [{ procedureId: 'x2', showPrice: false }, { procedureId: 'x1', showPrice: false }] }));
    await page.user.click(button('Tirar Peeling do site'));
    expect(button('Incluir Peeling no site')).toBeInTheDocument();
  });
  it('envia o que preparou, explica o HEIC e segue com as outras', async () => {
    const page = await openSite();
    vi.mocked(openImage).mockRejectedValueOnce(new ImageFileError('recusada', 'heic'));
    await page.user.upload(screen.getByLabelText('Escolher fotos do site'), [new File(['a'], 'IMG_1.jpg', { type: 'image/jpeg' }), new File(['b'], 'sala.jpg', { type: 'image/jpeg' })]);
    expect(await screen.findByText('Foto enviada.')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(/IMG_1\.jpg está em HEIC.*exporte como JPG/);
    expect(page.called('POST', `${SITE}/photos`)).toHaveLength(1);
    expect(page.called('POST', `${SITE}/photos`)[0]!.body).toBeInstanceOf(Blob);
  });
  it('ordena, descreve e remove na hora, sem mexer no texto por salvar', async () => {
    const page = await openSite();
    await retype(page.user, 'Frase de destaque', 'Nova frase');
    await page.user.click(button('Foto 2: mover para cima'));
    await waitFor(() => expect(site.photos.map(({ id }) => id)).toEqual(['f2', 'f1']));
    await page.user.click(await screen.findByRole('button', { name: 'Foto 2: descrever' }));
    await page.user.type(field('Descrição'), 'Recepção');
    await page.user.click(button('Salvar descrição'));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await page.user.click(button('Foto 2: remover'));
    await page.user.click(await screen.findByRole('button', { name: 'Remover foto' }));
    await waitFor(() => expect(site.photos).toHaveLength(1));
    expect(field('Frase de destaque')).toHaveValue('Nova frase');
    expect(page.saves()).toHaveLength(0);
  });
});

it('mede a logo e manda o fundo dela, avisando quando mudou', async () => {
  vi.stubGlobal('Image', class { onload?: () => void; set src(_: string) { queueMicrotask(() => this.onload?.()); } });
  site = created({ clinic: { name: 'Clínica Essenza', logoUrl: '/public/logos/1' } });
  const page = await openSite();
  expect(await screen.findByText(/A logo da clínica mudou/)).toBeInTheDocument();
  expect(measurePlate).toHaveBeenCalled();
  await page.user.click(button('Salvar'));
  await waitFor(() => expect(page.saves()[0]?.body).toMatchObject({ logoPlate: 'dark' }));
});

describe('acesso', () => {
  it.each(['professional', 'reception'] as const)('%s não abre nem consulta', async (role) => {
    const session = stubSession(role, routes);
    renderAt('/site-da-clinica');
    expect(await screen.findByText('Seu perfil não abre esta tela')).toBeInTheDocument();
    expect(session.calls.filter(({ url }) => url.startsWith(SITE))).toEqual([]);
  });
  it('sem o plano: explica, mostra o exemplo e diz o que acontece com um site anterior', async () => {
    const session = stubSession('admin', { ...routes, 'GET /api/saas/subscription': () => subscriptionFor('standard') });
    renderAt('/site-da-clinica');
    expect(await screen.findByText('Exemplo, com dados fictícios')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Conheça os planos' })).toBeInTheDocument();
    expect(screen.getByText(/fora do ar enquanto o recurso não estiver disponível/)).toBeInTheDocument();
    expect(session.calls.filter(({ url }) => url.startsWith(SITE))).toEqual([]);
  });
});

describe('atalho', () => {
  async function shortcut(role: 'admin' | 'reception', plan: 'pro' | 'standard' = 'pro') {
    const session = stubSession(role, { ...routes, 'GET /api/auth/me': () => accountFor(role), 'GET /api/saas/subscription': () => subscriptionFor(plan) });
    const router = createRouter({ routeTree: createRootRoute({ component: ClinicSiteShortcut }), history: createMemoryHistory({ initialEntries: ['/'] }) });
    render(<QueryClientProvider client={createQueryClient()}><RouterProvider router={router as never} /></QueryClientProvider>);
    return session;
  }
  it.each([
    ['No ar', () => created({ published: true }), 'pro'], ['Fora do ar', () => created(), 'pro'], ['Não criado', () => site, 'pro'], ['Plano Pró', () => site, 'standard'],
  ] as const)('mostra %s', async (label, state, plan) => {
    site = state();
    await shortcut('admin', plan);
    expect(await screen.findByText(label)).toBeInTheDocument();
    expect(screen.getByRole('link')).toHaveAttribute('href', '/site-da-clinica');
  });
  it('não aparece nem consulta para a recepção', async () => {
    const session = await shortcut('reception');
    await waitFor(() => expect(session.called('GET', '/api/saas/subscription')).toHaveLength(1));
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(session.called('GET', SITE)).toEqual([]);
  });
});
