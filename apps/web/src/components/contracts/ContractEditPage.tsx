import './contracts.css';
import { useMutation } from '@tanstack/react-query';
import { Link, useBlocker, useLocation } from '@tanstack/react-router';
import { ArrowLeft, Download, Ellipsis, FileUp, History, Paperclip, Pencil } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { StandardPlanNotice } from '@/components/StandardPlanNotice';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { useEntitlements } from '@/lib/entitlements';
import { fetchContractDraftUrl, usePublishContractDraft } from '@/lib/queries';
import type { Contract } from '@/lib/schemas';
import { AttachPdfDialog, ContractDetailsDialog, ContractVersionsDialog, ImportContractDialog } from './ContractDialogs';
import { ContractEditorFrame, SaveBlockNotice } from './ContractEditorFrame';
import { ContractVariables } from './ContractVariables';
import { publication, useContractScope } from './contract';
import type { ImportFailure } from './NewContractForm';
import { downloadDocx, useDraftEditor } from './useDraftEditor';

type DialogName = 'details' | 'import' | 'pdf' | 'versions';

/** A tela do contrato é o editor. Sem `contracts.editor`, o texto é feito no Word e a tela importa, baixa e lista as variáveis. */
export function ContractEditPage({ contract }: { contract: Contract }) {
  const entitlements = useEntitlements();
  const canEdit = entitlements.has('contracts.editor'), canPublish = entitlements.has('contracts.generation'), canImport = entitlements.has('contracts.docx_import');
  const editor = useDraftEditor(contract, { enabled: canEdit, checkVariables: canPublish });
  const publishDraft = usePublishContractDraft();
  const [publishing, setPublishing] = useState(false);
  const [dialog, setDialog] = useState<DialogName | null>(null);
  const importFailure = useLocation({ select: (location) => location.state.contractImportFailure });
  const more = useRef<HTMLButtonElement>(null);
  const current = contract.versions.at(-1), saved = !!contract.draftDocxHash;
  const busy = editor.saving || publishing;
  const leave = useLeaveGuard(canEdit, editor.unsaved);

  const download = useMutation({
    // Com alterações na tela, baixa o que está nela; sem, o que está guardado.
    mutationFn: async () => {
      if (editor.unsaved()) {
        const bytes = await editor.api!.save();
        if (bytes) return downloadDocx(bytes, contract.title);
      }
      window.location.assign(await fetchContractDraftUrl(contract.id));
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : 'Não foi possível baixar o contrato.'),
  });

  /** Nada escrito nem importado: não há o que salvar ou publicar. */
  function blank() {
    if (saved || editor.unsaved()) return false;
    toast.info(canEdit ? 'O contrato ainda está em branco. Escreva o texto ou importe um arquivo.' : 'Importe o arquivo do contrato antes de publicar.');
    return true;
  }
  async function save() {
    if (busy || blank()) return;
    if (!editor.unsaved()) toast.info('Não há alterações para salvar.');
    else if (await editor.save()) toast.success('Contrato salvo.');
  }
  async function publish() {
    if (busy || blank()) return;
    setPublishing(true);
    try {
      if (editor.unsaved() && !(await editor.save())) return;
      const before = current?.version;
      const { version } = await publishDraft.mutateAsync(contract.id);
      if (version === before) toast.info(`Nada mudou desde a versão ${version}. Ela continua valendo.`);
      else toast.success(`Versão ${version} publicada.`, { description: 'Contratos ainda sem nenhuma assinatura passam a usar esta versão.' });
    } catch { /* o hook já mostrou o motivo; o contrato continua salvo */ } finally {
      setPublishing(false);
    }
  }
  const closeDialog = { onClose: () => setDialog(null), onCloseAutoFocus: (event: Event) => { event.preventDefault(); more.current?.focus(); } };

  if (entitlements.isPending) return <p role="status" className="text-sm text-muted-foreground">Carregando o contrato…</p>;
  return (
    <div className="contract-page">
      <header className="contract-header">
        <div className="contract-identity">
          <Link to="/contratos" className="text-button contract-back"><ArrowLeft size={14} aria-hidden="true" /> Contratos</Link>
          <h1>{contract.title}</h1>
          <ContractStatus contract={contract} dirty={editor.dirty} working={publishing && !editor.saving ? 'Publicando…' : editor.saving ? 'Salvando…' : null} />
        </div>
        <div className="contract-actions">
          <Button type="button" variant="ghost" className="contract-edit-details bg-transparent" onClick={() => setDialog('details')}><Pencil aria-hidden="true" /> Editar dados</Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild><Button ref={more} type="button" variant="outline" size="icon" aria-label="Mais ações"><Ellipsis aria-hidden="true" /></Button></DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {canImport && <DropdownMenuItem disabled={busy} onSelect={() => setDialog('import')}><FileUp aria-hidden="true" /> Importar arquivo do Word</DropdownMenuItem>}
              <DropdownMenuItem disabled={busy || download.isPending || !(saved || editor.dirty)} onSelect={() => download.mutate()}><Download aria-hidden="true" /> Baixar em Word</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setDialog('versions')}><History aria-hidden="true" /> Histórico de versões</DropdownMenuItem>
              {canPublish && current && !current.hasRenderedPdf && <DropdownMenuItem onSelect={() => setDialog('pdf')}><Paperclip aria-hidden="true" /> Anexar PDF à versão {current.version}</DropdownMenuItem>}
            </DropdownMenuContent>
          </DropdownMenu>
          {canEdit && <Button type="button" variant={canPublish ? 'outline' : 'default'} disabled={!editor.ready || busy} onClick={() => void save()}>{editor.saving && !publishing ? 'Salvando…' : 'Salvar'}</Button>}
          {canPublish && <Button type="button" disabled={busy || (canEdit && !editor.ready && !editor.document.isError)} onClick={() => void publish()}>{publishing ? 'Publicando…' : 'Publicar'}</Button>}
        </div>
      </header>

      {importFailure && !saved && <ImportFailureNotice failure={importFailure} onRetry={() => setDialog('import')} />}
      {editor.blocked && <SaveBlockNotice blocked={editor.blocked} title={contract.title} />}
      {!canEdit ? <StandardPlanNotice feature={canPublish ? 'contracts.editor' : ['contracts.editor', 'contracts.generation']} upsell={canPublish ? 'Com o Standard ou o Pró, você escreve o contrato aqui mesmo, sem abrir o Word.' : 'Com o Standard ou o Pró, você escreve o contrato aqui mesmo, publica e gera o documento de cada paciente.'} />
        : !canPublish && <StandardPlanNotice feature="contracts.generation" upsell="Publicar e gerar o contrato de cada paciente está disponível no Standard." />}

      <div className="contract-workspace">
        {canEdit
          ? <ContractEditorFrame editor={editor} onSave={() => void save()} onImport={() => { if (canImport && !busy) setDialog('import'); }} />
          : <ContractFileCard saved={saved} canImport={canImport} downloading={download.isPending} onImport={() => setDialog('import')} onDownload={() => download.mutate()} />}
        <ContractVariables onInsert={canEdit ? (text) => editor.api?.insert(text) ?? false : undefined} disabled={canEdit && !editor.ready} />
      </div>

      {dialog === 'details' && <ContractDetailsDialog contract={contract} onClose={closeDialog.onClose} />}
      {dialog === 'import' && <ImportContractDialog discards={editor.unsaved()} onImport={editor.importFile} {...closeDialog} />}
      {dialog === 'versions' && <ContractVersionsDialog contract={contract} {...closeDialog} />}
      {dialog === 'pdf' && current && <AttachPdfDialog contract={contract} version={current.version} {...closeDialog} />}
      {leave.status === 'blocked' && (
        <Dialog open onOpenChange={(open) => { if (!open) leave.reset(); }}>
          <DialogContent className="contract-dialog">
            <DialogHeader className="text-left">
              <DialogTitle className="font-[Manrope] text-xl font-bold tracking-tight">Sair sem salvar o contrato?</DialogTitle>
              <DialogDescription>O que você mudou ainda não foi salvo e se perde se você sair.</DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={leave.reset}>Continuar aqui</Button>
              <Button type="button" variant="outline" className="text-destructive" disabled={busy} onClick={leave.proceed}>Sair sem salvar</Button>
              <Button type="button" disabled={busy} onClick={async () => { if (await editor.save()) leave.proceed(); else leave.reset(); }}>{editor.saving ? 'Salvando…' : 'Salvar e sair'}</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}

/** Com edições não salvas, o navegador avisa ao recarregar ou fechar a aba, e a tela pergunta antes de seguir um link do app. */
function useLeaveGuard(enabled: boolean, unsaved: () => boolean) {
  useEffect(() => {
    if (!enabled) return;
    const handler = (event: BeforeUnloadEvent) => { if (unsaved()) event.preventDefault(); };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [enabled, unsaved]);
  // Mudar só a busca ou o hash mantém esta página e o editor montados, então não pergunta. O `beforeunload` já é o de cima.
  return useBlocker({ shouldBlockFn: ({ current, next }) => current.pathname !== next.pathname && unsaved(), enableBeforeUnload: false, disabled: !enabled, withResolver: true });
}

function ContractStatus({ contract, dirty, working }: { contract: Contract; dirty: boolean; working: string | null }) {
  const scope = useContractScope()(contract), { label, pending } = publication(contract);
  const change = working ?? (dirty ? 'Alterações não salvas' : pending ? 'Há mudanças ainda não publicadas' : '');
  return (
    <p className="contract-status">
      <span>{scope}</span><span>{label}</span>
      <span role="status" data-attention={!working || undefined}>{change}</span>
    </p>
  );
}

/** Chega aqui quem acabou de criar o contrato: o aviso recebe o foco para ser lido primeiro. */
function ImportFailureNotice({ failure, onRetry }: { failure: ImportFailure; onRetry: () => void }) {
  const notice = useRef<HTMLParagraphElement>(null);
  useEffect(() => { notice.current?.focus(); }, []);
  return (
    <div className="contract-alert">
      <p ref={notice} role="alert" tabIndex={-1}>O contrato foi criado, mas o arquivo “{failure.fileName}” não foi importado.</p>
      <p>{failure.reason} Você não precisa criar outro contrato: importe o arquivo de novo aqui.</p>
      <Button type="button" variant="outline" size="sm" className="pointer-coarse:h-11" onClick={onRetry}><FileUp aria-hidden="true" /> Importar arquivo</Button>
    </div>
  );
}

function ContractFileCard({ saved, canImport, downloading, onImport, onDownload }: { saved: boolean; canImport: boolean; downloading: boolean; onImport: () => void; onDownload: () => void }) {
  return (
    <section className="panel contract-file" aria-labelledby="contract-file-title">
      <h2 id="contract-file-title">Arquivo do contrato</h2>
      <p>{saved ? 'O arquivo está guardado aqui. Para mudar o texto, baixe, edite no Word e importe de novo.' : 'Escreva o contrato no Word e importe o arquivo aqui.'}</p>
      <div>
        {canImport && <Button type="button" variant={saved ? 'outline' : 'default'} className="pointer-coarse:h-11" onClick={onImport}><FileUp aria-hidden="true" /> {saved ? 'Importar outro arquivo' : 'Importar arquivo'}</Button>}
        {saved && <Button type="button" variant="outline" className="pointer-coarse:h-11" disabled={downloading} onClick={onDownload}><Download aria-hidden="true" /> {downloading ? 'Preparando…' : 'Baixar em Word'}</Button>}
      </div>
    </section>
  );
}
