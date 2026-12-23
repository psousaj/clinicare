import './application-map.css';
import { APPLICATION_LIMITS } from '@clinicare/config/application-map';
import type { CSSProperties, KeyboardEvent, MouseEvent, PointerEvent as ReactPointerEvent, ReactNode } from 'react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Copy, Minus, Move, Pencil, Plus, Trash2, Undo2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ApplicationPointList, ApplicationTotals } from './ApplicationMapView';
import { ApplicationDrawing } from './drawings';
import { PointDialog, type PointDetails } from './PointDialog';
import { copyPoints, newPointId, nudge, pointCount, pointsNear, productTones, sessionDate, toScale } from './points';
import { amount } from './quantity';
import type { ApplicationPoint, ApplicationProduct, ApplicationView, PreviousApplications } from './types';
import { SCALE, edges, placeOf, positionOf, shortPlaceOf, viewOrder, views } from './views';

const zooms = [1, 1.5, 2, 3, 4];
/** Raio do alvo em pixels: 44 px de diâmetro no toque; no mouse, o tamanho do próprio número. */
const TOUCH_RADIUS = 22, MOUSE_RADIUS = 14;
/** Só arrasta com o dedo depois de segurar: passar o dedo por cima de um ponto continua rolando a página. */
const HOLD_MS = 250, TOUCH_SLOP = 8, MOUSE_SLOP = 4;

type Spot = { view: ApplicationView; x: number; y: number };
type Dialogs =
  | { kind: 'create'; at?: Spot }
  | { kind: 'edit'; id: string }
  | { kind: 'next' }
  | { kind: 'copy' };
type Gesture = { id: string; pointerId: number; touch: boolean; startX: number; startY: number; from: Spot; active: boolean; to?: { x: number; y: number }; timer?: number };
type Pan = { pointerId: number; startX: number; startY: number; left: number; top: number };
type Template = Pick<PointDetails, 'product' | 'quantity' | 'unit'>;

export type ApplicationMapEditorProps = {
  value: ApplicationPoint[];
  onChange: (points: ApplicationPoint[]) => void;
  products: ApplicationProduct[];
  previous?: PreviousApplications;
  readOnly?: boolean;
  disabled?: boolean;
  onSaveProduct?: (product: Pick<ApplicationProduct, 'name' | 'unit'>) => void;
  /** Há uma edição começada e ainda não confirmada (diálogo aberto ou ponto sendo movido): não troque `value` por baixo. */
  onHold?: (holding: boolean) => void;
  /** Salvar e o estado da gravação, na faixa que fica sempre à vista. */
  actions?: ReactNode;
};

const FULL = `O mapa aceita até ${APPLICATION_LIMITS.points} pontos. Apague um para marcar outro.`;

const same = (a: ApplicationPoint[], b: ApplicationPoint[]) => a === b || JSON.stringify(a) === JSON.stringify(b);

export function ApplicationMapEditor({ value, onChange, products, previous, readOnly = false, disabled = false, onSaveProduct, onHold, actions }: ApplicationMapEditorProps) {
  const locked = readOnly || disabled;
  const [view, setView] = useState<ApplicationView>(() => (value[0] ?? previous?.points[0])?.view ?? 'face_front');
  const [selectedId, setSelectedId] = useState<string>();
  const [movingId, setMovingId] = useState<string>();
  const [dialog, setDialog] = useState<Dialogs>();
  const [chooser, setChooser] = useState<{ left: number; top: number; at: Spot; ids: string[] }>();
  const [next, setNext] = useState<Template>();
  const [zoom, setZoom] = useState(1);
  const [showPrevious, setShowPrevious] = useState(true);
  const [sides, setSides] = useState({ left: true, right: true });
  const [message, setMessage] = useState('');
  const [drag, setDrag] = useState<{ id: string; x: number; y: number }>();
  const [history, setHistory] = useState<{ points: ApplicationPoint[]; tag: string }[]>([]);

  const holding = !!dialog || !!movingId || !!drag;
  useEffect(() => {
    if (!holding) return;
    onHold?.(true);
    return () => onHold?.(false);
  }, [holding]);

  const viewport = useRef<HTMLDivElement>(null), stage = useRef<HTMLDivElement>(null), undoButton = useRef<HTMLButtonElement>(null);
  const gesture = useRef<Gesture>(undefined), pan = useRef<Pan>(undefined), ignoreClick = useRef(false), touch = useRef(false), reveal = useRef<string>(undefined);
  const current = useRef(value), emitted = useRef(value);
  current.current = value;

  // Se quem usa o componente trocar os pontos por fora, desfazer voltaria para algo que não existe mais.
  useEffect(() => {
    if (same(value, emitted.current)) return;
    emitted.current = value;
    setHistory([]);
  }, [value]);

  const selected = value.find(({ id }) => id === selectedId);
  const moving = locked ? undefined : value.find(({ id }) => id === movingId);
  const template: Template | undefined = next ?? value.at(-1);
  const numberOf = (id: string) => current.current.findIndex((point) => point.id === id) + 1;
  const tone = productTones(value);
  const { left, right, whole } = edges[view];
  const { box } = views[view];
  const previousHere = previous && showPrevious ? previous.points.flatMap((point, index) => (point.view === view ? [{ point, number: index + 1 }] : [])) : [];

  /** `tag` igual ao da mudança anterior (setas seguidas no mesmo ponto) desfaz tudo de uma vez. */
  function commit(points: ApplicationPoint[], text: string, tag = '') {
    const before = current.current;
    setHistory((past) => (tag && past.at(-1)?.tag === tag ? past : [...past.slice(-49), { points: before, tag }]));
    current.current = points;
    emitted.current = points;
    setMessage(text);
    onChange(points);
  }
  function undo() {
    const last = history.at(-1);
    if (!last || locked) return;
    setHistory(history.slice(0, -1));
    current.current = last.points;
    emitted.current = last.points;
    setSelectedId(undefined);
    setMovingId(undefined);
    setMessage('Alteração desfeita.');
    onChange(last.points);
  }

  function create(details: PointDetails, at: Spot) {
    const point: ApplicationPoint = { id: newPointId(), ...at, ...details };
    setNext(undefined);
    setSelectedId(point.id);
    commit([...current.current, point], `Ponto ${current.current.length + 1} criado: ${details.product}, ${amount(details.quantity, details.unit)}. ${placeOf(point)}.`);
  }
  /** Mapa cheio: avisa no lugar das ações, em vez de criar um ponto que a API recusaria. */
  function isFull() {
    if (current.current.length < APPLICATION_LIMITS.points) return false;
    setSelectedId(undefined);
    setMessage(FULL);
    return true;
  }
  function mark(at: Spot) {
    if (locked) return setSelectedId(undefined);
    if (isFull()) return;
    if (!template) return setDialog({ kind: 'create', at });
    create({ product: template.product, quantity: template.quantity, unit: template.unit }, at);
  }
  function update(id: string, change: Partial<ApplicationPoint>, text: string, tag?: string) {
    commit(current.current.map((point) => (point.id === id ? { ...point, ...change } : point)), text, tag);
  }
  function moveTo(id: string, { x, y }: { x: number; y: number }) {
    setSelectedId(id);
    setMovingId(undefined);
    update(id, { x, y }, `Ponto ${numberOf(id)} movido.`);
  }
  function remove(id: string) {
    const number = numberOf(id);
    setSelectedId(undefined);
    setMovingId(undefined);
    commit(current.current.filter((point) => point.id !== id), `Ponto ${number} apagado.`);
    // O botão usado some com o ponto; "Desfazer" está sempre à vista.
    undoButton.current?.focus({ preventScroll: true });
  }
  function copyPrevious(mode: 'add' | 'replace') {
    if (!previous) return;
    const copies = copyPoints(previous.points);
    const base = mode === 'add' ? current.current : [];
    setDialog(undefined);
    setSelectedId(undefined);
    setNext(undefined);
    if (!copies.some((point) => point.view === view) && copies[0]) changeView(copies[0].view);
    commit([...base, ...copies], `${pointCount(copies.length)} da sessão de ${sessionDate(previous.date)} ${copies.length === 1 ? 'copiado' : 'copiados'}. Confira cada um antes de salvar. Lote e observação não são copiados.`);
  }

  function changeView(nextView: ApplicationView) {
    setView(nextView);
    setZoom(1);
    setSides({ left: true, right: true });
    setChooser(undefined);
    setMovingId(undefined);
    setSelectedId((id) => (current.current.some((point) => point.id === id && point.view === nextView) ? id : undefined));
  }
  /** Mostra um ponto no desenho a partir da lista. */
  function show(point: ApplicationPoint, options: { move?: boolean } = {}) {
    if (point.view !== view) changeView(point.view);
    setSelectedId(point.id);
    setMovingId(options.move ? point.id : undefined);
    setMessage(options.move ? '' : `Ponto ${numberOf(point.id)}: ${placeOf(point)}, ${positionOf(point)}.`);
    reveal.current = point.id;
  }
  const markerOf = (id: string) => [...(stage.current?.querySelectorAll<HTMLElement>('[data-point]') ?? [])].find((marker) => marker.dataset.point === id);
  useEffect(() => {
    const target = reveal.current;
    if (!target) return;
    reveal.current = undefined;
    const marker = markerOf(target);
    if (!marker) return;
    marker.focus({ preventScroll: true });
    const { top, bottom } = marker.getBoundingClientRect(), visible = top > 120 && bottom < window.innerHeight - 120;
    marker.scrollIntoView({ block: visible ? 'nearest' : 'center', inline: 'center' });
  });

  /** Ampliado, o canto da janela já não é o lado do paciente: cada rótulo só fica enquanto o lado dele ocupa o canto. */
  function updateSides() {
    const area = viewport.current;
    if (!area?.scrollWidth) return;
    const middle = area.scrollWidth / 2 - area.scrollLeft, corner = area.clientWidth * 0.34;
    const nextSides = { left: middle >= corner, right: area.clientWidth - middle >= corner };
    setSides((now) => (now.left === nextSides.left && now.right === nextSides.right ? now : nextSides));
  }

  // Ao mudar o zoom, mantém no centro o ponto escolhido ou o que já estava no centro.
  const lastZoom = useRef(zoom);
  useLayoutEffect(() => {
    const area = viewport.current, ratio = zoom / lastZoom.current;
    lastZoom.current = zoom;
    if (!area || ratio === 1) return;
    const marker = selected && markerOf(selected.id);
    const x = marker ? marker.offsetLeft + marker.offsetWidth / 2 : (area.scrollLeft + area.clientWidth / 2) * ratio;
    const y = marker ? marker.offsetTop + marker.offsetHeight / 2 : (area.scrollTop + area.clientHeight / 2) * ratio;
    area.scrollLeft = x - area.clientWidth / 2;
    area.scrollTop = y - area.clientHeight / 2;
    updateSides();
  }, [zoom]);

  // Precisa de ouvinte não passivo: enquanto um ponto está sendo arrastado, o dedo não rola a página.
  useEffect(() => {
    const area = stage.current;
    if (!area) return;
    const stop = (event: TouchEvent) => { if (gesture.current?.active && event.cancelable) event.preventDefault(); };
    area.addEventListener('touchmove', stop, { passive: false });
    return () => area.removeEventListener('touchmove', stop);
  }, [view]);
  useEffect(() => () => clearTimeout(gesture.current?.timer), []);

  function locate(event: { clientX: number; clientY: number }) {
    const { left: x, top: y, width, height } = stage.current!.getBoundingClientRect();
    const at = { x: event.clientX - x, y: event.clientY - y };
    return { at, size: { width, height }, spot: { view, x: toScale(at.x / width), y: toScale(at.y / height) } as Spot };
  }
  function candidates(event: { clientX: number; clientY: number }) {
    const { at, size } = locate(event);
    return pointsNear(current.current, view, at, size, touch.current ? TOUCH_RADIUS : MOUSE_RADIUS);
  }

  function onPointerDown(event: ReactPointerEvent) {
    touch.current = event.pointerType !== 'mouse';
    // Tocar fora do seletor só o fecha.
    ignoreClick.current = !!chooser;
    endGesture();
    if (chooser || !event.isPrimary || event.button !== 0) return;
    const near = candidates(event), area = viewport.current;
    // Com o mouse, arrastar o fundo desloca o desenho ampliado; no toque, a rolagem do navegador já faz isso.
    if (!touch.current && zoom > 1 && area && !near.length) pan.current = { pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, left: area.scrollLeft, top: area.scrollTop };
    if (locked || moving) return;
    const point = near.find(({ id }) => id === selectedId) ?? near[0];
    if (!point) return;
    const started: Gesture = { id: point.id, pointerId: event.pointerId, touch: touch.current, startX: event.clientX, startY: event.clientY, from: point, active: false };
    if (started.touch) started.timer = window.setTimeout(() => {
      started.active = true;
      ignoreClick.current = true;
      setSelectedId(started.id);
      setDrag({ id: started.id, x: started.from.x, y: started.from.y });
      navigator.vibrate?.(10);
    }, HOLD_MS);
    gesture.current = started;
  }
  function onPointerMove(event: ReactPointerEvent) {
    const held = gesture.current, panning = pan.current;
    if (panning?.pointerId === event.pointerId && viewport.current) {
      const dx = event.clientX - panning.startX, dy = event.clientY - panning.startY;
      if (!ignoreClick.current && Math.hypot(dx, dy) < MOUSE_SLOP) return;
      ignoreClick.current = true;
      stage.current?.setPointerCapture?.(event.pointerId);
      viewport.current.scrollLeft = panning.left - dx;
      viewport.current.scrollTop = panning.top - dy;
      return;
    }
    if (!held || held.pointerId !== event.pointerId) return;
    const dx = event.clientX - held.startX, dy = event.clientY - held.startY;
    if (!held.active) {
      if (Math.hypot(dx, dy) < (held.touch ? TOUCH_SLOP : MOUSE_SLOP)) return;
      if (held.touch) return endGesture();
      held.active = true;
      ignoreClick.current = true;
      setSelectedId(held.id);
      stage.current?.setPointerCapture?.(event.pointerId);
    }
    const { width, height } = stage.current!.getBoundingClientRect();
    held.to = { x: toScale(held.from.x / SCALE + dx / width), y: toScale(held.from.y / SCALE + dy / height) };
    setDrag({ id: held.id, ...held.to });
  }
  function onPointerUp(event: ReactPointerEvent) {
    const held = gesture.current;
    pan.current = undefined;
    if (!held || held.pointerId !== event.pointerId) return;
    if (held.active && held.to) moveTo(held.id, held.to);
    endGesture();
  }
  function endGesture() {
    clearTimeout(gesture.current?.timer);
    gesture.current = undefined;
    pan.current = undefined;
    setDrag(undefined);
  }

  function onClick(event: MouseEvent) {
    // Enter e leitores de tela acionam o próprio ponto, sem posição de ponteiro.
    if (event.detail === 0) {
      const id = (event.target as Element).closest<HTMLElement>('[data-point]')?.dataset.point;
      if (id) activate(id);
      return;
    }
    if (ignoreClick.current) { ignoreClick.current = false; return; }
    const { at, spot } = locate(event);
    if (moving) return moveTo(moving.id, spot);
    const near = candidates(event);
    if (near.length > 1) return setChooser({ left: at.x, top: at.y, at: spot, ids: near.map(({ id }) => id) });
    if (!near[0]) return mark(spot);
    setSelectedId(near[0].id);
    setMessage('');
  }
  function activate(id: string) {
    setSelectedId(id);
    if (!locked) setDialog({ kind: 'edit', id });
  }
  function onMarkerKeyDown(event: KeyboardEvent, point: ApplicationPoint) {
    if (event.key === 'Escape' && moving) return setMovingId(undefined);
    if (locked) return;
    if (event.key === 'Delete' || event.key === 'Backspace') { event.preventDefault(); return remove(point.id); }
    const latest = current.current.find(({ id }) => id === point.id);
    const moved = latest && nudge(latest, event.key, event.shiftKey);
    if (!moved) return;
    event.preventDefault();
    setSelectedId(point.id);
    update(point.id, { x: moved.x, y: moved.y }, `Ponto ${numberOf(point.id)}: ${positionOf(moved)}.`, `nudge-${point.id}`);
    event.currentTarget.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  const editing = dialog?.kind === 'edit' ? value.find(({ id }) => id === dialog.id) : undefined;
  const step = (direction: 1 | -1) => setZoom(zooms[Math.min(zooms.length - 1, Math.max(0, zooms.indexOf(zoom) + direction))]!);
  const landmarks = views[view].landmarks;
  const overflows = !!previous && value.length + previous.points.length > APPLICATION_LIMITS.points;

  return (
    <div className="amap amap-editor" data-locked={locked || undefined}>
      <div className="amap-summary" role="group" aria-label="Totais">
        <ApplicationTotals points={value} empty="Nenhum ponto marcado." />
        {!readOnly && (
          // `aria-disabled` em vez de `disabled`: depois de desfazer a última mudança, o foco continua aqui.
          <Button ref={undoButton} type="button" variant="outline" aria-disabled={!history.length || locked} onClick={undo}><Undo2 /> <span>Desfazer</span></Button>
        )}
        {actions}
      </div>

      {previous && previous.points.length > 0 && (
        <div className="amap-previous">
          <div className="amap-previous-head">
            <p><strong>Sessão anterior, {sessionDate(previous.date)}</strong> <span>{pointCount(previous.points.length)}</span></p>
            <Label><Checkbox checked={showPrevious} onCheckedChange={(checked) => setShowPrevious(checked === true)} /> Mostrar no desenho</Label>
            {!readOnly && <Button type="button" variant="outline" disabled={disabled} onClick={() => (value.length ? setDialog({ kind: 'copy' }) : copyPrevious('add'))}><Copy /> Copiar pontos</Button>}
          </div>
          <details>
            <summary>Ver pontos e totais da sessão anterior</summary>
            <ApplicationTotals points={previous.points} />
            <ApplicationPointList points={previous.points} />
          </details>
        </div>
      )}

      <div className="amap-columns">
        <Tabs value={view} onValueChange={(name) => changeView(name as ApplicationView)} className="amap-board">
          <TabsList className="amap-views" aria-label="Desenhos">
            {viewOrder.map((name) => {
              const count = value.filter((point) => point.view === name).length;
              return (
                <TabsTrigger key={name} value={name} className="amap-view-tab" aria-label={`${views[name].label}, ${pointCount(count)}`}>
                  <span className="amap-view-art"><ApplicationDrawing view={name} /></span>
                  <span>{views[name].short}</span>
                  {count > 0 && <span className="amap-view-count">{count}</span>}
                </TabsTrigger>
              );
            })}
          </TabsList>

          <TabsContent value={view} className="amap-panel" tabIndex={-1}>
            <div className="amap-frame">
              {(whole || sides.left) && <p className="amap-edge"><b>{(whole ?? left) === 'direito' ? 'D' : 'E'}</b> Lado {whole ?? left} do paciente</p>}
              {!whole && sides.right && <p className="amap-edge amap-edge--right"><b>{right === 'direito' ? 'D' : 'E'}</b> Lado {right} do paciente</p>}
              <div ref={viewport} className="amap-viewport" data-zoomed={zoom > 1 || undefined} onScroll={updateSides} style={{ '--amap-ratio': box.width / box.height, '--amap-zoom': zoom } as CSSProperties}>
                <div
                  ref={stage} className="amap-stage" data-dragging={!!drag || undefined} data-moving={!!moving || undefined}
                  onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={endGesture} onClick={onClick}
                  onContextMenu={(event) => { if (touch.current) event.preventDefault(); }}
                >
                  <ApplicationDrawing view={view} />
                  {previousHere.map(({ point, number }) => <span key={point.id} className="amap-ghost" aria-hidden="true" style={{ left: `${point.x / 100}%`, top: `${point.y / 100}%` }}>{number}</span>)}
                  {value.map((point, index) => {
                    if (point.view !== view) return null;
                    const at = drag?.id === point.id ? drag : point;
                    return (
                      <button
                        key={point.id} type="button" className="amap-marker" data-point={point.id} data-tone={tone(point.product)} data-selected={point.id === selectedId || undefined} data-dragging={drag?.id === point.id || undefined}
                        style={{ left: `${at.x / 100}%`, top: `${at.y / 100}%` }}
                        aria-label={`Ponto ${index + 1}: ${point.product}, ${amount(point.quantity, point.unit)}. ${placeOf(point)}, ${positionOf(point)}`}
                        aria-description={locked ? undefined : 'Setas movem, Shift com seta move mais, Enter edita, Delete apaga.'}
                        onKeyDown={(event) => onMarkerKeyDown(event, point)} onFocus={(event) => { if (event.currentTarget.matches(':focus-visible')) setSelectedId(point.id); }}
                      >
                        <span className="amap-dot">{index + 1}</span>
                      </button>
                    );
                  })}
                  {chooser && (
                    <Popover open onOpenChange={(open) => !open && setChooser(undefined)}>
                      <PopoverAnchor className="amap-chooser-anchor" style={{ left: chooser.left, top: chooser.top }} />
                      <PopoverContent className="amap-chooser" aria-label="Pontos próximos" side="bottom" sideOffset={14} collisionPadding={12} onClick={(event) => event.stopPropagation()} onPointerDown={(event) => event.stopPropagation()}>
                        <p>Há pontos muito próximos aqui</p>
                        {chooser.ids.map((id) => {
                          const point = value.find((item) => item.id === id);
                          return point && <button key={id} type="button" data-tone={tone(point.product)} onClick={() => { setSelectedId(id); setMessage(''); setChooser(undefined); }}><span className="amap-number">{numberOf(id)}</span> {point.product}, {amount(point.quantity, point.unit)}</button>;
                        })}
                        {!locked && <button type="button" onClick={() => { setChooser(undefined); mark(chooser.at); }}><span className="amap-number amap-number--new"><Plus size={14} /></span> Novo ponto aqui</button>}
                      </PopoverContent>
                    </Popover>
                  )}
                </div>
              </div>
            </div>

            <div className="amap-tools">
              <div className="amap-zoom" role="group" aria-label="Zoom do desenho">
                <Button type="button" variant="outline" size="icon" aria-label="Diminuir zoom" disabled={zoom === zooms[0]} onClick={() => step(-1)}><Minus /></Button>
                <output aria-label="Zoom">{String(zoom).replace('.', ',')}x</output>
                <Button type="button" variant="outline" size="icon" aria-label="Aumentar zoom" disabled={zoom === zooms.at(-1)} onClick={() => step(1)}><Plus /></Button>
              </div>
              {!locked && template && !moving && (
                <div className="amap-next"><p><small>Próximo ponto</small> <strong>{template.product}, {amount(template.quantity, template.unit)}</strong></p><Button type="button" variant="ghost" aria-label="Trocar o próximo ponto" onClick={() => setDialog({ kind: 'next' })}>Trocar</Button></div>
              )}
            </div>

            <div className="amap-bar" data-tone={selected && tone(selected.product)}>
              {moving ? (
                <><p>Toque no novo lugar do ponto {numberOf(moving.id)} ou use as setas.</p><Button type="button" variant="outline" onClick={() => setMovingId(undefined)}>Concluir</Button></>
              ) : selected ? (
                <>
                  <span className="amap-number" aria-hidden="true">{numberOf(selected.id)}</span>
                  <p><strong>{selected.product}, {amount(selected.quantity, selected.unit)}</strong><small>{shortPlaceOf(selected)}{selected.lot && `. Lote ${selected.lot}`}</small></p>
                  {!readOnly && (
                    <div className="amap-actions">
                      <Button type="button" variant="outline" disabled={disabled} onClick={() => show(selected, { move: true })}><Move /> Mover</Button>
                      <Button type="button" variant="outline" disabled={disabled} onClick={() => setDialog({ kind: 'edit', id: selected.id })}><Pencil /> Editar</Button>
                      <Button type="button" variant="outline" disabled={disabled} onClick={() => remove(selected.id)}><Trash2 /> Apagar</Button>
                    </div>
                  )}
                </>
              ) : (
                <p>{message || (locked ? (value.length ? 'Toque em um ponto para ver o que foi aplicado.' : 'Nenhum ponto neste mapa.') : value.length ? <>Toque no desenho para marcar outro ponto. <span className="amap-touch-only">Para mover, segure o ponto e arraste.</span><span className="amap-mouse-only">Para mover, arraste o ponto.</span></> : 'Toque no desenho para marcar o primeiro ponto.')}</p>
              )}
            </div>
            <p role="status" className="sr-only">{message}</p>
          </TabsContent>
        </Tabs>

        <section className="amap-side" aria-label="Pontos marcados">
          <div className="amap-side-head">
            <h3>Pontos</h3>
            {!readOnly && <Button type="button" variant="outline" disabled={disabled} onClick={() => { if (!isFull()) setDialog({ kind: 'create' }); }}><Plus /> Adicionar pela lista</Button>}
          </div>
          {!value.length && <p className="amap-hint">Os pontos marcados aparecem aqui, na mesma numeração do desenho.</p>}
          <ol className="amap-list">
            {value.map((point, index) => (
              <li key={point.id} data-tone={tone(point.product)} data-selected={point.id === selectedId || undefined}>
                <button type="button" className="amap-item" onClick={() => show(point)}>
                  <span className="amap-number">{index + 1}</span>
                  <span>
                    <span className="amap-item-main"><strong>{point.product}</strong> <span className="amap-amount">{amount(point.quantity, point.unit)}</span></span>
                    <small>{shortPlaceOf(point)}{point.lot && `. Lote ${point.lot}`}</small>
                    {point.note && <small className="amap-note">{point.note}</small>}
                  </span>
                </button>
                {!readOnly && (
                  <div className="amap-actions">
                    <Button type="button" variant="ghost" size="icon" disabled={disabled} aria-label={`Mover ponto ${index + 1}`} title="Mover" onClick={() => show(point, { move: true })}><Move /></Button>
                    <Button type="button" variant="ghost" size="icon" disabled={disabled} aria-label={`Editar ponto ${index + 1}`} title="Editar" onClick={() => setDialog({ kind: 'edit', id: point.id })}><Pencil /></Button>
                    <Button type="button" variant="ghost" size="icon" disabled={disabled} aria-label={`Apagar ponto ${index + 1}`} title="Apagar" onClick={() => remove(point.id)}><Trash2 /></Button>
                  </div>
                )}
              </li>
            ))}
          </ol>
        </section>
      </div>

      {dialog?.kind === 'create' && !locked && (
        <PointDialog
          title={value.length ? 'Novo ponto' : 'Primeiro ponto'} submitLabel="Marcar ponto" products={products} onSaveProduct={onSaveProduct} initial={template && { product: template.product, quantity: template.quantity, unit: template.unit }}
          description={dialog.at ? 'Os próximos pontos já vêm com este produto e esta quantidade.' : `${views[view].label}. Depois de marcar, use Mover para ajustar o lugar.`}
          placements={dialog.at ? undefined : landmarks}
          onSubmit={(details, placement) => {
            const landmark = landmarks.find(({ id }) => id === placement);
            const at = dialog.at ?? (landmark && { view, x: landmark.x, y: landmark.y });
            if (at) create(details, at);
          }}
          onClose={() => setDialog(undefined)}
        />
      )}
      {dialog?.kind === 'edit' && editing && !locked && (
        <PointDialog
          key={editing.id} title={`Editar ponto ${numberOf(editing.id)}`} description={`${placeOf(editing)}.`} submitLabel="Salvar ponto" products={products} onSaveProduct={onSaveProduct} initial={editing}
          placements={[{ id: '', label: 'Manter onde está' }, ...views[editing.view].landmarks]}
          onSubmit={(details, placement) => {
            const landmark = views[editing.view].landmarks.find(({ id }) => id === placement);
            const { id, view: drawing, x, y } = editing;
            // Refaz o ponto em vez de mesclar: lote e observação esvaziados precisam sair dele.
            const edited: ApplicationPoint = { id, view: drawing, x: landmark?.x ?? x, y: landmark?.y ?? y, ...details };
            commit(current.current.map((point) => (point.id === id ? edited : point)), `Ponto ${numberOf(editing.id)} alterado: ${details.product}, ${amount(details.quantity, details.unit)}.`);
          }}
          onClose={() => setDialog(undefined)}
        />
      )}
      {dialog?.kind === 'next' && !locked && (
        <PointDialog brief title="Próximo ponto" description="Vale para os pontos que você marcar a partir de agora. Os já marcados não mudam." submitLabel="Usar no próximo" products={products} onSaveProduct={onSaveProduct} initial={template} onSubmit={({ product, quantity, unit }) => setNext({ product, quantity, unit })} onClose={() => setDialog(undefined)} />
      )}
      {dialog?.kind === 'copy' && previous && !locked && (
        <Dialog open onOpenChange={(open) => !open && setDialog(undefined)}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle className="font-[Manrope] text-xl font-bold tracking-tight">Copiar da sessão anterior</DialogTitle>
              <DialogDescription>Este mapa já tem {pointCount(value.length)}. Você pode somar {previous.points.length === 1 ? 'o ponto' : `os ${previous.points.length} pontos`} de {sessionDate(previous.date)} aos atuais ou trocar tudo por eles. Lote e observação não são copiados.{overflows && ` Somando, passaria de ${APPLICATION_LIMITS.points} pontos, o máximo por mapa.`}</DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setDialog(undefined)}>Cancelar</Button>
              <Button type="button" variant="outline" onClick={() => copyPrevious('replace')}>Substituir os atuais</Button>
              <Button type="button" disabled={overflows} onClick={() => copyPrevious('add')}>Somar aos atuais</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
