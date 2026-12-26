import '@docx-editor.dev/react/styles.css';
import './editor-dark.css';
import { packagedFonts } from '@docx-editor.dev/fonts';
import ptBR from '@docx-editor.dev/i18n/pt-BR';
import { DocxEditor, useFonts, type DocxEditorRef } from '@docx-editor.dev/react';
import { useMemo, useRef, useState, type SyntheticEvent } from 'react';
import { useTheme } from '@/lib/theme';

export type ContractDocxEditorApi = {
  /** Insere `text` no cursor do documento. Devolve `false`, sem lançar, quando a pessoa ainda não escolheu o ponto ou o editor recusa. */
  insert(text: string): boolean;
  /** O texto do documento, com cabeçalhos, rodapés e notas. */
  text(): string;
  /** Avisa a cada mudança no documento, até chamar a função devolvida. */
  onChange(listener: () => void): () => void;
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
  const theme = useTheme();
  const [rulers] = useState(showRulers);
  // Revisão do pacote (monotônica) no último load ou save gravado, e a do `save()` em andamento.
  const savedRevision = useRef<number | null>(null);
  const serializedRevision = useRef<number | null>(null);
  // O editor abre com o cursor no começo do texto, sem ninguém ter escolhido esse ponto: só vale depois de um clique ou tecla.
  const placed = useRef(false);
  const place = (event: SyntheticEvent) => { if ((event.target as Element).closest('[role="textbox"]')) placed.current = true; };
  const api = useMemo<ContractDocxEditorApi>(() => {
    const revision = () => ref.current?.getDocumentHandle()?.revision ?? null;
    return {
      insert(text) {
        const editor = ref.current;
        if (!editor || !placed.current) return false;
        try {
          // Sem seleção de texto (imagem ou células selecionadas) não há onde inserir.
          if (!editor.getEditor()?.getSelectionRange()) return false;
          const result = editor.exec({ type: 'insertText', text });
          if (result.ok) editor.focus();
          return result.ok;
        } catch {
          return false;
        }
      },
      text: () => ref.current?.getEditor()?.getParagraphs().map((paragraph) => paragraph.acceptedText).join('\n') ?? '',
      onChange: (listener) => ref.current?.getEditor()?.on('change', listener) ?? (() => {}),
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
    <div className="contract-editor-surface" onClickCapture={place} onKeyDownCapture={place}>
      <DocxEditor
        ref={ref}
        document={source}
        fonts={fonts}
        localFonts="off"
        i18n={ptBR}
        locale="pt-BR"
        mode="edit"
        colorMode={theme}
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
    </div>
  );
}
