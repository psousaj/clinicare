import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApplicationMapEditor, type ApplicationMapEditorProps } from './ApplicationMapEditor';
import { ApplicationMapView } from './ApplicationMapView';
import { pointsNear, spreadLabels } from './points';
import type { ApplicationPoint, ApplicationProduct } from './types';
import { SCALE, sideOf, viewOrder, views } from './views';

const products: ApplicationProduct[] = [{ id: 'a', name: 'Toxina botulínica', unit: 'U' }, { id: 'b', name: 'Ácido hialurônico', unit: 'ml' }];
const toxin = (id: string, x: number, y: number, extra: Partial<ApplicationPoint> = {}): ApplicationPoint => ({ id, view: 'face_front', x, y, product: 'Toxina botulínica', quantity: '4', unit: 'U', ...extra });

let current: ApplicationPoint[];
const changes = vi.fn();
function Harness({ initial = [], ...props }: { initial?: ApplicationPoint[] } & Partial<ApplicationMapEditorProps>) {
  const [value, setValue] = useState(initial);
  current = value;
  return <ApplicationMapEditor products={products} {...props} value={value} onChange={(points) => { changes(points); setValue(points); }} />;
}
const setup = (props: Parameters<typeof Harness>[0] = {}) => ({ user: userEvent.setup(), ...render(<Harness {...props} />) });
const stage = () => document.querySelector<HTMLElement>('.amap-stage')!;
/** O zoom também é um `status`; o aviso das ações é o último. */
const announced = () => screen.getAllByRole('status').at(-1);
const marker = (number: number) => within(stage()).getByRole('button', { name: new RegExp(`^Ponto ${number}:`) });
/** O desenho ocupa 400 × 500 px a partir da origem: 1 px vale 25 em `x` e 20 em `y`. */
const tap = (user: ReturnType<typeof userEvent.setup>, clientX: number, clientY: number) => user.pointer({ keys: '[MouseLeft]', target: stage(), coords: { clientX, clientY } });

beforeEach(() => {
  changes.mockClear();
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(() => ({ x: 0, y: 0, left: 0, top: 0, right: 400, bottom: 500, width: 400, height: 500, toJSON() {} }));
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.useRealTimers(); });

describe('criar', () => {
  it('pede os dados no primeiro ponto e repete produto, quantidade e unidade no seguinte, sem lote nem observação', async () => {
    const submitted = vi.fn((event: React.FormEvent) => event.preventDefault());
    const user = userEvent.setup();
    render(<form onSubmit={submitted}><Harness /></form>);
    await tap(user, 200, 200);
    expect(changes).not.toHaveBeenCalled();
    const dialog = screen.getByRole('dialog', { name: 'Primeiro ponto' });
    await user.type(within(dialog).getByLabelText('Produto'), 'acido');
    await user.click(within(dialog).getByRole('option', { name: /Ácido hialurônico/ }));
    await user.type(within(dialog).getByLabelText('Quantidade'), '0,50');
    await user.type(within(dialog).getByLabelText('Lote (opcional)'), 'AH-1');
    await user.click(within(dialog).getByRole('button', { name: 'Marcar ponto' }));
    expect(current).toEqual([{ id: expect.any(String), view: 'face_front', x: 5000, y: 4000, product: 'Ácido hialurônico', quantity: '0.5', unit: 'ml', lot: 'AH-1' }]);
    // O formulário do atendimento, em volta, não pode ser enviado junto.
    expect(submitted).not.toHaveBeenCalled();

    await tap(user, 100, 100);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(current[1]).toEqual({ id: expect.any(String), view: 'face_front', x: 2500, y: 2000, product: 'Ácido hialurônico', quantity: '0.5', unit: 'ml' });
    expect(current[1]!.id).not.toBe(current[0]!.id);
    expect(screen.getByRole('group', { name: 'Totais' })).toHaveTextContent('Ácido hialurônico 1 ml 2 pontos');
  });

  it('recusa dados incompletos e mostra o motivo', async () => {
    const { user } = setup();
    await tap(user, 200, 200);
    await user.type(screen.getByLabelText('Produto'), 'Produto novo');
    await user.type(screen.getByLabelText('Quantidade'), '1.500');
    await user.click(screen.getByRole('button', { name: 'Marcar ponto' }));
    expect(screen.getByLabelText('Quantidade')).toBeInvalid();
    expect(screen.getByLabelText('Quantidade')).toHaveFocus();
    expect(screen.getByText('Use vírgula para decimais: 1,500 ou 1500.')).toBeInTheDocument();
    expect(changes).not.toHaveBeenCalled();
  });

  it('cria pela lista, só com teclado e sem apontar no desenho', async () => {
    const { user } = setup({ initial: [toxin('a', 5000, 5000)] });
    screen.getByRole('button', { name: 'Adicionar pela lista' }).focus();
    await user.keyboard('{Enter}');
    await user.selectOptions(screen.getByLabelText('Posição no desenho'), 'Glabela');
    screen.getByRole('button', { name: 'Marcar ponto' }).focus();
    await user.keyboard('{Enter}');
    expect(current[1]).toMatchObject({ view: 'face_front', x: 5000, y: 4100, quantity: '4', unit: 'U' });
  });

  it('troca o que o próximo ponto repete sem mudar os já marcados', async () => {
    const { user } = setup({ initial: [toxin('a', 5000, 5000)] });
    await user.click(screen.getByRole('button', { name: 'Trocar o próximo ponto' }));
    await user.clear(screen.getByLabelText('Quantidade'));
    await user.type(screen.getByLabelText('Quantidade'), '2,5');
    await user.click(screen.getByRole('button', { name: 'Usar no próximo' }));
    await tap(user, 40, 40);
    expect(current.map(({ quantity }) => quantity)).toEqual(['4', '2.5']);
  });
});

describe('mover, editar e apagar', () => {
  it('move com setas, passo maior com Shift, e desfaz a sequência de uma vez', async () => {
    const { user } = setup({ initial: [toxin('a', 5000, 5000)] });
    marker(1).focus();
    await user.keyboard('{ArrowRight}{ArrowDown}');
    expect(current[0]).toMatchObject({ x: 5025, y: 5020 });
    await user.keyboard('{Shift>}{ArrowLeft}{ArrowUp}{/Shift}');
    expect(current[0]).toMatchObject({ x: 4775, y: 4820 });
    await user.click(screen.getByRole('button', { name: 'Desfazer' }));
    expect(current[0]).toMatchObject({ x: 5000, y: 5000 });
  });

  it('não passa da borda do desenho', async () => {
    const { user } = setup({ initial: [toxin('a', 100, 9950)] });
    marker(1).focus();
    await user.keyboard('{Shift>}{ArrowLeft}{ArrowDown}{/Shift}');
    expect(current[0]).toMatchObject({ x: 0, y: SCALE });
  });

  it('arrasta com o mouse numa só mudança e não cria ponto ao soltar', async () => {
    const { user } = setup({ initial: [toxin('a', 5000, 5000)] });
    await user.pointer([
      { keys: '[MouseLeft>]', target: stage(), coords: { clientX: 202, clientY: 250 } },
      { target: stage(), coords: { clientX: 230, clientY: 260 } }, { target: stage(), coords: { clientX: 242, clientY: 300 } },
      { keys: '[/MouseLeft]', target: stage(), coords: { clientX: 242, clientY: 300 } },
    ]);
    expect(changes).toHaveBeenCalledTimes(1);
    expect(current).toEqual([toxin('a', 6000, 6000)]);
  });

  it('com o dedo, passar por cima não move; segurar e arrastar move', () => {
    vi.useFakeTimers();
    setup({ initial: [toxin('a', 5000, 5000)] });
    const touch = (type: 'pointerDown' | 'pointerMove' | 'pointerUp', clientY: number) => fireEvent[type](stage(), { pointerId: 7, pointerType: 'touch', isPrimary: true, button: 0, clientX: 200, clientY });
    touch('pointerDown', 250); touch('pointerMove', 290); act(() => { vi.advanceTimersByTime(400); }); touch('pointerMove', 330); touch('pointerUp', 330);
    expect(changes).not.toHaveBeenCalled();
    touch('pointerDown', 250); act(() => { vi.advanceTimersByTime(300); }); touch('pointerMove', 300); touch('pointerUp', 300);
    expect(current[0]).toMatchObject({ x: 5000, y: 6000 });
  });

  it('move tocando no novo lugar', async () => {
    const { user } = setup({ initial: [toxin('a', 5000, 5000)] });
    await user.click(screen.getByRole('button', { name: 'Mover ponto 1' }));
    await tap(user, 100, 100);
    expect(current).toEqual([toxin('a', 2500, 2000)]);
  });

  it('edita pela lista e tira o lote apagado', async () => {
    const { user } = setup({ initial: [toxin('a', 5000, 5000, { lot: 'TX-1' })] });
    await user.click(screen.getByRole('button', { name: 'Editar ponto 1' }));
    await user.clear(screen.getByLabelText('Lote (opcional)'));
    await user.clear(screen.getByLabelText('Quantidade'));
    await user.type(screen.getByLabelText('Quantidade'), '6');
    await user.click(screen.getByRole('button', { name: 'Salvar ponto' }));
    expect(current).toEqual([toxin('a', 5000, 5000, { quantity: '6' })]);
    expect(current[0]).not.toHaveProperty('lot');
  });

  it('apaga, renumera e desfaz', async () => {
    const initial = [toxin('a', 2000, 2000), toxin('b', 5000, 5000, { quantity: '6' })];
    const { user } = setup({ initial });
    await user.click(screen.getByRole('button', { name: 'Apagar ponto 1' }));
    expect(current.map(({ id }) => id)).toEqual(['b']);
    expect(marker(1)).toHaveAccessibleName(/6 U/);
    expect(announced()).toHaveTextContent('Ponto 1 apagado.');
    expect(screen.getByRole('button', { name: 'Desfazer' })).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(current).toEqual(initial);
  });

  it('não desfaz para pontos que foram trocados por fora', async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    const { rerender } = render(<ApplicationMapEditor products={[]} value={[toxin('a', 1000, 1000)]} onChange={onChange} />);
    await user.click(screen.getByRole('button', { name: 'Apagar ponto 1' }));
    rerender(<ApplicationMapEditor products={[]} value={[toxin('z', 1000, 1000)]} onChange={onChange} />);
    onChange.mockClear();
    await user.click(screen.getByRole('button', { name: 'Desfazer' }));
    expect(onChange).not.toHaveBeenCalled();
  });

  it('pontos próximos abrem um seletor em vez de adivinhar', async () => {
    const { user } = setup({ initial: [toxin('a', 5000, 5000), toxin('b', 5100, 5000, { quantity: '6' })] });
    await tap(user, 201, 250);
    const chooser = await screen.findByRole('dialog', { name: 'Pontos próximos' });
    expect(within(chooser).getByRole('button', { name: /Novo ponto aqui/ })).toBeInTheDocument();
    await user.click(within(chooser).getByRole('button', { name: /6 U/ }));
    expect(changes).not.toHaveBeenCalled();
    expect(marker(2)).toHaveAttribute('data-selected');
  });
});

describe('sessão anterior', () => {
  const previous = { date: '2026-09-12', points: [toxin('old', 3000, 3000, { lot: 'VELHO', note: 'Hematoma leve' })] };

  it('copia como novos, sem lote nem observação', async () => {
    const { user } = setup({ previous });
    expect(screen.getByText('Sessão anterior, 12/09/2026')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Copiar pontos' }));
    expect(current).toEqual([{ ...toxin('', 3000, 3000), id: expect.any(String) }]);
    expect(current[0]!.id).not.toBe('old');
    expect(announced()).toHaveTextContent('Confira cada um antes de salvar');
    await user.click(screen.getByRole('button', { name: 'Desfazer' }));
    expect(current).toEqual([]);
  });

  it('com pontos já marcados, pergunta entre somar e substituir', async () => {
    const { user } = setup({ previous, initial: [toxin('a', 5000, 5000)] });
    await user.click(screen.getByRole('button', { name: 'Copiar pontos' }));
    expect(changes).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Somar aos atuais' }));
    expect(current.map(({ x }) => x)).toEqual([5000, 3000]);
    await user.click(screen.getByRole('button', { name: 'Copiar pontos' }));
    await user.click(screen.getByRole('button', { name: 'Substituir os atuais' }));
    expect(current.map(({ x }) => x)).toEqual([3000]);
  });
});

describe('sem edição', () => {
  it('só leitura não cria, não move e não oferece ações', async () => {
    const { user } = setup({ readOnly: true, initial: [toxin('a', 5000, 5000)], previous: { date: '2026-09-12', points: [toxin('old', 3000, 3000)] } });
    await tap(user, 40, 40);
    marker(1).focus();
    await user.keyboard('{ArrowRight}{Delete}{Enter}');
    expect(changes).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Adicionar|Apagar|Editar|Mover|Copiar|Desfazer|Trocar/ })).not.toBeInTheDocument();
  });

  it('desabilitado mantém os botões, sem efeito', async () => {
    const { user } = setup({ disabled: true, initial: [toxin('a', 5000, 5000)] });
    await tap(user, 40, 40);
    expect(changes).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Apagar ponto 1' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Adicionar pela lista' })).toBeDisabled();
  });

  it('ApplicationMapView mostra só os desenhos usados, a lista e os totais', () => {
    render(<ApplicationMapView points={[toxin('a', 2000, 5000, { lot: 'TX-1' }), toxin('b', 2000, 5000, { view: 'body_back' })]} />);
    expect(screen.getAllByRole('img').map((image) => image.getAttribute('aria-label'))).toEqual(['Rosto de frente, com 1 ponto: 1', 'Corpo de costas, com 1 ponto: 2']);
    expect(screen.getByRole('list', { name: 'Totais por produto' })).toHaveTextContent('Toxina botulínica 8 U 2 pontos');
    expect(screen.getByText('Rosto de frente, lado direito do paciente. Lote TX-1')).toBeInTheDocument();
    expect(screen.getByText('Corpo de costas, lado esquerdo do paciente')).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
});

describe('geometria', () => {
  it('trata o lado como o do paciente em cada vista', () => {
    const side = (view: ApplicationPoint['view'], x: number) => sideOf({ view, x });
    expect([side('face_front', 2000), side('body_back', 2000), side('face_front', 5000), side('face_right', 9000), side('face_left', 100)]).toEqual(['lado direito do paciente', 'lado esquerdo do paciente', 'centro', 'lado direito do paciente', 'lado esquerdo do paciente']);
  });

  it('os lugares da lista dizem o mesmo lado que o desenho', () => {
    for (const view of viewOrder) for (const { id, label, x, y } of views[view].landmarks) {
      expect(Number.isInteger(x) && Number.isInteger(y) && x >= 0 && x <= SCALE && y >= 0 && y <= SCALE, id).toBe(true);
      const named = /lado (direito|esquerdo)$/.exec(label)?.[0];
      if (named) expect(sideOf({ view, x }), `${view}: ${label}`).toBe(`${named} do paciente`);
    }
  });

  it('acha os pontos do mais perto ao mais longe, só na vista', () => {
    const points = [toxin('longe', 5500, 5000), toxin('perto', 5100, 5000), toxin('outra', 5000, 5000, { view: 'face_left' })];
    expect(pointsNear(points, 'face_front', { x: 200, y: 250 }, { width: 400, height: 500 }, 22).map(({ id }) => id)).toEqual(['perto', 'longe']);
  });

  it('separa os números próximos e deixa os isolados no lugar', () => {
    const box = { width: 400, height: 500 }, anchors = [{ x: 200, y: 205 }, { x: 184, y: 196 }, { x: 216, y: 196 }, { x: 200, y: 205 }, { x: 60, y: 400 }];
    const labels = spreadLabels(anchors, 19, box);
    expect(labels[4]).toEqual(anchors[4]);
    labels.forEach((a, i) => labels.slice(i + 1).forEach((b) => expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(36)));
    expect(spreadLabels(anchors, 19, box)).toEqual(labels);
  });
});
