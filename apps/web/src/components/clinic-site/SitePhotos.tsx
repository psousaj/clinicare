import { ArrowDown, ArrowUp, ImagePlus, Trash2 } from 'lucide-react';
import { useRef, useState } from 'react';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { FormField } from '@/components/FormField';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { ApiError } from '@/lib/api';
import { excess, SITE_LIMITS } from '@/lib/clinicSite';
import { exportSitePhoto, IMAGE_ACCEPT, ImageFileError, openImage } from '@/lib/imageFile';
import { useChangeSitePhotos } from '@/lib/queries';
import type { SitePhoto } from '@/lib/schemas';

const HEIC_HELP = 'está em HEIC, o formato do iPhone, que o site não aceita. Se ela está no iPhone, abra esta tela nele e escolha a foto pela galeria: ela vai em JPG. No computador, abra a foto e exporte como JPG.';
const failureOf = (error: unknown) => error instanceof Error ? error.message : 'Não foi possível preparar a foto.';

/** As fotos não esperam o "Salvar": enviar, ordenar, descrever e remover valem na hora (ADR 0016). */
export function SitePhotos({ photos, published, disabled, onBusy, onReload }: { photos: SitePhoto[]; published: boolean; disabled: boolean; onBusy: (busy: boolean) => void; onReload: () => void }) {
  const change = useChangeSitePhotos();
  const input = useRef<HTMLInputElement>(null), add = useRef<HTMLButtonElement>(null);
  const [progress, setProgress] = useState('');
  const [status, setStatus] = useState('');
  const [failures, setFailures] = useState<string[]>([]);
  const [dialog, setDialog] = useState<{ kind: 'describe' | 'remove'; photo: SitePhoto }>();
  const room = SITE_LIMITS.photos - photos.length;
  const busy = disabled || !!progress || change.isPending;

  async function upload(files: File[]) {
    if (input.current) input.current.value = '';
    if (!files.length) return;
    const problems: string[] = [];
    const chosen = files.slice(0, room);
    if (files.length > room) problems.push(`Cabem ${SITE_LIMITS.photos} fotos no site. ${files.length - room === 1 ? 'Uma ficou' : `${files.length - room} ficaram`} de fora.`);
    setFailures([]);
    setStatus('');
    onBusy(true);
    let sent = 0;
    for (const [index, file] of chosen.entries()) {
      setProgress(chosen.length > 1 ? `Enviando foto ${index + 1} de ${chosen.length}…` : 'Enviando a foto…');
      try {
        await change.mutateAsync({ add: await exportSitePhoto(await openImage(file)) });
        sent += 1;
      } catch (error) {
        problems.push(error instanceof ImageFileError && error.reason === 'heic' ? `${file.name} ${HEIC_HELP}` : `${file.name}: ${failureOf(error)}`);
        // Outra tela pode ter enchido as vagas: a lista diz o que há de fato.
        if (error instanceof ApiError && error.status === 409) onReload();
      }
    }
    setProgress('');
    setFailures(problems);
    if (sent) setStatus(sent === 1 ? 'Foto enviada.' : `${sent} fotos enviadas.`);
    onBusy(false);
  }

  async function move(index: number, step: -1 | 1) {
    const order = photos.map(({ id }) => id), [id] = order.splice(index, 1);
    order.splice(index + step, 0, id!);
    setFailures([]);
    try {
      await change.mutateAsync({ order });
      setStatus(index + step === 0 ? 'Esta agora é a foto de abertura.' : `Foto na posição ${index + step + 1} de ${photos.length}.`);
    } catch (error) {
      const changed = error instanceof ApiError && error.code === 'SITE_PHOTOS_CHANGED';
      if (changed) onReload();
      setFailures([changed ? 'As fotos mudaram em outra tela. A lista foi atualizada; ordene de novo.' : failureOf(error)]);
    }
  }

  return (
    <>
      <p className="site-hint">{published ? <><strong>O site está no ar:</strong> cada mudança nas fotos aparece na hora, sem precisar salvar.</> : 'As fotos ficam guardadas assim que você envia, sem precisar salvar.'} A primeira abre o site e aparece quando o link é enviado no WhatsApp.</p>
      {photos.length > 0 && (
        <ol className="site-photos">
          {photos.map((photo, index) => {
            const name = index ? `Foto ${index + 1}` : 'Foto de abertura';
            return (
              <li key={photo.id}>
                <img src={photo.url} alt="" width={photo.width} height={photo.height} loading="lazy" />
                <div>
                  <strong>{name}</strong>
                  <p>{photo.alt || 'Sem descrição'}</p>
                </div>
                <div className="site-row-actions">
                  <Button type="button" variant="ghost" size="icon" aria-label={`${name}: mover para cima`} aria-disabled={busy || !index} onClick={() => { if (!busy && index) void move(index, -1); }}><ArrowUp /></Button>
                  <Button type="button" variant="ghost" size="icon" aria-label={`${name}: mover para baixo`} aria-disabled={busy || index === photos.length - 1} onClick={() => { if (!busy && index < photos.length - 1) void move(index, 1); }}><ArrowDown /></Button>
                  <Button type="button" variant="outline" size="sm" aria-label={`${name}: ${photo.alt ? 'mudar descrição' : 'descrever'}`} disabled={disabled || !!progress} onClick={() => setDialog({ kind: 'describe', photo })}>{photo.alt ? 'Mudar descrição' : 'Descrever'}</Button>
                  <Button type="button" variant="ghost" size="icon" className="text-destructive" aria-label={`${name}: remover`} disabled={disabled || !!progress} onClick={() => setDialog({ kind: 'remove', photo })}><Trash2 /></Button>
                </div>
              </li>
            );
          })}
        </ol>
      )}
      <input ref={input} type="file" accept={IMAGE_ACCEPT} multiple hidden aria-label="Escolher fotos do site" onChange={(event) => void upload([...event.target.files ?? []])} />
      <div className="site-photo-add">
        <Button ref={add} type="button" variant="outline" aria-disabled={busy || room <= 0} onClick={() => { if (!busy && room > 0) input.current?.click(); }}><ImagePlus /> {photos.length ? 'Enviar mais fotos' : 'Enviar fotos'}</Button>
        <p className="site-hint" role="status">{progress || status || (room > 0 ? `${photos.length} de ${SITE_LIMITS.photos} fotos.` : `As ${SITE_LIMITS.photos} fotos do site já foram usadas. Remova uma para enviar outra.`)}</p>
      </div>
      {failures.length > 0 && <div role="alert" className="site-error">{failures.map((failure) => <p key={failure}>{failure}</p>)}</div>}
      <p className="site-hint">JPG, PNG ou WebP. A foto é reduzida no seu aparelho antes do envio, e a localização fica de fora. Só publique foto de paciente com autorização por escrito.</p>

      {dialog?.kind === 'describe' && <DescribeDialog photo={dialog.photo} published={published} onClose={() => setDialog(undefined)} />}
      {dialog?.kind === 'remove' && (
        <ConfirmDialog
          title="Remover esta foto?" confirmLabel="Remover foto" pendingLabel="Removendo…" destructive pending={change.isPending} onClose={() => setDialog(undefined)}
          onCloseAutoFocus={(event) => { event.preventDefault(); add.current?.focus({ preventScroll: true }); }}
          onConfirm={() => change.mutate({ remove: dialog.photo.id }, {
            onSuccess: () => setStatus('Foto removida.'),
            onError: (error) => { setFailures([failureOf(error)]); if (error instanceof ApiError && error.status === 404) onReload(); },
            onSettled: () => setDialog(undefined),
          })}
        >{published ? 'Ela sai do site na hora. ' : ''}Para usar de novo, será preciso enviar outra vez.</ConfirmDialog>
      )}
    </>
  );
}

function DescribeDialog({ photo, published, onClose }: { photo: SitePhoto; published: boolean; onClose: () => void }) {
  const change = useChangeSitePhotos();
  const [alt, setAlt] = useState(photo.alt);
  const extra = excess(alt, SITE_LIMITS.alt);
  return (
    <Dialog open onOpenChange={(open) => !open && !change.isPending && onClose()}>
      <DialogContent className="site-describe">
        <DialogHeader>
          <DialogTitle className="font-[Manrope] text-xl font-bold tracking-tight">O que aparece na foto?</DialogTitle>
          <DialogDescription>Quem não enxerga ouve este texto no lugar da foto. Uma frase basta.</DialogDescription>
        </DialogHeader>
        <img src={photo.url} alt="" />
        <form className="grid gap-5" noValidate onSubmit={(event) => { event.preventDefault(); event.stopPropagation(); if (!extra && !change.isPending) change.mutate({ id: photo.id, alt }, { onSuccess: onClose }); }}>
          <FormField label="Descrição" name="alt" hint="Exemplo: Recepção da clínica, com poltronas claras e plantas." error={extra ? `Use no máximo ${SITE_LIMITS.alt} caracteres. Há ${extra} a mais.` : undefined}>
            {(control) => <Textarea {...control} value={alt} rows={2} onChange={(event) => setAlt(event.target.value)} />}
          </FormField>
          {change.isError && <p role="alert" className="site-error">A descrição não foi salva. {change.error.message}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={change.isPending} onClick={onClose}>Voltar</Button>
            <Button type="submit" disabled={change.isPending}>{change.isPending ? 'Salvando…' : published ? 'Salvar no site' : 'Salvar descrição'}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
