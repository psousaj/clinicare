import { useQueryClient } from '@tanstack/react-query';
import { useBlocker } from '@tanstack/react-router';
import { Camera, FileUp } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { ApiError, PATIENT_ARCHIVED } from '@/lib/api';
import { dateAndTime, shortDate } from '@/lib/format';
import { ATTACHMENT_ACCEPT, ATTACHMENT_CATEGORIES, ATTACHMENT_LIMITS, attachmentsQuery, createAttachmentUpload, fileProblem, fileSize, suggestedTitle, type AttachmentCategory } from '@/lib/patient-attachments';
import { keys } from '@/lib/queries';
import { isCancelled, procedureOf, type AttendanceEntry } from './record';
import { useReturnFocus } from './returnFocus';

type Field = 'arquivo' | 'titulo' | 'categoria' | 'data';
/** `sending`: o arquivo está subindo (0 a 1). `saving`: já subiu, e a clínica está conferindo e guardando. */
type Phase = { type: 'editing' } | { type: 'sending'; fraction: number } | { type: 'saving' };

/** Envia um arquivo por vez. Uma falha mantém tudo o que foi preenchido, e o arquivo que já subiu não sobe de novo. */
export function AttachmentUploadDialog({ patientId, attendances, headingId, onClose }: { patientId: string; attendances: AttendanceEntry[]; headingId: string; onClose: () => void }) {
  const client = useQueryClient(), returnFocus = useReturnFocus(headingId);
  const [upload] = useState(() => createAttachmentUpload(patientId));
  const [file, setFile] = useState<File | null>(null), [title, setTitle] = useState(''), [titleTouched, setTitleTouched] = useState(false);
  const [category, setCategory] = useState<AttachmentCategory | ''>(''), [documentDate, setDocumentDate] = useState(''), [attendanceId, setAttendanceId] = useState('');
  const [errors, setErrors] = useState<Partial<Record<Field, string>>>({}), [failure, setFailure] = useState<string | null>(null);
  const [phase, setPhase] = useState<Phase>({ type: 'editing' }), [leaving, setLeaving] = useState(false);
  const picker = useRef<HTMLInputElement>(null), camera = useRef<HTMLInputElement>(null), dateInput = useRef<HTMLInputElement>(null);
  // Também é a trava do segundo clique, que chega antes de o botão ser desabilitado.
  const running = useRef<AbortController | null>(null);
  const busy = phase.type !== 'editing';
  const blocker = useBlocker({ shouldBlockFn: () => running.current !== null, enableBeforeUnload: () => running.current !== null, withResolver: true });
  const releaseNavigation = useRef<(() => void) | undefined>(undefined);
  useEffect(() => { releaseNavigation.current = blocker.reset; }, [blocker.reset]);
  useEffect(() => () => running.current?.abort(), []);

  function choose(input: HTMLInputElement, suggestion: (name: string) => string) {
    const chosen = input.files?.[0];
    // Limpa para o mesmo arquivo poder ser escolhido de novo.
    input.value = '';
    if (!chosen) return;
    const problem = fileProblem(chosen);
    setErrors((current) => ({ ...current, arquivo: problem ?? undefined }));
    setFailure(null);
    setFile(problem ? null : chosen);
    if (!problem && !titleTouched) setTitle(suggestion(chosen.name));
  }

  function validate() {
    const length = title.trim().length;
    const next: Partial<Record<Field, string>> = {
      arquivo: file ? undefined : errors.arquivo ?? 'Escolha um arquivo.',
      titulo: !length ? 'Informe o título.' : length > ATTACHMENT_LIMITS.title ? `Use até ${ATTACHMENT_LIMITS.title} caracteres.` : undefined,
      categoria: category ? undefined : 'Escolha a categoria.',
      // Data pela metade chega como texto vazio: quem sabe é o campo.
      data: dateInput.current?.validity.valid === false ? 'Informe uma data completa, a partir de 1900, ou deixe em branco.' : undefined,
    };
    setErrors(next);
    const first = (['arquivo', 'titulo', 'categoria', 'data'] as const).find((field) => next[field]);
    if (first) document.getElementById(`anexo-${first}`)?.focus();
    return !first;
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (running.current || !validate()) return;
    const controller = new AbortController();
    running.current = controller;
    setFailure(null);
    setPhase({ type: 'sending', fraction: 0 });
    try {
      const { repeated } = await upload({
        file: file!, signal: controller.signal,
        details: { title: title.trim(), category: category as AttachmentCategory, documentDate: documentDate || null, attendanceId: attendanceId || null },
        onProgress: (fraction) => setPhase({ type: 'sending', fraction }),
        onSaving: () => setPhase({ type: 'saving' }),
      });
      running.current = null;
      releaseNavigation.current?.();
      void client.invalidateQueries({ queryKey: attachmentsQuery(patientId).queryKey });
      if (repeated) toast.info('O anexo já tinha sido salvo na tentativa anterior. Confira os dados na lista.');
      else toast.success('Anexo salvo.');
      onClose();
    } catch (error) {
      running.current = null;
      if (controller.signal.aborted) return;
      releaseNavigation.current?.();
      setLeaving(false);
      setPhase({ type: 'editing' });
      setFailure(error instanceof Error ? error.message : 'Não foi possível enviar o anexo.');
      // Arquivado por outra pessoa no meio do envio: a ficha por trás passa a só leitura.
      if (error instanceof ApiError && error.code === PATIENT_ARCHIVED) void client.invalidateQueries({ queryKey: keys.patients });
    }
  }

  function close() {
    if (busy || failure) setLeaving(true); else onClose();
  }
  function leave() {
    running.current?.abort();
    running.current = null;
    // Cancelado enquanto salvava, o anexo pode ter entrado mesmo assim.
    void client.invalidateQueries({ queryKey: attachmentsQuery(patientId).queryKey });
    onClose();
    if (blocker.status === 'blocked') blocker.proceed();
  }
  const describe = (field: Field) => ({ 'aria-invalid': !!errors[field], 'aria-describedby': errors[field] ? `anexo-${field}-erro` : undefined });
  const errorOf = (field: Field) => errors[field] && <p id={`anexo-${field}-erro`} className="m-0 text-sm text-destructive">{errors[field]}</p>;
  const options = attendances.filter((entry) => !isCancelled(entry));
  const percent = phase.type === 'sending' ? Math.round(phase.fraction * 100) : 100;

  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto" onCloseAutoFocus={returnFocus}>
        <form noValidate className="grid min-w-0 gap-5" onSubmit={(event) => { void submit(event); }}>
          <DialogHeader className="text-left">
            <DialogTitle className="font-[Manrope] text-xl font-bold tracking-tight">Enviar anexo</DialogTitle>
            <DialogDescription>PDF, JPEG, PNG ou WebP, de até {fileSize(ATTACHMENT_LIMITS.bytes)}.</DialogDescription>
          </DialogHeader>
          <fieldset disabled={busy} className="m-0 grid min-w-0 gap-4 border-0 p-0">
            <div className="grid min-w-0 gap-1.5">
              <input ref={picker} type="file" accept={ATTACHMENT_ACCEPT} hidden aria-label="Arquivo" onChange={(event) => choose(event.target, suggestedTitle)} />
              <input ref={camera} type="file" accept="image/jpeg" capture="environment" hidden aria-label="Foto da câmera" onChange={(event) => choose(event.target, () => `Foto de ${shortDate(new Date().toISOString())}`)} />
              {file && <p className="m-0 min-w-0 text-sm break-words" aria-live="polite"><strong>{file.name}</strong> · {fileSize(file.size)}</p>}
              <div className="flex flex-wrap gap-2">
                <Button id="anexo-arquivo" type="button" variant="outline" {...describe('arquivo')} onClick={() => picker.current?.click()}><FileUp aria-hidden="true" /> {file ? 'Trocar arquivo' : 'Escolher arquivo'}</Button>
                <Button type="button" variant="outline" className="hidden pointer-coarse:inline-flex" onClick={() => camera.current?.click()}><Camera aria-hidden="true" /> Tirar foto</Button>
              </div>
              {errorOf('arquivo')}
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="anexo-titulo">Título</Label>
              <Input id="anexo-titulo" value={title} autoComplete="off" aria-required="true" {...describe('titulo')} onChange={(event) => { setTitle(event.target.value); setTitleTouched(event.target.value !== ''); }} />
              {errorOf('titulo')}
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="grid min-w-0 content-start gap-1.5">
                <Label htmlFor="anexo-categoria">Categoria</Label>
                <NativeSelect id="anexo-categoria" value={category} aria-required="true" {...describe('categoria')} onChange={(event) => setCategory(event.target.value as AttachmentCategory | '')}>
                  <NativeSelectOption value="">Escolha</NativeSelectOption>
                  {Object.entries(ATTACHMENT_CATEGORIES).map(([value, label]) => <NativeSelectOption key={value} value={value}>{label}</NativeSelectOption>)}
                </NativeSelect>
                {errorOf('categoria')}
              </div>
              <div className="grid min-w-0 content-start gap-1.5">
                <Label htmlFor="anexo-data">Data do documento (opcional)</Label>
                <Input ref={dateInput} id="anexo-data" type="date" min="1900-01-01" max="9999-12-31" value={documentDate} {...describe('data')} onChange={(event) => setDocumentDate(event.target.value)} />
                {errorOf('data')}
              </div>
            </div>
            {options.length > 0 && (
              <div className="grid min-w-0 gap-1.5">
                <Label htmlFor="anexo-atendimento">Atendimento (opcional)</Label>
                <NativeSelect id="anexo-atendimento" value={attendanceId} onChange={(event) => setAttendanceId(event.target.value)}>
                  <NativeSelectOption value="">Nenhum</NativeSelectOption>
                  {options.map((entry) => <NativeSelectOption key={entry.details!.id} value={entry.details!.id}>{procedureOf(entry)}, {dateAndTime(entry.at)}</NativeSelectOption>)}
                </NativeSelect>
              </div>
            )}
          </fieldset>
          {busy && (
            <div className="grid gap-1.5 text-sm">
              <div className="flex justify-between gap-3"><span role="status">{phase.type === 'sending' ? 'Enviando o arquivo…' : 'Conferindo e salvando…'}</span>{phase.type === 'sending' && <span className="tabular-nums" aria-hidden="true">{percent}%</span>}</div>
              <progress className="h-2 w-full accent-primary" aria-label="Envio do arquivo" max={100} value={phase.type === 'sending' ? percent : undefined} />
            </div>
          )}
          {failure && <p role="alert" className="m-0 text-sm leading-relaxed text-destructive">{failure} O que você preencheu continua aqui.</p>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={close}>Cancelar</Button>
            <Button type="submit" disabled={busy}>{busy ? 'Enviando…' : failure ? 'Tentar de novo' : 'Enviar anexo'}</Button>
          </DialogFooter>
        </form>
        {(leaving || blocker.status === 'blocked') && (
          <ConfirmDialog title={busy ? 'Cancelar o envio?' : 'Descartar este anexo?'} confirmLabel={busy ? 'Cancelar envio' : 'Descartar'} pendingLabel="" destructive pending={false} onClose={() => { setLeaving(false); blocker.reset?.(); }} onConfirm={leave}>
            {busy ? 'O arquivo ainda não foi salvo na ficha. Se sair agora, será preciso enviar de novo.' : 'O arquivo não foi salvo na ficha.'}
          </ConfirmDialog>
        )}
      </DialogContent>
    </Dialog>
  );
}
