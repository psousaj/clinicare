import '@testing-library/jest-dom/vitest';
import { cleanup, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LEGAL_VERSION } from '@clinicare/config/legal';
import { renderAt, reply, stubSession, type Routes } from '@/test-session';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const TOKEN = 'token-secreto-do-paciente';
const base = `/public/appointment-confirmations/${TOKEN}`;
// 02:30Z do dia 29 é 23:30 do dia 28 na clínica: vale o que a API calculou, não o fuso do aparelho.
const details = (extra = {}) => ({ clinicName: 'Clínica Essenza', logoUrl: null, patientFirstName: 'Marina', startsAt: '2026-12-29T02:30:00.000Z', date: '2026-12-28', time: '23:30', timeZone: 'America/Sao_Paulo', confirmed: false, privacyPath: '/privacidade?clinica=t1', ...extra });
const open = (routes: Routes) => { const session = stubSession('reception', routes); renderAt(`/confirmar/${TOKEN}`); return session; };
const button = () => screen.findByRole('button', { name: 'Confirmar presença' });
const consent = () => screen.getByRole('checkbox', { name: /^Autorizo Clínica Essenza a registrar a confirmação/ });
async function confirm() {
  const user = userEvent.setup();
  await button();
  await user.click(consent());
  await user.click(await button());
}

describe('página de confirmação do paciente', () => {
  it('abrir não confirma; o botão confirma e leva o foco para a resposta', async () => {
    const { called, calls } = open({ [`GET ${base}`]: () => details(), [`POST ${base}/confirm`]: () => ({ confirmed: true, confirmedAt: '2026-12-26T10:00:00Z' }) });
    expect(await button()).toBeEnabled();
    expect(screen.getByText('Clínica Essenza')).toBeInTheDocument();
    expect(screen.getByRole('main')).toHaveTextContent(/segunda-feira, 28 de dezembroàs 23:30/);
    expect(calls.map((call) => call.method)).toEqual(['GET']);
    await confirm();
    const heading = await screen.findByRole('heading', { name: 'Presença confirmada, Marina!' });
    expect(heading).toHaveFocus();
    expect(called('POST', `${base}/confirm`).map((call) => call.body)).toEqual([{ consent: true, consentVersion: LEGAL_VERSION }]);
    expect(screen.queryByRole('button', { name: 'Confirmar presença' })).not.toBeInTheDocument();
  });

  it('sem marcar a caixa, não envia: explica o erro na caixa e leva o foco para ela', async () => {
    const { called } = open({ [`GET ${base}`]: () => details(), [`POST ${base}/confirm`]: () => ({ confirmed: true }) });
    const user = userEvent.setup();
    await user.click(await button());
    expect(called('POST', `${base}/confirm`)).toHaveLength(0);
    expect(consent()).not.toBeChecked();
    expect(consent()).toHaveFocus();
    expect(consent()).toBeInvalid();
    expect(consent()).toHaveAccessibleDescription('Marque a caixa para confirmar a sua presença.');
    await user.click(screen.getByText(/^Autorizo Clínica Essenza/));
    expect(consent()).toBeChecked();
    expect(consent()).toBeValid();
    const policy = screen.getByRole('link', { name: /^Política de Privacidade/ });
    expect(policy).toHaveAttribute('href', '/privacidade?clinica=t1');
    expect(policy).toHaveAttribute('target', '_blank');
  });

  it('versão de texto que a API não conhece pede para recarregar', async () => {
    open({ [`GET ${base}`]: () => details(), [`POST ${base}/confirm`]: () => reply(400, { error: 'A Política de Privacidade mudou. Recarregue a página e marque novamente.', code: 'CONSENT_VERSION_UNKNOWN' }) });
    await confirm();
    expect(await screen.findByRole('button', { name: 'Recarregar a página' })).toBeInTheDocument();
    expect(consent()).toHaveFocus();
    expect(consent()).toHaveAccessibleDescription(/Recarregue a página/);
  });

  it('já confirmado não pede de novo', async () => {
    open({ [`GET ${base}`]: () => details({ confirmed: true }) });
    expect(await screen.findByRole('heading', { name: 'Presença confirmada, Marina!' })).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
  });

  it('link inválido, ao abrir ou ao confirmar, orienta a falar com a clínica', async () => {
    const invalid = () => reply(404, { error: 'Link inválido ou expirado.', code: 'CONFIRMATION_LINK_INVALID' });
    open({ [`GET ${base}`]: invalid });
    expect(await screen.findByRole('alert')).toHaveTextContent(/Este link não vale mais.*Fale com a clínica/);
    cleanup();
    open({ [`GET ${base}`]: () => details(), [`POST ${base}/confirm`]: invalid });
    await confirm();
    expect(await screen.findByRole('alert')).toHaveTextContent('Este link não vale mais');
  });

  it('limite de tentativas ao abrir permite tentar de novo', async () => {
    let limited = true;
    open({ [`GET ${base}`]: () => limited ? reply(429, { error: 'Muitas tentativas.', code: 'RATE_LIMITED' }) : details() });
    expect(await screen.findByRole('alert')).toHaveTextContent(/Muitas tentativas seguidas.*Aguarde um minuto/);
    limited = false;
    await userEvent.setup().click(screen.getByRole('button', { name: 'Tentar de novo' }));
    expect(await button()).toBeInTheDocument();
  });

  it('sem conexão ao confirmar, diz que ainda não valeu e mantém o botão', async () => {
    open({ [`GET ${base}`]: () => details() });
    await button();
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    await confirm();
    expect(await screen.findByRole('alert')).toHaveTextContent(/Sem conexão.*ainda não foi confirmada/);
    expect(await button()).toBeEnabled();
  });

  it('mesmo com o aparelho sem rede, a página responde em vez de carregar para sempre', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    renderAt(`/confirmar/${TOKEN}`);
    expect(await screen.findByRole('alert')).toHaveTextContent('Sem conexão');
  });

  it('mantém o token fora do título, do console e do armazenamento, e pede noindex e no-referrer', async () => {
    const spies = (['log', 'info', 'warn', 'error'] as const).map((method) => vi.spyOn(console, method));
    open({ [`GET ${base}`]: () => details() });
    await button();
    expect(document.title).not.toContain(TOKEN);
    expect(document.querySelector('meta[name="robots"]')).toHaveAttribute('content', 'noindex, nofollow');
    expect(document.querySelector('meta[name="referrer"]')).toHaveAttribute('content', 'no-referrer');
    expect(JSON.stringify(spies.flatMap((spy) => spy.mock.calls))).not.toContain(TOKEN);
    await waitFor(() => expect(JSON.stringify([{ ...localStorage }, { ...sessionStorage }])).not.toContain(TOKEN));
  });
});
