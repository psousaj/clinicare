import '@testing-library/jest-dom/vitest';
import { LEGAL_VERSION } from '@clinicare/config/legal';
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderAt, reply, stubSession, type Routes } from '@/test-session';

afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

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
const consent = () => screen.findByRole('checkbox', { name: /^Autorizo Clínica Essenza a coletar e usar minhas respostas, inclusive o que eu preencher antes de enviar e as informações sobre a minha saúde/ });
const question = () => screen.queryByLabelText(/alergias/i);
const review = () => screen.getByRole('button', { name: 'Revisar respostas' });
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
    await user.click(review());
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
    if (name === 'Enviar anamnese') await user.click(review());
    await user.click(screen.getByRole('button', { name }));
    expect(await screen.findByRole('alert')).toHaveTextContent(`${message} Foram muitas tentativas seguidas. Suas respostas continuam nesta página`);
    if (name === 'Enviar anamnese') expect(screen.getByText('Pólen')).toBeVisible();
    else expect(question()).toHaveValue('Pólen');
    limited = false;
    await user.click(screen.getByRole('button', { name }));
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    expect(sent()).toHaveLength(2);
  });

  it('ao focar uma resposta longa, traz o campo inteiro para cima da barra de salvamento', async () => {
    const scroll = vi.fn();
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element, options) { scroll(this, options); };
    try {
      const { user } = open({ [`GET ${base}`]: () => form({ schema: { type: 'object', required: [], properties: { alergias: { type: 'string', title: 'Alergias', 'x-kind': 'longtext' }, idade: { type: 'integer', title: 'Idade' } } } }) });
      await user.click(await consent());
      await user.click(screen.getByLabelText(/Idade/));
      expect(scroll).not.toHaveBeenCalledWith(screen.getByLabelText(/Idade/), expect.anything());
      await user.click(question()!);
      expect(question()!.tagName).toBe('TEXTAREA');
      expect(scroll).toHaveBeenCalledWith(question(), { block: 'nearest' });
    } finally { Element.prototype.scrollIntoView = original; }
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

describe('rascunho que se salva sozinho', () => {
  // O relógio só anda quando o teste manda: nenhuma espera real.
  const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
  const write = (value: string) => fireEvent.change(question()!, { target: { value } });
  const start = async (routes: Routes = {}) => {
    const page = open(routes);
    await consent();
    vi.useFakeTimers({ now: new Date(2026, 11, 25, 14, 32) });
    vi.spyOn(Math, 'random').mockReturnValue(0);
    fireEvent.click(screen.getByRole('checkbox'));
    return page;
  };
  const hide = () => {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    fireEvent(document, new Event('visibilitychange'));
    fireEvent(window, new Event('pagehide'));
  };
  const drafts = (sent: ReturnType<typeof open>['sent']) => sent().map((call) => (call.body as { draft?: unknown }).draft);

  it('salva depois da pausa, com o consentimento, e diz a hora; nada fica no aparelho', async () => {
    const { sent } = await start();
    expect(screen.getByText(/salvo como rascunho/)).toBeVisible();
    await pass(600_000);
    expect(sent()).toEqual([]);
    write('Pó');
    write('Pólen');
    await pass(4_000);
    expect(sent()).toEqual([{ url: `${base}/draft`, method: 'PUT', body: { draft: { alergias: 'Pólen' }, ...accepted } }]);
    expect(screen.getByText('Rascunho salvo às 14:42')).toBeVisible();
    await pass(600_000);
    expect(sent()).toHaveLength(1);
    expect([localStorage.length, sessionStorage.length]).toEqual([0, 0]);
  });

  it('o leitor de tela ouve o primeiro salvamento e as mudanças de situação, não cada envio', async () => {
    let offline = false;
    await start({ [`PUT ${base}/draft`]: () => { if (offline) throw new TypeError('Failed to fetch'); return { saved: true }; } });
    const spoken = screen.getByTestId('draft-announcement'), heard: string[] = [];
    new MutationObserver(() => heard.push(spoken.textContent!)).observe(spoken, { childList: true, characterData: true, subtree: true });
    for (const value of ['a', 'b', 'c']) { write(value); await pass(20_000); }
    expect(heard).toEqual(['Rascunho salvo.']);
    offline = true;
    write('d');
    await pass(20_000);
    expect(screen.getAllByText('Sem conexão: vamos tentar de novo')[0]).toBeVisible();
    offline = false;
    fireEvent(window, new Event('online'));
    await pass(20_000);
    expect(heard).toEqual(['Rascunho salvo.', 'Sem conexão: vamos tentar de novo', 'Rascunho salvo.']);
  });

  it('ao esconder a página manda o que falta com keepalive, uma vez', async () => {
    const { sent } = await start();
    write('Pólen');
    hide();
    await pass(0);
    expect(drafts(sent)).toEqual([{ alergias: 'Pólen' }]);
    expect(vi.mocked(fetch).mock.calls.at(-1)![1]).toMatchObject({ method: 'PUT', keepalive: true });
  });

  it('sem o consentimento marcado, nem ao sair', async () => {
    const { sent } = await start();
    write('Pólen');
    fireEvent.click(screen.getByRole('checkbox'));
    hide();
    await pass(600_000);
    expect(sent()).toEqual([]);
  });

  it('link que deixou de valer: para, avisa e mantém as respostas', async () => {
    const { sent } = await start({ [`PUT ${base}/draft`]: () => reply(404, { error: 'Link inválido ou expirado.' }) });
    write('Pólen');
    await pass(4_000);
    expect(screen.getByRole('alert')).toHaveTextContent('não será salvo');
    write('Pólen e látex');
    hide();
    await pass(600_000);
    expect(sent()).toHaveLength(1);
    expect(question()).toHaveValue('Pólen e látex');
  });

  it('versão de texto desconhecida: para e avisa sem tirar o foco de quem digita', async () => {
    const { sent } = await start({ [`PUT ${base}/draft`]: () => reply(400, { error: 'A Política de Privacidade mudou. Recarregue a página e marque novamente.', code: 'CONSENT_VERSION_UNKNOWN' }) });
    question()!.focus();
    write('Pólen');
    await pass(4_000);
    expect(question()).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Recarregar a página' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Ver o aviso' }));
    expect(screen.getByRole('checkbox')).toHaveFocus();
    write('Pólen e látex');
    await pass(600_000);
    expect(sent()).toHaveLength(1);
  });

  it('enviada, nada mais sai: nem o que estava agendado, nem ao fechar', async () => {
    const { sent } = await start();
    write('Pólen');
    fireEvent.click(review());
    fireEvent.click(screen.getByRole('button', { name: 'Enviar anamnese' }));
    await pass(0);
    expect(screen.getByRole('heading', { name: 'Anamnese enviada. Obrigado!' })).toBeInTheDocument();
    hide();
    await pass(600_000);
    expect(sent().map((call) => call.url)).toEqual([`${base}/submit`]);
  });

  it('o envio falhou: o rascunho volta a ser salvo', async () => {
    const { sent } = await start({ [`POST ${base}/submit`]: () => reply(503, { error: 'Fora do ar.' }) });
    write('Pólen');
    fireEvent.click(review());
    fireEvent.click(screen.getByRole('button', { name: 'Enviar anamnese' }));
    await pass(20_000);
    expect(sent().map((call) => call.url)).toEqual([`${base}/submit`, `${base}/draft`]);
  });
});
