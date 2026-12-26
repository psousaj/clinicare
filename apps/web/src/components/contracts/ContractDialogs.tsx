import { useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { StatusBadge } from '@/components/StatusBadge';
import { dateAndTime } from '@/lib/format';
import { usePresignContractVersionPdf, useUpdateContract } from '@/lib/queries';
import type { Contract } from '@/lib/schemas';
import { ContractDetailsFields, useContractDetails } from './ContractDetailsFields';
import { DOCX_ACCEPT } from './contract';
import { FilePicker } from './FilePicker';
import { useDocxFile } from './useDocxFile';

type DialogProps = { onClose: () => void; onCloseAutoFocus?: (event: Event) => void };

function ContractDialog({ title, description, busy, onClose, onCloseAutoFocus, children }: DialogProps & { title: string; description: ReactNode; busy?: boolean; children: ReactNode }) {
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <DialogContent className="contract-dialog max-h-[90dvh] overflow-y-auto" onCloseAutoFocus={onCloseAutoFocus}>
        <DialogHeader className="text-left">
          <DialogTitle className="font-[Manrope] text-xl leading-tight font-bold tracking-tight [overflow-wrap:anywhere]">{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {children}
      </DialogContent>
    </Dialog>
  );
}

export function ContractDetailsDialog({ contract, ...dialog }: DialogProps & { contract: Contract }) {
  const update = useUpdateContract();
  const details = useContractDetails(contract);
  return (
    <ContractDialog title="Editar dados" description="O nome e onde este contrato é usado." busy={update.isPending} {...dialog}>
      <form
        ref={details.form} noValidate className="grid min-w-0 gap-5"
        onSubmit={(event) => {
          event.preventDefault();
          const settings = update.isPending ? null : details.validate();
          if (settings) update.mutate({ id: contract.id, settings }, { onSuccess: dialog.onClose });
        }}
      >
        <ContractDetailsFields details={details} />
        <DialogFooter>
          <Button type="button" variant="outline" disabled={update.isPending} onClick={dialog.onClose}>Cancelar</Button>
          <Button type="submit" disabled={update.isPending}>{update.isPending ? 'Salvando…' : 'Salvar dados'}</Button>
        </DialogFooter>
      </form>
    </ContractDialog>
  );
}

/** `discards`: há alterações não salvas no editor, que a importação apaga. O botão diz isso antes de a pessoa confirmar. */
export function ImportContractDialog({ discards, onImport, ...dialog }: DialogProps & { discards: boolean; onImport: (file: File) => Promise<void> }) {
  const docx = useDocxFile();
  const [busy, setBusy] = useState(false);
  async function submit() {
    if (!docx.file || busy) return;
    setBusy(true);
    docx.setError(null);
    try {
      await onImport(docx.file);
      toast.success('Arquivo importado.');
      dialog.onClose();
    } catch (error) {
      docx.setError(`O arquivo não foi importado. ${error instanceof Error ? error.message : ''}`.trim());
      setBusy(false);
    }
  }
  return (
    <ContractDialog title="Importar arquivo do Word" description="O texto do arquivo entra no lugar do texto atual. O que já foi publicado não muda até você publicar de novo." busy={busy} {...dialog}>
      <form className="grid min-w-0 gap-5" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
        <FilePicker label="Arquivo do contrato" accept={DOCX_ACCEPT} hint="Arquivo do Word (.docx)." file={docx.file} error={docx.error} disabled={busy} onChoose={(file) => void docx.choose(file)} onRemove={docx.remove} />
        {discards && <p role="note" className="contract-warning">Há alterações não salvas no editor. Se importar agora, elas se perdem.</p>}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={busy} onClick={dialog.onClose}>Cancelar</Button>
          <Button type="submit" variant={discards ? 'destructive' : 'default'} disabled={!docx.file || docx.checking || busy}>{busy ? 'Importando…' : discards ? 'Descartar alterações e importar' : 'Importar'}</Button>
        </DialogFooter>
      </form>
    </ContractDialog>
  );
}

export function AttachPdfDialog({ contract, version, ...dialog }: DialogProps & { contract: Contract; version: number }) {
  const attach = usePresignContractVersionPdf();
  const [file, setFile] = useState<File | null>(null), [error, setError] = useState<string | null>(null);
  function choose(chosen: File) {
    const problem = !/\.pdf$/i.test(chosen.name) ? 'Este arquivo não serve. Escolha um PDF.' : chosen.size === 0 ? 'Este arquivo está vazio. Escolha outro.' : null;
    setError(problem);
    setFile(problem ? null : chosen);
  }
  return (
    <ContractDialog title={`Anexar PDF à versão ${version}`} description="O PDF fica guardado junto da versão publicada. Depois de anexado, não dá para trocar." busy={attach.isPending} {...dialog}>
      <form className="grid min-w-0 gap-5" onSubmit={(event) => { event.preventDefault(); if (file && !attach.isPending) attach.mutate({ id: contract.id, file }, { onSuccess: dialog.onClose }); }}>
        <FilePicker label="PDF da versão" accept="application/pdf" hint="Um arquivo PDF." file={file} error={error} disabled={attach.isPending} onChoose={choose} onRemove={() => { setFile(null); setError(null); }} />
        <DialogFooter>
          <Button type="button" variant="outline" disabled={attach.isPending} onClick={dialog.onClose}>Cancelar</Button>
          <Button type="submit" disabled={!file || attach.isPending}>{attach.isPending ? 'Anexando…' : 'Anexar PDF'}</Button>
        </DialogFooter>
      </form>
    </ContractDialog>
  );
}

export function ContractVersionsDialog({ contract, ...dialog }: DialogProps & { contract: Contract }) {
  const versions = [...contract.versions].reverse();
  return (
    <ContractDialog title="Histórico de versões" description={contract.title} {...dialog}>
      {versions.length ? (
        <ol className="contract-versions">
          {versions.map(({ version, createdAt, hasRenderedPdf }, index) => (
            <li key={version}>
              <span className="contract-version-number">v{version}</span>
              <span>{createdAt ? `Publicada em ${dateAndTime(createdAt)}` : 'Publicada'}{hasRenderedPdf && <small>Com PDF anexado</small>}</span>
              {index === 0 && <StatusBadge tone="success">Atual</StatusBadge>}
            </li>
          ))}
        </ol>
      ) : <p className="m-0 text-sm">Este contrato ainda não foi publicado. Cada publicação aparece aqui, com a data.</p>}
      <p className="m-0 text-sm text-foreground-quiet">Uma versão publicada não muda mais. Contratos já assinados continuam na versão em que foram assinados.</p>
      <DialogFooter><Button type="button" variant="outline" onClick={dialog.onClose}>Fechar</Button></DialogFooter>
    </ContractDialog>
  );
}
