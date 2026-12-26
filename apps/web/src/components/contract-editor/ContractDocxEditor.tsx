import '@docx-editor.dev/react/styles.css';
import { packagedFonts } from '@docx-editor.dev/fonts';
import ptBR from '@docx-editor.dev/i18n/pt-BR';
import { DocxEditor, useFonts, type DocxEditorRef } from '@docx-editor.dev/react';
import { useMemo, useRef, useState } from 'react';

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
  /** A cada mudança no documento: se há algo ainda não salvo. */
  onDirtyChange(dirty: boolean): void;
  /** Arquivo › Salvar e Arquivo › Abrir do próprio editor: seguem o caminho da página, com as mesmas conferências. */
  onSave(): void;
  onOpen(): void;
};

// Só as fontes empacotadas (servidas pelo próprio bundle): sem Google Fonts e sem ler fontes do computador.
const packaged = packagedFonts();
// Sem Exportar e Imprimir, que dependem de conversores que não temos: quem gera o PDF é a publicação.
const fileMenu = (
  <DocxEditor.Menu.File>
    <DocxEditor.Menu.Open />
    <DocxEditor.Menu.Save />
    <DocxEditor.Menu.Separator />
    <DocxEditor.Menu.PageSetup />
  </DocxEditor.Menu.File>
);
// No celular a régua só tira espaço da folha.
const showRulers = () => !window.matchMedia('(max-width: 700px)').matches;

// Editor DOCX Eigenpal (Apache-2.0), roda inteiro no navegador. Carregado sob demanda (React.lazy).
export default function ContractDocxEditor({ source, onReady, onDirtyChange, onSave, onOpen }: ContractDocxEditorProps) {
  const ref = useRef<DocxEditorRef>(null);
  const fonts = useFonts(packaged);
  const [rulers] = useState(showRulers);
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
      rulers={rulers}
      menu={{ reportIssue: false, onSave, onOpen, children: fileMenu }}
      onChange={(change) => {
        // Abrir (ou reabrir) um documento é o novo ponto limpo; edições não trazem `source`.
        if (change.source) savedRevision.current = change.revision;
        onDirtyChange(savedRevision.current !== null && change.revision !== savedRevision.current);
      }}
      onReady={() => {
        savedRevision.current = ref.current?.getDocumentHandle()?.revision ?? null;
        onReady(api);
      }}
    />
  );
}
