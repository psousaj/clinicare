import { useQuery } from '@tanstack/react-query';
import { Maximize2, Monitor, Smartphone } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { sitePreviewQuery } from '@/lib/queries';

export type SiteSection = 'opening' | 'photos' | 'services' | 'about' | 'contact';
/** Onde cada parte do editor aparece na página (classes de `apps/api/src/clinic-site/render.ts`). */
const places: Record<SiteSection, string> = { opening: '.fachada', photos: '.fotos, .vitrine', services: '[aria-labelledby="t-procedimentos"]', about: '.sobre', contact: '.contato' };
const devices = { phone: { width: 390, label: 'Celular', icon: Smartphone }, computer: { width: 1280, label: 'Computador', icon: Monitor } } as const;
type Device = keyof typeof devices;

/** O valor depois de `wait` ms parado. */
export function useDebounced<T>(value: T, wait: number) {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setSettled(value), wait);
    return () => window.clearTimeout(timer);
  }, [value, wait]);
  return settled;
}

/** A página pública, no HTML que a API devolve, com o que ainda não foi salvo. `section`: a parte em edição, que fica à vista. */
export function SitePreview({ content, rest, section, enabled }: { content: string; rest: string; section?: SiteSection; enabled: boolean }) {
  const preview = useQuery({ ...sitePreviewQuery(useDebounced(content, 500), rest), enabled });
  const [html, setHtml] = useState('');
  const [device, setDevice] = useState<Device>('phone');
  const [large, setLarge] = useState(false);
  // Se uma prévia falhar, a última continua na tela.
  useEffect(() => { if (preview.data) setHtml(preview.data.html); }, [preview.data]);
  return (
    <section className="site-preview" aria-labelledby="site-previa">
      <div className="site-preview-head">
        <h2 id="site-previa">Prévia</h2>
        <div className="site-devices" role="group" aria-label="Ver como">
          {(Object.keys(devices) as Device[]).map((name) => {
            const { label, icon: Icon } = devices[name];
            return <button key={name} type="button" aria-pressed={device === name} onClick={() => setDevice(name)}><Icon aria-hidden="true" /> {label}</button>;
          })}
        </div>
        <Button type="button" variant="ghost" size="icon" className="site-enlarge" aria-label="Ampliar a prévia" title="Ampliar" disabled={!html} onClick={() => setLarge(true)}><Maximize2 /></Button>
      </div>
      {preview.isError && <p role="alert" className="site-error">A prévia não acompanhou a última mudança. {preview.error.message} <button type="button" className="text-button inline-flex" onClick={() => void preview.refetch()}>Tentar de novo</button></p>}
      {html ? <PreviewFrame html={html} device={device} section={section} /> : !preview.isError && <p role="status" className="site-hint">Montando a prévia…</p>}
      <p className="site-hint">É a página como o visitante vê, já com o que você ainda não salvou. Na prévia, os links não abrem e o formulário não envia.</p>
      {large && (
        <Dialog open onOpenChange={setLarge}>
          {/* O foco começa na janela: dentro da página da prévia, o Esc não chegaria aqui. */}
          <DialogContent className="site-preview-large" tabIndex={-1} onOpenAutoFocus={(event) => { event.preventDefault(); (event.currentTarget as HTMLElement).focus(); }}>
            <DialogHeader>
              <DialogTitle className="font-[Manrope] text-xl font-bold tracking-tight">Prévia no {devices[device].label.toLowerCase()}</DialogTitle>
              <DialogDescription className="sr-only">A página da clínica em tamanho maior.</DialogDescription>
            </DialogHeader>
            <PreviewFrame html={html} device={device} section={section} onEscape={() => setLarge(false)} />
          </DialogContent>
        </Dialog>
      )}
    </section>
  );
}

function PreviewFrame({ html, device, section, onEscape }: { html: string; device: Device; section?: SiteSection; onEscape?: () => void }) {
  const box = useRef<HTMLDivElement>(null), frame = useRef<HTMLIFrameElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const scroll = useRef(0);
  const [shown, setShown] = useState(html);
  // Trocar o HTML recarrega a página: guarda antes onde ela estava.
  useEffect(() => { scroll.current = frame.current?.contentWindow?.scrollY ?? 0; setShown(html); }, [html]);
  const missing = useRef(false);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => { if (entry) setSize({ width: entry.contentRect.width, height: entry.contentRect.height }); });
    observer.observe(box.current!);
    return () => observer.disconnect();
  }, []);

  function reveal(behavior: ScrollBehavior) {
    const page = frame.current?.contentWindow, place = section && page?.document.querySelector(places[section]);
    missing.current = !!section && !place;
    // `scrollIntoView` rolaria também a tela do editor.
    if (page && place) page.scrollTo({ top: section === 'opening' ? 0 : place.getBoundingClientRect().top + page.scrollY - 16, behavior });
  }
  // No celular a prévia fica escondida enquanto se edita: ao aparecer, já mostra a parte que estava em edição.
  const visible = size.width > 0;
  useEffect(() => { if (visible) reveal('instant'); }, [visible]);
  useEffect(() => { reveal(window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth'); }, [section]);
  function loaded() {
    const page = frame.current?.contentWindow;
    if (!page) return;
    // Cada mudança recarrega a página: ela volta para onde estava, ou vai à parte que acabou de surgir.
    if (missing.current) reveal('instant');
    else page.scrollTo({ top: scroll.current, behavior: 'instant' });
    if (onEscape) page.addEventListener('keydown', (event) => { if (event.key === 'Escape') onEscape(); });
  }

  const { width } = devices[device];
  const scale = size.width ? Math.min(1, size.width / width) : 1;
  return (
    <div ref={box} className="site-frame" data-device={device}>
      <iframe
        ref={frame} title="Prévia do site da clínica" sandbox="allow-same-origin" srcDoc={shown} onLoad={loaded}
        style={{ width, height: size.height ? size.height / scale : undefined, transform: `scale(${scale})`, left: Math.max(0, (size.width - width * scale) / 2) }}
      />
    </div>
  );
}
