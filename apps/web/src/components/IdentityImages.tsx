import { ImagePlus } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ClinicLogo } from '@/components/ClinicLogo';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { PhotoCropper } from '@/components/PhotoCropper';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { UserAvatar } from '@/components/UserAvatar';
import { centeredCrop, exportLogo, exportPhoto, IMAGE_ACCEPT, openImage } from '@/lib/imageFile';
import { usePermissions } from '@/lib/permissions';
import { useClinicLogo, useOwnPhoto } from '@/lib/queries';

// Configurações > Clínica e conta: a logo é de quem gerencia; a foto, de cada pessoa.
export function IdentityImages() {
  const { account, can } = usePermissions();
  const photo = useOwnPhoto(), logo = useClinicLogo();
  if (!account.data) return null;
  const { user, tenant } = account.data;
  const canManageClinic = can('clinic.manage');
  return (
    <section className="panel grid gap-4" aria-label={canManageClinic ? 'Logo e foto' : 'Sua foto'}>
      <div className="panel-header">
        <div>
          <div className="section-kicker">{canManageClinic ? 'LOGO E FOTO' : 'SUA FOTO'}</div>
          <h2>{canManageClinic ? 'A imagem da clínica e a sua' : 'Como a equipe reconhece você'}</h2>
        </div>
      </div>
      {canManageClinic && (
        <ImageRow
          title="Logo da clínica" hint="Aparece no menu de toda a equipe e na página de convite. PNG com fundo transparente funciona melhor." noun="logo" current={tenant.logoUrl} mutation={logo}
          preview={<ClinicLogo name={tenant.name} src={tenant.logoUrl} className="settings-logo" />}
          removal="A logo sai do menu de toda a equipe e das páginas públicas da clínica. No lugar dela voltam as iniciais."
          editor={(props) => <LogoDialog {...props} clinicName={tenant.name} />}
        />
      )}
      <div className={canManageClinic ? 'border-t border-border pt-4' : undefined}>
        <ImageRow
          title="Sua foto" hint="Só a equipe da clínica vê, no menu, na lista da equipe e na escolha de quem atende." noun="foto" current={user.photoUrl} mutation={photo}
          preview={<UserAvatar name={user.name} src={user.photoUrl} className="[--avatar-size:56px]" />}
          removal="No lugar da foto voltam as suas iniciais. Você pode enviar outra quando quiser."
          editor={(props) => <PhotoDialog {...props} />}
        />
      </div>
      <p className="m-0 text-xs text-muted-foreground">PNG, JPEG ou WebP. A imagem é preparada no seu aparelho e o arquivo original não é enviado: localização e dados da câmera ficam de fora.</p>
    </section>
  );
}

type ImageMutation = ReturnType<typeof useOwnPhoto>;
/** `failure`: o motivo da última recusa, que continua no diálogo depois que o toast some. */
type EditorProps = { source: HTMLCanvasElement; saving: boolean; failure?: string; onSave: (image: Blob) => void; onClose: () => void; onCloseAutoFocus: (event: Event) => void };

function ImageRow({ title, hint, noun, current, mutation, preview, removal, editor }: { title: string; hint: string; noun: 'logo' | 'foto'; current: string | null | undefined; mutation: ImageMutation; preview: ReactNode; removal: string; editor: (props: EditorProps) => ReactNode }) {
  const input = useRef<HTMLInputElement>(null), choose = useRef<HTMLButtonElement>(null), remove = useRef<HTMLButtonElement>(null);
  const [source, setSource] = useState<HTMLCanvasElement | null>(null);
  const [opening, setOpening] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // O botão de enviar fica desabilitado enquanto o arquivo abre, e o de remover some com a imagem: o foco volta por aqui.
  const focusChoose = (event: Event) => { event.preventDefault(); choose.current?.focus(); };

  async function open(file: File | undefined) {
    // Limpa o campo: escolher o mesmo arquivo de novo precisa disparar outra vez.
    if (input.current) input.current.value = '';
    if (!file) return;
    setError(null);
    mutation.reset();
    setOpening(true);
    try {
      setSource(await openImage(file));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Não foi possível abrir a imagem.');
    } finally {
      setOpening(false);
    }
  }

  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center gap-4">
        {preview}
        <div className="min-w-[200px] flex-1">
          <h3 className="m-0 text-sm font-semibold">{title}</h3>
          <p className="m-0 mt-1 text-xs text-muted-foreground">{hint}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <input ref={input} type="file" accept={IMAGE_ACCEPT} hidden aria-label={`Selecionar ${noun}`} onChange={(event) => void open(event.target.files?.[0])} />
          <Button ref={choose} type="button" variant="outline" disabled={opening || mutation.isPending} onClick={() => input.current?.click()}><ImagePlus /> {opening ? 'Abrindo imagem…' : `${current ? 'Trocar' : 'Enviar'} ${noun}`}</Button>
          {current && <Button ref={remove} type="button" variant="ghost" className="text-destructive" disabled={opening || mutation.isPending} onClick={() => setRemoving(true)}>Remover {noun}</Button>}
        </div>
      </div>
      {error && <p role="alert" className="m-0 text-sm text-destructive">{error}</p>}
      {source && editor({ source, saving: mutation.isPending, failure: mutation.error?.message, onSave: (image) => mutation.mutate(image, { onSuccess: () => setSource(null) }), onClose: () => setSource(null), onCloseAutoFocus: focusChoose })}
      {removing && (
        <ConfirmDialog
          title={`Remover a ${noun}?`} confirmLabel={`Remover ${noun}`} pendingLabel="Removendo…" destructive pending={mutation.isPending} onClose={() => setRemoving(false)}
          onConfirm={() => mutation.mutate(null, { onSuccess: () => setRemoving(false) })}
          onCloseAutoFocus={(event) => { if (!remove.current) focusChoose(event); }}
        >{removal}</ConfirmDialog>
      )}
    </div>
  );
}

/** Moldura dos dois editores: prepara o arquivo final só ao salvar, e o diálogo fica aberto se o envio falhar. */
function EditorDialog({ title, description, saveLabel, saving, failure, prepare, onSave, onClose, onCloseAutoFocus, children }: { title: string; description: string; saveLabel: string; prepare: () => Promise<Blob>; children: ReactNode } & Omit<EditorProps, 'source'>) {
  const [preparing, setPreparing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const busy = preparing || saving;
  async function save() {
    setPreparing(true);
    setError(null);
    try {
      onSave(await prepare());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Não foi possível preparar a imagem.');
    } finally {
      setPreparing(false);
    }
  }
  return (
    <Dialog open onOpenChange={(next) => !next && !busy && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto" onCloseAutoFocus={onCloseAutoFocus}>
        <DialogHeader>
          <DialogTitle className="font-[Manrope] text-xl font-bold tracking-tight">{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {children}
        {failure && !busy && <p className="m-0 text-sm text-destructive">{failure}</p>}
        {error && <p role="alert" className="m-0 text-sm text-destructive">{error}</p>}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={busy} onClick={onClose}>Voltar</Button>
          <Button type="button" disabled={busy} onClick={() => { void save(); }}>{busy ? 'Salvando…' : saveLabel}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function PhotoDialog({ source, ...dialog }: EditorProps) {
  const [crop, setCrop] = useState(() => centeredCrop(source));
  return (
    <EditorDialog title="Enquadrar sua foto" description="Escolha a parte da imagem que vai aparecer." saveLabel="Salvar foto" prepare={() => exportPhoto(source, crop)} {...dialog}>
      <PhotoCropper source={source} crop={crop} onChange={setCrop} disabled={dialog.saving} />
    </EditorDialog>
  );
}

function LogoDialog({ source, clinicName, ...dialog }: EditorProps & { clinicName: string }) {
  // A prévia é o próprio arquivo que será enviado.
  const [ready, setReady] = useState<{ image: Blob; url: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let url: string | null = null, cancelled = false;
    exportLogo(source).then((image) => {
      if (cancelled) return;
      url = URL.createObjectURL(image);
      setReady({ image, url });
    }).catch((cause: Error) => { if (!cancelled) setError(cause.message); });
    return () => { cancelled = true; if (url) URL.revokeObjectURL(url); };
  }, [source]);
  return (
    <EditorDialog title="Conferir a logo" description="É assim que ela aparece no menu. A proporção e a transparência são mantidas." saveLabel="Salvar logo" prepare={async () => ready?.image ?? exportLogo(source)} {...dialog}>
      <div className="grid min-h-32 place-items-center rounded-lg border border-border bg-white p-5">
        {ready ? <ClinicLogo name={clinicName} src={ready.url} alt={`Prévia da logo de ${clinicName}`} className="[--logo-height:72px]" />
          : error ? <p role="alert" className="m-0 text-sm text-destructive">{error}</p>
            : <p role="status" className="m-0 text-sm text-muted-foreground">Preparando a logo…</p>}
      </div>
    </EditorDialog>
  );
}
