import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useState, useRef } from 'react';
import { toast } from 'sonner';
import type { ContractDocxEditorApi } from '@/components/contract-editor/ContractDocxEditor';
import { readDocxTemplateXml } from '@/components/contract-editor/docx-text';
import { extractTemplateVariables, unknownVariables } from '@/components/contract-editor/variables';
import { contractDraftDocxQuery, DOCX_TYPE, saveContractDraft } from '@/lib/queries';
import type { Contract } from '@/lib/schemas';
import { sha256Hex } from '@/lib/sha256';

/** `bytes`: o DOCX que o editor gerou e o navegador não leu, guardado para a pessoa baixá-lo. */
export type SaveBlock = { kind: 'unknown'; tags: string[] } | { kind: 'unreadable'; bytes: ArrayBuffer };

/** Baixa pelo navegador um DOCX que já está na memória. */
export function downloadDocx(bytes: ArrayBuffer, title: string) {
  const url = URL.createObjectURL(new Blob([bytes], { type: DOCX_TYPE }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `${title.trim() || 'contrato'}.docx`;
  document.body.append(link);
  link.click();
  link.remove();
  // Libera o object URL depois que o navegador já iniciou o download.
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

/**
 * O documento aberto no editor e tudo o que o grava: salvar o que foi escrito ou importar outro arquivo.
 * `checkVariables` confere as variáveis digitadas antes de salvar. Só com `contracts.generation`: sem ela a API não as valida.
 */
export function useDraftEditor(contract: Contract, { enabled, checkVariables }: { enabled: boolean; checkVariables: boolean }) {
  const client = useQueryClient();
  const [api, setApi] = useState<ContractDocxEditorApi | null>(null);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const running = useRef(false);
  // Salvamento bloqueado antes do envio: variáveis que não existem, ou DOCX que o navegador não leu para conferi-las.
  const [blocked, setBlocked] = useState<SaveBlock | null>(null);
  // `source` é o documento salvo que abriu o editor e `shown`, o que ele exibe agora (o aberto ou o último salvo por ele).
  // `pending` é o salvamento em andamento. Se o salvo no servidor for o exibido ou o pendente, o editor não recarrega
  // (mantém cursor e histórico); qualquer outro hash (arquivo importado) reabre o documento.
  const latest = contract.draftDocxHash ?? null;
  const [source, setSource] = useState(latest), [shown, setShown] = useState(latest);
  const [pending, setPending] = useState<string | null>(null);
  // Força remontar o editor mesmo quando o documento volta a um hash já aberto antes.
  const [generation, setGeneration] = useState(0);
  function reopen(hash: string | null) {
    setSource(hash);
    setShown(hash);
    setGeneration((value) => value + 1);
    setApi(null);
    setDirty(false);
    // Outro documento aberto: o aviso de bloqueio do anterior não vale mais.
    setBlocked(null);
  }
  if (pending !== null && latest === pending) {
    // O servidor confirmou o salvamento deste editor: ele passa a ser o exibido, sem recarregar.
    setShown(pending);
    setPending(null);
  } else if (latest !== shown && latest !== pending) reopen(latest);

  const document = useQuery({ ...contractDraftDocxQuery(contract.id, source), enabled });
  const unsaved = useCallback(() => api?.hasUnsavedChanges() ?? false, [api]);

  /** `true` quando o servidor guardou o que estava no editor. Em qualquer falha, tudo continua nele. */
  async function save(): Promise<boolean> {
    if (!api || running.current) return false;
    running.current = true;
    setSaving(true);
    setBlocked(null);
    try {
      const bytes = await api.save();
      if (!bytes) throw new Error('O editor ainda está abrindo o contrato. Tente de novo em instantes.');
      // As variáveis são lidas das mesmas partes do DOCX que a API valida; um DOCX que o navegador não lê não é enviado.
      if (checkVariables) {
        const xml = await readDocxTemplateXml(bytes);
        const tags = xml === null ? [] : unknownVariables(extractTemplateVariables(xml));
        if (xml === null || tags.length) {
          setBlocked(xml === null ? { kind: 'unreadable', bytes } : { kind: 'unknown', tags });
          return false;
        }
      }
      const file = new Blob([bytes], { type: DOCX_TYPE });
      setPending(await sha256Hex(file));
      await saveContractDraft(client, { id: contract.id, file });
      api.markSaved();
      setDirty(api.hasUnsavedChanges());
      return true;
    } catch (error) {
      setPending(null);
      const message = error instanceof Error ? error.message : 'Não foi possível salvar o contrato.';
      toast.error(message, { id: message });
      return false;
    } finally {
      running.current = false;
      setSaving(false);
    }
  }

  /** Troca o documento pelo arquivo escolhido. Lança o motivo quando não dá certo, e nada muda. */
  async function importFile(file: File) {
    const hash = await sha256Hex(file);
    await saveContractDraft(client, { id: contract.id, file });
    // O mesmo documento que já estava salvo: o servidor não muda de hash, mas o que foi escrito por cima precisa sair.
    if (hash === shown) reopen(hash);
  }

  return {
    document, api, dirty, saving, blocked, save, importFile, unsaved,
    ready: api !== null && document.isSuccess,
    key: `${source ?? 'blank'}:${generation}`,
    onReady: (next: ContractDocxEditorApi) => { setApi(next); setDirty(false); },
    onDirtyChange: setDirty,
  };
}
export type DraftEditor = ReturnType<typeof useDraftEditor>;
