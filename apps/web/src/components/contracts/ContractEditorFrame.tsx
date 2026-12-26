import { Download, RotateCw } from 'lucide-react';
import { Component, lazy, Suspense, useEffect, useId, useRef, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { downloadDocx, type DraftEditor, type SaveBlock } from './useDraftEditor';

// Editor DOCX pesado (Eigenpal): chunk separado, só baixado por quem tem `contracts.editor`.
const ContractDocxEditor = lazy(() => import('@/components/contract-editor/ContractDocxEditor'));

export function ContractEditorFrame({ editor, onSave, onImport }: { editor: DraftEditor; onSave: () => void; onImport: () => void }) {
  const { document } = editor;
  return (
    <section className="contract-editor-frame" aria-label="Texto do contrato">
      {document.isError ? (
        <div role="alert" className="contract-editor-message">
          <p>{document.error.message}</p>
          <p>Em Mais ações, você ainda pode baixar o contrato ou importar outro arquivo.</p>
          <Button type="button" variant="outline" onClick={() => void document.refetch()}><RotateCw aria-hidden="true" /> Tentar de novo</Button>
        </div>
      ) : document.isPending ? (
        <p role="status" className="contract-editor-message">Abrindo o contrato…</p>
      ) : (
        <EditorBoundary>
          <Suspense fallback={<p role="status" className="contract-editor-message">Carregando o editor…</p>}>
            <ContractDocxEditor key={editor.key} source={document.data} onReady={editor.onReady} onDirtyChange={editor.onDirtyChange} onSave={onSave} onOpen={onImport} />
          </Suspense>
        </EditorBoundary>
      )}
    </section>
  );
}

/** Por que o contrato não foi salvo. Recebe o foco a cada bloqueio (cada um é um objeto novo). */
export function SaveBlockNotice({ blocked, title }: { blocked: SaveBlock; title: string }) {
  const id = useId();
  const summary = useRef<HTMLParagraphElement>(null);
  useEffect(() => { summary.current?.focus(); }, [blocked]);
  return (
    <div role="group" aria-labelledby={id} className="contract-alert">
      <p id={id} ref={summary} role="alert" tabIndex={-1}>
        {blocked.kind === 'unreadable'
          ? 'Contrato não salvo: não foi possível conferir o documento. Tente salvar de novo. Se continuar, baixe a sua versão e importe em Mais ações.'
          : `Contrato não salvo: ${blocked.shown.length === 1 ? 'há um campo entre chaves que não funciona' : 'há campos entre chaves que não funcionam'}.`}
      </p>
      {blocked.kind === 'unreadable'
        ? <Button type="button" variant="outline" size="sm" className="pointer-coarse:h-11" onClick={() => downloadDocx(blocked.bytes, title)}><Download aria-hidden="true" /> Baixar minha versão</Button>
        : <>
          <ul aria-label="Campos que não funcionam">{blocked.shown.map((text, index) => <li key={index}><code>{text}</code></li>)}</ul>
          {blocked.hidden > 0 && <p>E mais {blocked.hidden}.</p>}
          <p>Corrija no texto ou apague e escolha uma opção em Variáveis. Depois salve de novo.</p>
        </>}
    </div>
  );
}

// Falha ao baixar o chunk do editor (rede, deploy novo) não derruba a tela do contrato.
class EditorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div role="alert" className="contract-editor-message">
        <p>Não foi possível carregar o editor.</p>
        <Button type="button" variant="outline" onClick={() => window.location.reload()}><RotateCw aria-hidden="true" /> Recarregar página</Button>
      </div>
    );
  }
}
