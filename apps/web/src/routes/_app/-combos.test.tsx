import '@testing-library/jest-dom/vitest';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderAt, reply, stubSession, type Routes } from '@/test-session';

// 23/12/2026, 22h na clínica: em UTC já é dia 24.
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-24T01:00:00Z') }); });
afterEach(() => { toast.dismiss(); cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

const day = (date: string) => `${date}T00:00:00.000Z`;
const combo = (id: string, name: string, extra: object = {}) => ({ id, name, priceCents: 80_000, active: true, items: [{ procedureId: 'pr1', sessions: 1 }], ...extra });
const last = combo('c1', 'Combo Hoje', { validUntil: day('2026-12-23') });
const expired = combo('c2', 'Combo Verão', { validUntil: day('2026-12-22') });
const upcoming = combo('c3', 'Combo Janeiro', { validFrom: day('2026-12-24'), validUntil: day('2027-01-31') });

function open(path: string, combos: object[], routes: Routes = {}) {
  const session = stubSession('admin', {
    'GET /api/combos': () => combos, 'GET /api/procedures': () => [{ id: 'pr1', name: 'Peeling', priceCents: 1000 }],
    'GET /api/patients': () => [{ id: 'p1', fullName: 'Bia Moreira' }], 'GET /api/patients/p1': () => ({ id: 'p1', fullName: 'Bia Moreira' }),
    'GET /api/patients/p1/history': () => ({ patient: { id: 'p1', fullName: 'Bia Moreira' }, events: [], pending: [] }), 'GET /api/professionals': () => [{ id: 'u1', name: 'Dra. Paula' }], ...routes,
  });
  renderAt(path);
  return { ...session, user: userEvent.setup() };
}
const options = (select: HTMLElement) => within(select).getAllByRole('option').map((option) => option.textContent);

describe('vigência do combo, por dia da clínica', () => {
  it('no catálogo, o último dia vale até a meia-noite daqui, e o que começa amanhã ainda não vale', async () => {
    open('/procedimentos?aba=combos', [last, expired, upcoming]);
    const row = async (name: string) => (await screen.findByText(name)).closest('tr')!;
    expect(await row('Combo Hoje')).toHaveTextContent('Ativo');
    expect(await row('Combo Verão')).toHaveTextContent('Vencido');
    expect(await row('Combo Janeiro')).toHaveTextContent('Agendado');
  });

  it('no novo acompanhamento, só o vigente é escolhível, e a tela diz o que ficou de fora', async () => {
    const { user } = open('/', [last, expired, upcoming]);
    await user.click(await screen.findByRole('button', { name: /Novo acompanhamento/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Novo acompanhamento' });
    await waitFor(() => expect(options(within(dialog).getByLabelText('Oferta'))).toEqual(['Selecione…', 'Combo - Combo Hoje']));
    expect(dialog).toHaveTextContent('Fora da vigência: Combo Verão (até 22/12/2026) e Combo Janeiro (a partir de 24/12/2026).');
  });

  it('com muitos fora da vigência, resume em vez de listar', async () => {
    const { user } = open('/', [last, ...[1, 2, 3, 4].map((index) => ({ ...expired, id: `v${index}`, name: `Antigo ${index}` }))]);
    await user.click(await screen.findByRole('button', { name: /Novo acompanhamento/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Novo acompanhamento' });
    await waitFor(() => expect(dialog).toHaveTextContent('4 combos estão fora da vigência e não aparecem aqui. As datas ficam em Procedimentos, na aba Combos.'));
    expect(dialog).not.toHaveTextContent('Antigo 1');
  });

  it('se a API recusar mesmo assim, o motivo fica na tela e a lista é relida', async () => {
    const { user, called } = open('/', [last], { 'POST /api/followups': () => reply(409, { error: 'Este combo está fora da vigência.', code: 'COMBO_OUT_OF_VALIDITY' }) });
    await user.click(await screen.findByRole('button', { name: /Novo acompanhamento/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Novo acompanhamento' });
    await waitFor(() => expect(options(within(dialog).getByLabelText('Oferta'))).toHaveLength(2));
    await user.click(within(dialog).getByRole('combobox', { name: 'Paciente' }));
    await user.click(await screen.findByRole('option', { name: 'Bia Moreira' }));
    await user.selectOptions(within(dialog).getByLabelText('Oferta'), 'combo:c1');
    const before = called('GET', '/api/combos').length;
    await user.click(within(dialog).getByRole('button', { name: 'Iniciar' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Este combo está fora da vigência. Nada foi criado.');
    expect(screen.getAllByText(/Este combo está fora da vigência/)).toHaveLength(1);
    await waitFor(() => expect(called('GET', '/api/combos').length).toBeGreaterThan(before));
  });

  it('no orçamento, também', async () => {
    const { user } = open('/pacientes/p1?aba=orcamentos', [last, expired, upcoming]);
    await user.click(await screen.findByRole('button', { name: 'Novo orçamento' }));
    const form = await screen.findByRole('dialog', { name: 'Novo orçamento' });
    await user.click(within(form).getByRole('button', { name: 'Combo' }));
    expect(options(await within(form).findByLabelText('Combo'))).toEqual(['Escolha', expect.stringContaining('Combo Hoje')]);
    expect(form).toHaveTextContent('Fora da vigência: Combo Verão (até 22/12/2026) e Combo Janeiro (a partir de 24/12/2026).');
  });
});
