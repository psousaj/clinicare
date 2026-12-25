import '@testing-library/jest-dom/vitest';
import { LEGAL_VERSION } from '@clinicare/config/legal';
import { cleanup, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderAt, reply, stubSession, type Routes } from '@/test-session';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const base = '/public/anamnesis/tok';
const accepted = { consent: true, consentVersion: LEGAL_VERSION };
const form = (extra = {}) => ({
  title: 'Anamnese geral', description: null, draft: {}, privacyPath: '/privacidade?clinica=t1',
  schema: { type: 'object', required: ['alergias'], properties: { alergias: { type: 'string', title: 'Alergias' } } },
  branding: { clinicName: 'Clínica Essenza', professionalName: null, professionalRegistration: null }, ...extra,
});
const open = (routes: Routes = {}) => {
  const session = stubSession('reception', { [`GET ${base}`]: () => form(), [`PUT ${base}/draft`]: () => ({ saved: true }), [`POST ${base}/submit`]: () => ({ submitted: true }), ...routes });
  renderAt('/formulario/tok');
  return { ...session, user: userEvent.setup(), sent: () => session.calls.filter((call) => call.method !== 'GET') };
};
const consent = () => screen.findByRole('checkbox', { name: /^Autorizo Clínica Essenza a coletar e usar minhas respostas, inclusive informações sobre a minha saúde/ });
const question = () => screen.queryByLabelText(/alergias/i);
const save = () => screen.getByRole('button', { name: 'Salvar rascunho' });

describe('anamnese pelo link do paciente', () => {
  it('antes do consentimento, não mostra perguntas nem botões e não envia nada', async () => {
    const { user, sent, calls } = open();
    expect(await consent()).not.toBeChecked();
    expect(question()).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /rascunho|enviar/i })).not.toBeInTheDocument();
    expect(screen.getByText('Marque a caixa acima para ver as perguntas.')).toBeVisible();
    const policy = screen.getByRole('link', { name: /^Política de Privacidade/ });
    expect(policy).toHaveAttribute('href', '/privacidade?clinica=t1');
    expect(policy).toHaveAttribute('target', '_blank');
    await user.keyboard('{Tab}{Tab}{Enter}');
    expect(sent()).toEqual([]);
    expect(calls.map((call) => call.url)).toEqual([base]);
  });

  it('marcar pelo rótulo mostra as perguntas; rascunho e envio levam o consentimento e a versão', async () => {
    const { user, sent } = open();
    await consent();
    await user.click(screen.getByText(/^Autorizo Clínica Essenza/));
    expect(await consent()).toBeChecked();
    await user.type(question()!, 'Pólen');
    expect(sent()).toEqual([]);
    await user.click(save());
    await waitFor(() => expect(sent()).toEqual([{ url: `${base}/draft`, method: 'PUT', body: { draft: { alergias: 'Pólen' }, ...accepted } }]));
    await user.click(screen.getByRole('button', { name: 'Enviar anamnese' }));
    expect(await screen.findByRole('heading', { name: 'Anamnese enviada. Obrigado!' })).toBeInTheDocument();
    expect(sent()[1]).toEqual({ url: `${base}/submit`, method: 'POST', body: { answers: { alergias: 'Pólen' }, ...accepted } });
  });

  it('quem volta com rascunho autoriza de novo e só então vê as respostas; desmarcar esconde sem apagar', async () => {
    const { user } = open({ [`GET ${base}`]: () => form({ draft: { alergias: 'Látex' } }) });
    expect(await consent()).not.toBeChecked();
    expect(screen.queryByDisplayValue('Látex')).not.toBeInTheDocument();
    expect(screen.getByText(/as respostas que você já preencheu/)).toBeVisible();
    await user.click(await consent());
    expect(question()).toHaveValue('Látex');
    await user.type(question()!, ' e pólen');
    await user.click(await consent());
    expect(question()).not.toBeInTheDocument();
    await user.click(await consent());
    expect(question()).toHaveValue('Látex e pólen');
  });

  it.each([
    ['Salvar rascunho', `PUT ${base}/draft`, 'O rascunho não foi salvo.'],
    ['Enviar anamnese', `POST ${base}/submit`, 'A anamnese não foi enviada.'],
  ])('429 em "%s" mantém o que foi digitado e permite repetir', async (name, route, message) => {
    let limited = true;
    const { user, sent } = open({ [route]: () => limited ? reply(429, { error: 'Muitas tentativas.', code: 'RATE_LIMITED' }) : { saved: true, submitted: true } });
    await user.click(await consent());
    await user.type(question()!, 'Pólen');
    await user.click(screen.getByRole('button', { name }));
    expect(await screen.findByRole('alert')).toHaveTextContent(`${message} Foram muitas tentativas seguidas. Suas respostas continuam nesta página`);
    expect(question()).toHaveValue('Pólen');
    limited = false;
    await user.click(screen.getByRole('button', { name }));
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    expect(sent()).toHaveLength(2);
  });

  it('versão de texto desconhecida: erro ligado à caixa, com foco, sem esconder as respostas', async () => {
    const { user } = open({ [`PUT ${base}/draft`]: () => reply(400, { error: 'A Política de Privacidade mudou. Recarregue a página e marque novamente.', code: 'CONSENT_VERSION_UNKNOWN' }) });
    await user.click(await consent());
    await user.type(question()!, 'Pólen');
    await user.click(save());
    expect(await screen.findByRole('button', { name: 'Recarregar a página' })).toBeInTheDocument();
    expect(await consent()).toHaveFocus();
    expect(await consent()).toBeInvalid();
    expect(await consent()).toHaveAccessibleDescription(/Recarregue a página.*não salvou se perdem/);
    expect(question()).toHaveValue('Pólen');
  });

  it('limite de tentativas ao abrir permite tentar de novo; link inválido, não', async () => {
    let limited = true;
    const { user } = open({ [`GET ${base}`]: () => limited ? reply(429, { error: 'Muitas tentativas. Aguarde um momento e tente novamente.', code: 'RATE_LIMITED' }) : form() });
    expect(await screen.findByRole('alert')).toHaveTextContent('Muitas tentativas.');
    limited = false;
    await user.click(screen.getByRole('button', { name: 'Tentar de novo' }));
    expect(await consent()).toBeInTheDocument();
    cleanup();
    open({ [`GET ${base}`]: () => reply(404, { error: 'Link inválido, expirado ou já enviado.' }) });
    expect(await screen.findByRole('alert')).toHaveTextContent('Link inválido');
    expect(screen.queryByRole('button', { name: 'Tentar de novo' })).not.toBeInTheDocument();
  });
});
