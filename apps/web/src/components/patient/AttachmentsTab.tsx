import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ChevronDown, FileText, Image, Plus, Trash2 } from 'lucide-react';
import { useEffect, useId, useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { QueryError } from '@/components/QueryState';
import { StandardPlanNotice } from '@/components/StandardPlanNotice';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Textarea } from '@/components/ui/textarea';
import { ApiError } from '@/lib/api';
import { authorName } from '@/lib/clinical-notes';
import { ATTACHMENTS_FEATURE, useEntitlements } from '@/lib/entitlements';
import { civil } from '@/lib/finance';
import { dateAndTime, shortDate } from '@/lib/format';
import { ATTACHMENT_CATEGORIES, ATTACHMENT_DELETED, ATTACHMENT_LIMITS, attachmentsQuery, attachmentUrl, fileSize, useDeleteAttachment, type Attachment, type AttachmentCategory } from '@/lib/patient-attachments';
import { cn } from '@/lib/utils';
import { reserveTab } from '@/lib/whatsapp';
import { AttachmentUploadDialog } from './AttachmentUploadDialog';
import { attendancesOf, procedureOf, usePatientRecord, type AttendanceEntry, type PatientTabProps } from './record';
import { useReturnFocus } from './returnFocus';

const HEADING = 'ficha-anexos';
/** A data do documento é um dia civil: não passa pelo fuso do aparelho. */
const dayOf = ({ documentDate, createdAt }: Attachment) => documentDate ? civil(documentDate) : shortDate(createdAt);

/** Arquivos do paciente. Sem a feature do plano ou com o cadastro arquivado, o que já existe continua abrindo. */
export function AttachmentsTab({ patientId, readOnly }: PatientTabProps) {
  const query = useQuery(attachmentsQuery(patientId)), attendances = attendancesOf(usePatientRecord(patientId).history);
  const canSend = useEntitlements().has(ATTACHMENTS_FEATURE) && !readOnly;
  const [filter, setFilter] = useState<AttachmentCategory | ''>(''), [sending, setSending] = useState(false), [deleting, setDeleting] = useState<Attachment | null>(null);
  const active = (query.data ?? []).filter((attachment) => !attachment.deleted), deleted = (query.data ?? []).filter((attachment) => attachment.deleted);
  const categories = (Object.keys(ATTACHMENT_CATEGORIES) as AttachmentCategory[]).filter((category) => active.some((attachment) => attachment.category === category));
  // A categoria escolhida pode sumir quando o último anexo dela é excluído.
  const chosen = categories.length > 1 && filter && categories.includes(filter) ? filter : '';

  return (
    <>
      {!readOnly && <StandardPlanNotice feature={ATTACHMENTS_FEATURE} upsell="Enviar exames e documentos está disponível no Standard. O que já foi enviado continua aqui, para abrir ou excluir." />}
      <section className="panel" aria-labelledby={HEADING}>
        <div className="panel-header flex-wrap gap-3">
          <h2 id={HEADING} tabIndex={-1} className="outline-none">Anexos</h2>
          <div className="flex flex-wrap items-center gap-2">
            {categories.length > 1 && (
              <div className="w-40">
                <NativeSelect size="sm" aria-label="Filtrar por categoria" value={chosen} onChange={(event) => setFilter(event.target.value as AttachmentCategory | '')}>
                  <NativeSelectOption value="">Todas</NativeSelectOption>
                  {categories.map((category) => <NativeSelectOption key={category} value={category}>{ATTACHMENT_CATEGORIES[category]}</NativeSelectOption>)}
                </NativeSelect>
              </div>
            )}
            {canSend && query.isSuccess && <Button type="button" size="sm" onClick={() => setSending(true)}><Plus aria-hidden="true" /> Enviar anexo</Button>}
          </div>
        </div>
        <QueryError query={query} />
        {query.isPending && <p role="status" className="m-0 text-sm text-foreground-quiet">Carregando os anexos…</p>}
        {query.isSuccess && active.length === 0 && <div className="patient-empty"><p>Nenhum anexo.{canSend && ' Guarde aqui exames, receitas e documentos, em PDF ou imagem.'}</p></div>}
        {active.length > 0 && (
          <ul className="patient-rows" aria-label="Arquivos">
            {active.filter(({ category }) => !chosen || category === chosen).map((attachment) => (
              <AttachmentRow key={attachment.id} attachment={attachment} patientId={patientId} attendance={attendances.find((entry) => entry.details!.id === attachment.attendanceId)} onDelete={readOnly ? undefined : () => setDeleting(attachment)} />
            ))}
          </ul>
        )}
        {deleted.length > 0 && <DeletedAttachments attachments={deleted} />}
      </section>
      {sending && <AttachmentUploadDialog patientId={patientId} attendances={attendances} onClose={() => setSending(false)} headingId={HEADING} />}
      {deleting && <DeleteDialog patientId={patientId} attachment={deleting} onClose={() => setDeleting(null)} />}
    </>
  );
}

function AttachmentRow({ attachment, patientId, attendance, onDelete }: { attachment: Attachment; patientId: string; attendance?: AttendanceEntry; onDelete?: () => void }) {
  const client = useQueryClient();
  const [opening, setOpening] = useState(false);
  const { title, category, contentType, size, uploadedBy, attendanceId } = attachment;
  const Icon = contentType === 'application/pdf' ? FileText : Image;

  async function open() {
    if (opening) return;
    const tab = reserveTab('Abrindo o arquivo…', 'Anexo');
    setOpening(true);
    try {
      const url = await attachmentUrl(attachment.id);
      // Nova aba barrada: o botão do aviso é outro clique, e aí o navegador deixa.
      if (!tab.go(url)) toast.info('O navegador não abriu a nova aba.', { duration: 60_000, action: { label: 'Abrir arquivo', onClick: () => { window.open(url, '_blank', 'noopener,noreferrer'); } } });
    } catch (error) {
      tab.close();
      toast.error(error instanceof Error ? error.message : 'Não foi possível abrir o arquivo.');
      if (error instanceof ApiError && error.status === 404) void client.invalidateQueries({ queryKey: attachmentsQuery(patientId).queryKey });
    } finally {
      setOpening(false);
    }
  }

  return (
    <li className="!flex-nowrap">
      <div className="patient-row-main">
        <button type="button" className="group flex w-full min-w-0 cursor-pointer items-start gap-3 rounded-md border-0 bg-transparent p-0 text-left text-inherit outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50" aria-busy={opening} onClick={() => { void open(); }}>
          <Icon className="mt-0.5 size-5 flex-none text-foreground-quiet" aria-hidden="true" />
          <span className="grid min-w-0 gap-[3px]">
            <strong className="underline-offset-[3px] group-hover:text-primary group-hover:underline">{title}</strong>
            <small>{opening ? 'Abrindo…' : `${ATTACHMENT_CATEGORIES[category]} · ${dayOf(attachment)} · ${fileSize(size)} · enviado por ${authorName(uploadedBy)}`}</small>
            <span className="sr-only">Abre em outra aba</span>
          </span>
        </button>
        {attendanceId && <small className="pl-8">Atendimento: <Link className="text-button inline p-0 text-[13px]" to="/pacientes/$patientId/atendimentos/$attendanceId" params={{ patientId, attendanceId }}>{attendance ? `${procedureOf(attendance)}, ${shortDate(attendance.at)}` : 'abrir'}</Link></small>}
      </div>
      {onDelete && <Button type="button" variant="ghost" size="icon" className="-my-1 bg-transparent text-foreground-quiet" aria-label={`Excluir ${title}`} onClick={onDelete}><Trash2 aria-hidden="true" /></Button>}
    </li>
  );
}

function DeletedAttachments({ attachments }: { attachments: Attachment[] }) {
  const [open, setOpen] = useState(false), id = useId();
  return (
    <div className="mt-4 border-0 border-t border-solid border-border pt-2">
      <button type="button" className="text-button inline-flex min-h-9 items-center gap-1.5" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
        Excluídos ({attachments.length}) <ChevronDown className={cn('size-4 transition-transform duration-150 motion-reduce:transition-none', open && 'rotate-180')} aria-hidden="true" />
      </button>
      <ul id={id} hidden={!open} className={cn('patient-rows', open ? 'mt-3' : '!hidden')} aria-label="Anexos excluídos">
        {open && attachments.map(({ id: key, title, category, deleted }) => (
          <li key={key}>
            <div className="patient-row-main">
              <strong className="text-foreground-quiet">{title}</strong>
              <small>{ATTACHMENT_CATEGORIES[category]} · excluído por {authorName(deleted!.by)} em {dateAndTime(deleted!.at)}</small>
              <small className="whitespace-pre-line">Motivo: {deleted!.reason}</small>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

function DeleteDialog({ patientId, attachment, onClose }: { patientId: string; attachment: Attachment; onClose: () => void }) {
  const client = useQueryClient();
  const remove = useDeleteAttachment(patientId), returnFocus = useReturnFocus(HEADING);
  const [reason, setReason] = useState(''), [error, setError] = useState<string | null>(null);
  const refused = remove.error instanceof ApiError && remove.error.code === ATTACHMENT_DELETED;
  // A lista por trás já mudou: relê para mostrar quem excluiu.
  useEffect(() => { if (refused) void client.invalidateQueries({ queryKey: attachmentsQuery(patientId).queryKey }); }, [client, patientId, refused]);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (remove.isPending) return;
    const { length } = reason.trim();
    const invalid = !length ? 'Escreva o motivo.' : length > ATTACHMENT_LIMITS.reason ? `O motivo tem ${length.toLocaleString('pt-BR')} caracteres. O limite é ${ATTACHMENT_LIMITS.reason.toLocaleString('pt-BR')}.` : null;
    setError(invalid);
    if (invalid) document.getElementById('anexo-motivo')?.focus();
    else remove.mutateAsync({ id: attachment.id, reason: reason.trim() }).then(onClose, () => undefined);
  }
  return (
    <Dialog open onOpenChange={(open) => !open && !remove.isPending && onClose()}>
      <DialogContent onCloseAutoFocus={returnFocus}>
        <form noValidate className="grid min-w-0 gap-5" onSubmit={submit}>
          <DialogHeader className="text-left">
            <DialogTitle className="font-[Manrope] text-xl font-bold tracking-tight">Excluir anexo</DialogTitle>
            <DialogDescription className="break-words">O arquivo “{attachment.title}” é apagado e não dá para desfazer. Ficam na ficha o título, o motivo e o seu nome.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-1.5">
            <Label htmlFor="anexo-motivo">Motivo</Label>
            <Textarea id="anexo-motivo" className="max-h-[40vh] [font-family:inherit]" rows={3} value={reason} onChange={(event) => setReason(event.target.value)} aria-invalid={!!error} aria-describedby={error ? 'anexo-motivo-erro' : undefined} />
            {error && <p id="anexo-motivo-erro" role="alert" className="m-0 text-sm text-destructive">{error}</p>}
          </div>
          {refused && <p role="alert" className="m-0 text-sm text-destructive">Outra pessoa já excluiu este anexo. Feche para ver o registro.</p>}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={remove.isPending} onClick={onClose}>Voltar</Button>
            <Button type="submit" variant="destructive" disabled={remove.isPending || refused}>{remove.isPending ? 'Excluindo…' : 'Excluir anexo'}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
