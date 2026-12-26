import '@testing-library/jest-dom/vitest';
import { LEGAL_VERSION } from '@clinicare/config/legal';
import { cleanup, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderAt, reply, stubSession, type Routes } from '@/test-session';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const TOKEN = 'a'.repeat(43), PATH = `/public/quotes/${TOKEN}`;
const quote = {
  clinicName: 'Clínica Essenza', logoUrl: null, number: 12, patientFirstName: 'Bia', status: 'sent', offerName: 'Peeling', items: [{ name: 'Peeling', sessions: 3, unitPriceCents: 20_000, totalCents: 60_000 }],
  subtotalCents: 60_000, discountCents: 6_000, totalCents: 54_000, depositCents: 14_000, installments: [{ dueOn: '2027-01-10', amountCents: 20_000 }, { dueOn: '2027-02-10', amountCents: 20_000 }],
  validUntil: '2027-01-08', message: 'Foi um prazer te receber.', acceptedAt: null, deposit: null, privacyPath: '/privacidade?clinica=t1',
};
const pix = { payload: '00020126PIX6304ABCD', amountCents: 14_000, merchantName: 'CLINICA ESSENZA' };
const accepted = (deposit: unknown = { status: 'pending', pix }) => ({ ...quote, status: 'accepted', acceptedAt: '2026-12-24T12:00:00Z', deposit });
function open(routes: Routes) {
  const session = stubSession('admin', routes);
  renderAt(`/orcamento/${TOKEN}`);
  return { ...session, user: userEvent.setup() };
}
const accept = () => screen.getByRole('button', { name: 'Aceitar orçamento' });

describe('página do orçamento', () => {
  it('mostra tudo, aceita com nome e consentimento e entrega o Pix da entrada, sem nenhuma chamada autenticada', async () => {
    const { calls, called, user } = open({ [`GET ${PATH}`]: () => quote, [`POST ${PATH}/accept`]: () => accepted() });
    expect(await screen.findByRole('heading', { name: 'Bia, este é o seu orçamento' })).toBeInTheDocument();
    for (const text of ['Vale até 8 de janeiro de 2027', 'Foi um prazer te receber.', '3 sessões', '− R$ 60,00', 'R$ 540,00', '10 de fevereiro de 2027']) expect(screen.getByText(text)).toBeInTheDocument();
    expect(document.head.querySelector('meta[name=robots]')).toHaveAttribute('content', 'noindex, nofollow');
    expect(screen.getByRole('checkbox')).not.toBeChecked();

    await user.type(screen.getByLabelText('Seu nome completo'), 'Bia');
    await user.click(accept());
    expect(screen.getByLabelText('Seu nome completo')).toHaveAccessibleDescription('Escreva o seu nome e sobrenome.');
    expect(screen.getByLabelText('Seu nome completo')).toHaveFocus();
    await user.type(screen.getByLabelText('Seu nome completo'), '  Moreira ');
    await user.click(accept());
    expect(screen.getByRole('checkbox')).toHaveFocus();
    expect(called('POST', `${PATH}/accept`)).toHaveLength(0);
    await user.click(screen.getByRole('checkbox'));
    await user.click(accept());

    await waitFor(() => expect(screen.getByRole('heading', { name: 'Orçamento aceito, Bia!' })).toHaveFocus());
    expect(called('POST', `${PATH}/accept`).map((call) => call.body)).toEqual([{ fullName: 'Bia Moreira', consent: true, consentVersion: LEGAL_VERSION }]);
    expect(screen.getByLabelText('Pix copia e cola')).toHaveValue(pix.payload);
    expect(calls.filter(({ url }) => !url.startsWith('/public/'))).toEqual([]);
  });

  it.each([
    ['com chave Pix', { status: 'pending', pix }, 'Pague a entrada no Pix'], ['sem chave Pix', { status: 'pending', pix: null }, /combina com você como pagar a entrada/], ['já recebida', { status: 'received', pix: null }, /recebida\. Obrigado/],
  ])('recarregar depois do aceite não pede de novo: entrada %s', async (_, deposit, text) => {
    const { called } = open({ [`GET ${PATH}`]: () => accepted(deposit) });
    expect(await screen.findByRole('heading', { name: 'Orçamento aceito, Bia!' })).toBeInTheDocument();
    expect(screen.getByText((_content, element) => element !== null && /^(P|H2)$/.test(element.tagName) && (typeof text === 'string' ? element.textContent === text : text.test(element.textContent ?? '')))).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Aceitar orçamento' })).not.toBeInTheDocument();
    expect(called('POST', `${PATH}/accept`)).toHaveLength(0);
  });

  it('link que não vale: a mesma tela ao abrir e ao aceitar', async () => {
    const gone = () => reply(404, { error: 'Link inválido ou expirado.', code: 'QUOTE_LINK_INVALID' });
    open({ [`GET ${PATH}`]: gone });
    expect(await screen.findByRole('heading', { name: 'Este orçamento não está mais disponível' })).toBeInTheDocument();
    cleanup();
    const { user } = open({ [`GET ${PATH}`]: () => quote, [`POST ${PATH}/accept`]: gone });
    await user.type(await screen.findByLabelText('Seu nome completo'), 'Bia Moreira');
    await user.click(screen.getByRole('checkbox'));
    await user.click(accept());
    expect(await screen.findByRole('heading', { name: 'Este orçamento não está mais disponível' })).toBeInTheDocument();
  });

  it('limite de tentativas e consentimento recusado mantêm o que foi digitado', async () => {
    let failure = reply(429, { error: 'Muitas tentativas.', code: 'RATE_LIMITED' });
    const { user } = open({ [`GET ${PATH}`]: () => quote, [`POST ${PATH}/accept`]: () => failure });
    await user.type(await screen.findByLabelText('Seu nome completo'), 'Bia Moreira');
    await user.click(screen.getByRole('checkbox'));
    await user.click(accept());
    expect(await screen.findByRole('alert')).toHaveTextContent('Aguarde um minuto');
    expect(screen.getByLabelText('Seu nome completo')).toHaveValue('Bia Moreira');
    failure = reply(400, { error: 'Recarregue a página para ver o texto atual.', code: 'CONSENT_VERSION_UNKNOWN' });
    await user.click(accept());
    expect(await screen.findByRole('button', { name: 'Recarregar a página' })).toBeInTheDocument();
  });

  it('429 ao abrir oferece tentar de novo', async () => {
    let limited = true;
    const { user } = open({ [`GET ${PATH}`]: () => limited ? reply(429, { error: 'Muitas tentativas.', code: 'RATE_LIMITED' }) : quote });
    expect(await screen.findByRole('heading', { name: 'Muitas tentativas seguidas' })).toBeInTheDocument();
    limited = false;
    await user.click(screen.getByRole('button', { name: 'Tentar de novo' }));
    expect(await screen.findByRole('heading', { name: 'Bia, este é o seu orçamento' })).toBeInTheDocument();
  });
});
