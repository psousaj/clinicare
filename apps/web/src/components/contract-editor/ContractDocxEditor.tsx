import '@docx-editor.dev/react/styles.css';
import { packagedFonts } from '@docx-editor.dev/fonts';
import ptBR from '@docx-editor.dev/i18n/pt-BR';
import { DocxEditor, useFonts, type DocxEditorRef } from '@docx-editor.dev/react';
import { useMemo, useRef } from 'react';

export type ContractDocxEditorApi = {
  /** Insere `text` no cursor do documento. Devolve `false`, sem lançar, quando não há cursor ou o editor recusa. */
  insert(text: string): boolean;
  /** Serializa o documento atual em DOCX; `null` enquanto o editor não montou. */
  save(): Promise<ArrayBuffer | null>;
  /** Se o documento mudou desde que abriu ou desde o último `save()` confirmado por `markSaved()`. */
  hasUnsavedChanges(): boolean;
  /** Confirma que o DOCX do último `save()` foi gravado: edições feitas depois dele continuam pendentes. */
  markSaved(): void;
};

export type ContractDocxEditorProps = {
  source: ArrayBuffer | 'blank';
  onReady(api: ContractDocxEditorApi): void;
};

// Só as fontes empacotadas (servidas pelo próprio bundle): sem Google Fonts e sem ler fontes do computador.
const packaged = packagedFonts();

// Editor DOCX Eigenpal (Apache-2.0), roda inteiro no navegador. Carregado sob demanda (React.lazy).
export default function ContractDocxEditor({ source, onReady }: ContractDocxEditorProps) {
  const ref = useRef<DocxEditorRef>(null);
  const fonts = useFonts(packaged);
  // Revisão do pacote (monotônica) no último load ou save gravado, e a do `save()` em andamento.
  const savedRevision = useRef<number | null>(null);
  const serializedRevision = useRef<number | null>(null);
  const api = useMemo<ContractDocxEditorApi>(() => {
    const revision = () => ref.current?.getDocumentHandle()?.revision ?? null;
    return {
      insert(text) {
        const editor = ref.current;
        if (!editor) return false;
        try {
          // Sem seleção (documento ainda não clicado, imagem ou células selecionadas) não há onde inserir.
          if (!editor.getEditor()?.getSelectionRange()) return false;
          const result = editor.exec({ type: 'insertText', text });
          if (result.ok) editor.focus();
          return result.ok;
        } catch {
          return false;
        }
      },
      async save() {
        if (!ref.current) return null;
        serializedRevision.current = revision();
        return ref.current.save();
      },
      hasUnsavedChanges() {
        const current = revision();
        return current !== null && savedRevision.current !== null && current !== savedRevision.current;
      },
      markSaved() {
        if (serializedRevision.current !== null) savedRevision.current = serializedRevision.current;
      },
    };
  }, []);

  return (
    <DocxEditor
      ref={ref}
      document={source}
      fonts={fonts}
      localFonts="off"
      i18n={ptBR}
      locale="pt-BR"
      mode="edit"
      colorMode="light"
      title="Modelo do contrato"
      onChange={(change) => {
        // Abrir (ou reabrir) um documento é o novo ponto limpo; edições não trazem `source`.
        if (change.source) savedRevision.current = change.revision;
      }}
      onReady={() => {
        savedRevision.current = ref.current?.getDocumentHandle()?.revision ?? null;
        onReady(api);
      }}
    />
  );
}
