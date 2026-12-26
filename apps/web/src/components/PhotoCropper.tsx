import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Minus, Plus } from 'lucide-react';
import { useEffect, useRef, type KeyboardEvent, type PointerEvent } from 'react';
import { Button } from '@/components/ui/button';
import { clampCrop, cropSide, drawCrop, MAX_ZOOM, type Crop } from '@/lib/imageFile';

const VIEW_PIXELS = 512;
const STEP = 0.05; // fração do recorte por toque de seta
const ZOOM_STEP = 0.1;
const directions = [
  { key: 'ArrowLeft', label: 'Mover para a esquerda', icon: ArrowLeft, x: -1, y: 0 },
  { key: 'ArrowUp', label: 'Mover para cima', icon: ArrowUp, x: 0, y: -1 },
  { key: 'ArrowDown', label: 'Mover para baixo', icon: ArrowDown, x: 0, y: 1 },
  { key: 'ArrowRight', label: 'Mover para a direita', icon: ArrowRight, x: 1, y: 0 },
] as const;

/** Recorte quadrado: arrastar, pinça, setas, + e −. Os botões e o controle de zoom fazem o mesmo sem arrastar. */
export function PhotoCropper({ source, crop, onChange, disabled }: { source: HTMLCanvasElement; crop: Crop; onChange: (update: (crop: Crop) => Crop) => void; disabled?: boolean }) {
  const view = useRef<HTMLCanvasElement>(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  useEffect(() => { if (view.current) drawCrop(view.current, source, crop); }, [source, crop]);

  const zoomTo = (next: (zoom: number) => number) => onChange((current) => clampCrop(source, { ...current, zoom: next(current.zoom) }));
  // Move a imagem, não o quadro: `x`/`y` são frações do lado visível, positivas para a direita e para baixo.
  const move = (x: number, y: number) => onChange((current) => {
    const side = cropSide(source, current.zoom);
    return clampCrop(source, { ...current, x: current.x - x * side, y: current.y - y * side });
  });

  function drag(event: PointerEvent<HTMLDivElement>) {
    const previous = pointers.current.get(event.pointerId);
    if (!previous || disabled) return;
    const now = { x: event.clientX, y: event.clientY };
    const other = [...pointers.current].find(([id]) => id !== event.pointerId)?.[1];
    pointers.current.set(event.pointerId, now);
    if (other) {
      const before = Math.hypot(previous.x - other.x, previous.y - other.y), after = Math.hypot(now.x - other.x, now.y - other.y);
      if (before > 0) zoomTo((zoom) => zoom * after / before);
      return;
    }
    const { width } = event.currentTarget.getBoundingClientRect();
    if (width) move((now.x - previous.x) / width, (now.y - previous.y) / width);
  }
  const release = (event: PointerEvent<HTMLDivElement>) => { pointers.current.delete(event.pointerId); };

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (disabled || event.ctrlKey || event.metaKey || event.altKey) return;
    const direction = directions.find(({ key }) => key === event.key);
    if (direction) move(direction.x * STEP, direction.y * STEP);
    else if (event.key === '+' || event.key === '=') zoomTo((zoom) => zoom + ZOOM_STEP);
    else if (event.key === '-') zoomTo((zoom) => zoom - ZOOM_STEP);
    else return;
    event.preventDefault();
  }

  const percent = (value: number) => `${Math.round(value * 100)}%`;
  return (
    <div className="grid gap-4">
      <div
        role="group"
        tabIndex={0}
        aria-label="Enquadramento da foto"
        aria-describedby="crop-help"
        className="relative mx-auto aspect-square w-full max-w-[280px] cursor-grab touch-none overflow-hidden rounded-lg border border-border bg-muted outline-none select-none focus-visible:ring-[3px] focus-visible:ring-ring active:cursor-grabbing"
        onPointerDown={(event) => { pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY }); event.currentTarget.setPointerCapture?.(event.pointerId); }}
        onPointerMove={drag}
        onPointerUp={release}
        onPointerCancel={release}
        onKeyDown={onKeyDown}
      >
        <canvas ref={view} width={VIEW_PIXELS} height={VIEW_PIXELS} className="block size-full" aria-hidden="true" />
        {/* A foto aparece redonda no sistema: o que fica fora do círculo é esmaecido. */}
        <span aria-hidden="true" className="pointer-events-none absolute inset-0 rounded-full shadow-[0_0_0_200px_color-mix(in_srgb,var(--card)_65%,transparent)] ring-2 ring-card" />
      </div>
      <p id="crop-help" className="m-0 text-center text-xs text-muted-foreground">Arraste a imagem ou use as setas do teclado para enquadrar. Aparece no sistema o que está dentro do círculo.</p>
      <div className="flex items-center gap-2">
        <Button type="button" variant="outline" size="icon" aria-label="Diminuir zoom" disabled={disabled || crop.zoom <= 1} onClick={() => zoomTo((zoom) => zoom - ZOOM_STEP)}><Minus /></Button>
        <input type="range" aria-label="Zoom" aria-valuetext={percent(crop.zoom)} min={1} max={MAX_ZOOM} step={0.01} value={crop.zoom} disabled={disabled} onChange={(event) => { const next = event.target.valueAsNumber; zoomTo(() => next); }} className="h-9 min-w-0 flex-1 accent-primary" />
        <Button type="button" variant="outline" size="icon" aria-label="Aumentar zoom" disabled={disabled || crop.zoom >= MAX_ZOOM} onClick={() => zoomTo((zoom) => zoom + ZOOM_STEP)}><Plus /></Button>
      </div>
      <div className="flex justify-center gap-2">
        {directions.map(({ key, label, icon: Icon, x, y }) => (
          <Button key={key} type="button" variant="outline" size="icon" aria-label={label} disabled={disabled} onClick={() => move(x * STEP, y * STEP)}><Icon /></Button>
        ))}
      </div>
      <p className="sr-only" role="status">Zoom {percent(crop.zoom)}, centro em {percent(crop.x / source.width)} da largura e {percent(crop.y / source.height)} da altura.</p>
    </div>
  );
}
