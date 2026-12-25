import '@testing-library/jest-dom/vitest';
import { LEGAL_COMPANY, PRIVACY_POLICY, TERMS_OF_USE } from '@clinicare/config/legal';
import { cleanup, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderAt, reply, stubSession, type Routes } from '@/test-session';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const open = (path: string, routes: Routes = {}) => { const session = stubSession('reception', routes); renderAt(path); return session; };
const identification = '/public/clinics/clinica-bela/identification';
const privacy = () => screen.findByRole('heading', { level: 1, name: 'Política de Privacidade' });

describe('páginas legais', () => {
  it.each([
    ['/privacidade', PRIVACY_POLICY],
    ['/termos', TERMS_OF_USE],
  ])('%s mostra o texto inteiro, com índice, sem nenhuma requisição', async (path, legal) => {
    const { calls } = open(path);
    expect(await screen.findByRole('heading', { level: 1, name: legal.title })).toBeInTheDocument();
    expect(document.title).toBe(`${legal.title} · Clínicare`);
    expect(screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent)).toEqual(legal.sections.map(({ heading }) => heading));
    const text = screen.getByRole('article').textContent;
    for (const part of [legal.introduction, ...legal.sections.flatMap(({ paragraphs = [], items = [] }) => [...paragraphs, ...items])]) expect(text).toContain(part);
    const index = within(screen.getAllByRole('navigation', { name: 'Nesta página' })[0]!).getAllByRole('link');
    expect(index).toHaveLength(legal.sections.length);
    for (const link of index) expect(document.getElementById(link.getAttribute('href')!.slice(1))).toHaveTextContent(link.textContent!);
    await userEvent.setup().hover(screen.getByRole('link', { name: 'Clínicare' }));
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(calls).toEqual([]);
  });

  it('mostra os dados provisórios da empresa como estão', async () => {
    open('/privacidade');
    await privacy();
    expect(LEGAL_COMPANY.legalName).toContain('[PROVISÓRIO]');
    expect(screen.getByRole('article')).toHaveTextContent(LEGAL_COMPANY.legalName);
  });

  it('com ?clinica=, nomeia a clínica e consulta só a identificação dela', async () => {
    const { calls } = open('/privacidade?clinica=clinica-bela', { [`GET ${identification}`]: () => ({ name: 'Clínica Bela', cnpj: '12345678000190', phone: '11999990000' }) });
    await privacy();
    expect(screen.getByRole('article')).toHaveTextContent('A controladora dos dados de pacientes e de interessados é a clínica que atende você: Clínica Bela, CNPJ 12.345.678/0001-90, telefone (11) 99999-0000.');
    expect(calls.map(({ url }) => url)).toEqual([identification]);
  });

  it('aceita endereço de site só com números', async () => {
    const { calls } = open('/privacidade?clinica=2024', { 'GET /public/clinics/2024/identification': () => ({ name: 'Clínica 2024' }) });
    await privacy();
    expect(screen.getByRole('article')).toHaveTextContent('Clínica 2024');
    expect(calls).toHaveLength(1);
  });

  it('clínica que não existe mostra a versão geral, sem aviso', async () => {
    open('/privacidade?clinica=clinica-bela', { [`GET ${identification}`]: () => reply(404, { error: 'Clínica não encontrada.', code: 'CLINIC_NOT_FOUND' }) });
    await privacy();
    expect(screen.getByRole('article')).toHaveTextContent('identificada no formulário ou no site em que os dados são pedidos');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('falha ao identificar a clínica mostra a versão geral, avisa e tenta de novo', async () => {
    let failing = true;
    open('/privacidade?clinica=clinica-bela', { [`GET ${identification}`]: () => failing ? reply(429, { error: 'Muitas tentativas.', code: 'RATE_LIMITED' }) : { name: 'Clínica Bela' } });
    expect(await screen.findByRole('alert')).toHaveTextContent('Esta é a versão geral da política.');
    expect(await privacy()).toBeInTheDocument();
    failing = false;
    await userEvent.setup().click(screen.getByRole('button', { name: 'Tentar de novo' }));
    expect(await screen.findByText(/é a clínica que atende você: Clínica Bela\./)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
