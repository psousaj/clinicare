// Núcleo compartilhado da cerimônia de assinatura (paciente + representante).
// DocumentViewer: scroll contínuo, páginas empilhadas sobre fundo cinza,
// sem abas; o progresso alimenta o checklist e o stepper.
import { useRef } from 'react';
import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist';
import type { PDFDocumentProxy } from 'pdfjs-dist';

if (typeof window !== 'undefined') {
  GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.mjs', import.meta.url).toString();
}

export type PageGeometry = { width: number; height: number };

export function usePdfDocument(url: string | null) {
  const pdfRef = useRef<PDFDocumentProxy | null>(null);
  const pageCanvasRefs = useRef<Array<HTMLCanvasElement | null>>([]);
  const pageWrapperRefs = useRef<Array<HTMLDivElement | null>>([]);
  const viewerScrollRef = useRef<HTMLDivElement>(null);
  const viewerEndRef = useRef<HTMLDivElement>(null);

  return { pdfRef, pageCanvasRefs, pageWrapperRefs, viewerScrollRef, viewerEndRef };
}

export function DocumentViewer({
  pdfUrl,
  pageCount,
  pageGeometries,
  pageCanvasRefs,
  pageWrapperRefs,
  viewerScrollRef,
  viewerEndRef,
  currentPage,
  progress,
  readLabel,
  hint,
  pdfError,
  downloadUrl,
}: {
  pdfUrl: string | null;
  pageCount: number;
  pageGeometries: PageGeometry[];
  pageCanvasRefs: React.MutableRefObject<Array<HTMLCanvasElement | null>>;
  pageWrapperRefs: React.MutableRefObject<Array<HTMLDivElement | null>>;
  viewerScrollRef: React.RefObject<HTMLDivElement | null>;
  viewerEndRef: React.RefObject<HTMLDivElement | null>;
  currentPage: number;
  progress: number;
  readLabel: string;
  hint: string | null;
  pdfError: string | null;
  downloadUrl?: string | null;
}) {
  return (
    <div className="min-h-0 overflow-hidden rounded-2xl border border-border bg-card shadow-[0_1px_2px_rgba(20,40,30,0.04),0_16px_40px_-24px_rgba(20,40,30,0.25)]">
      <div className="flex items-center gap-3 border-b border-border px-4 py-3 sm:px-5">
        <span className="flex-none whitespace-nowrap text-sm font-semibold tabular-nums text-foreground" role="status">
          Página {Math.min(currentPage + 1, Math.max(pageCount, 1))} de {pageCount || '…'}
        </span>
        <span
          className="h-1.5 min-w-12 flex-1 overflow-hidden rounded-full bg-muted"
          role="progressbar"
          aria-valuenow={Math.round(progress * 100)}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-label="Progresso de leitura"
        >
          <span
            className="block h-full rounded-full bg-primary transition-[width] duration-300 ease-out"
            style={{ width: `${Math.round(progress * 100)}%` }}
          />
        </span>
        {downloadUrl && (
          <a
            className="-mr-2 inline-flex h-10 flex-none items-center gap-1.5 rounded-lg px-3 text-sm font-semibold text-primary no-underline transition-colors duration-150 hover:bg-accent hover:text-accent-foreground"
            href={downloadUrl}
            download
          >
            Baixar PDF
          </a>
        )}
      </div>
      <div ref={viewerScrollRef} className="min-h-0 bg-muted px-3 py-4 sm:px-8 sm:py-6">
        <div className="mx-auto grid max-w-[720px] gap-4">
          {pdfError && (
            <p className="m-0 rounded-xl bg-card p-3 text-sm text-destructive" role="alert">
              {pdfError}
            </p>
          )}
          {pageCount === 0 && !pdfError && <div className="aspect-[1/1.414] animate-pulse rounded-md bg-paper/70" aria-hidden="true" />}
          {Array.from({ length: pageCount }, (_, index) => (
            <div
              key={index}
              ref={(el) => {
                pageWrapperRefs.current[index] = el;
              }}
              data-page-index={index}
              className="overflow-hidden rounded-md paper shadow-[0_0_0_1px_rgba(20,40,30,0.05),0_2px_8px_-2px_rgba(20,40,30,0.12)]"
            >
              <canvas
                ref={(el) => {
                  pageCanvasRefs.current[index] = el;
                }}
                className="block h-auto w-full"
                aria-label={`Página ${index + 1} de ${pageCount} do contrato`}
              />
            </div>
          ))}
          {pageGeometries.length > 0 && <span ref={viewerEndRef} aria-hidden="true" />}
        </div>
      </div>
      <div className="flex flex-col gap-1 border-t border-border px-4 py-4 sm:px-5">
        <p className={`m-0 text-sm ${hint ? 'font-semibold text-warning' : 'text-foreground-quiet'}`} role="status">
          {hint ?? readLabel}
        </p>
        {pdfUrl && <p className="m-0 text-xs text-muted-foreground">Posição automática: sua assinatura entra no rodapé da última página.</p>}
      </div>
    </div>
  );
}

// Renderiza todas as páginas uma vez que as geometrias são conhecidas.
export async function renderAllPages(
  pdf: PDFDocumentProxy | null,
  geometries: PageGeometry[],
  canvases: Array<HTMLCanvasElement | null>,
  onError: () => void,
): Promise<void> {
  if (!pdf || geometries.length === 0) return;
  for (let index = 0; index < geometries.length; index += 1) {
    const canvas = canvases[index];
    if (!canvas) continue;
    try {
      const pdfPage = await pdf.getPage(index + 1);
      const viewport = pdfPage.getViewport({ scale: 1.2 });
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      await pdfPage.render({ canvas, viewport }).promise;
    } catch {
      onError();
    }
  }
}

export { getDocument };
