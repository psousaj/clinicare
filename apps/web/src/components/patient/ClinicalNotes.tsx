import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Plus, Printer } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { QueryError } from '@/components/QueryState';
import { StatusBadge } from '@/components/StatusBadge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Textarea } from '@/components/ui/textarea';
import { ApiError } from '@/lib/api';
import { authorName, authorText, CLINICAL_TEXT_LIMIT, clinicalNotesQuery, clinicalTextError, NOTE_CHANGED, useCreateClinicalNote, useVoidClinicalNote, type ClinicalNote } from '@/lib/clinical-notes';
import { count } from '@/lib/finance';
import { dateAndTime, shortDate } from '@/lib/format';
import { usePermissions } from '@/lib/permissions';
import { isCancelled, procedureOf, type AttendanceEntry } from './record';
import { useReturnFocus } from './returnFocus';

const RECENT = 5, HEADING = 'ficha-evolucao';
type Open = { type: 'new' } | { type: 'replace' | 'void'; note: ClinicalNote };
const attendanceText = (entry: AttendanceEntry) => `${procedureOf(entry)}, ${dateAndTime(entry.at)}`;

/** A evolução em ordem cronológica: as últimas ficam à vista e as anteriores abrem acima delas. */
export function ClinicalNotes({ patientId, attendances, canWrite }: { patientId: string; attendances: AttendanceEntry[]; canWrite: boolean }) {
  const query = useQuery(clinicalNotesQuery(patientId));
  const { account, role } = usePermissions();
  const [all, setAll] = useState(false), [open, setOpen] = useState<Open | null>(null), [target, setTarget] = useState<string | null>(null);
  const notes = query.data ?? [], hidden = Math.max(notes.length - RECENT, 0);
  // Depois de abrir as anteriores: a evolução ligada pode estar entre elas.
  useEffect(() => {
    if (!target) return;
    const item = document.getElementById(`evolucao-${target}`);
    item?.focus({ preventScroll: true });
    item?.scrollIntoView({ block: 'center' });
    setTarget(null);
  }, [target]);
  const show = (id: string) => { setAll(true); setTarget(id); };

  return (
    <section className="panel" aria-labelledby={HEADING}>
      <div className="panel-header patient-clinical-header">
        <h2 id={HEADING} tabIndex={-1} className="outline-none">Evolução</h2>
        <div className="flex flex-wrap gap-2">
          {notes.length > 0 && <Button size="sm" variant="outline" asChild><Link to="/pacientes/$patientId/prontuario" params={{ patientId }}><Printer aria-hidden="true" /> Imprimir</Link></Button>}
          {canWrite && query.isSuccess && <Button type="button" size="sm" onClick={() => setOpen({ type: 'new' })}><Plus aria-hidden="true" /> Nova evolução</Button>}
        </div>
      </div>
      <QueryError query={query} />
      {query.isPending && <p role="status" className="m-0 text-sm text-foreground-quiet">Carregando a evolução…</p>}
      {query.isSuccess && notes.length === 0 && <div className="patient-empty"><p>Nenhuma evolução registrada.{canWrite && ' Escreva aqui o que observou, a conduta e a resposta do paciente.'}</p></div>}
      {hidden > 0 && <Button type="button" variant="outline" className="mb-4 w-full" aria-expanded={all} onClick={() => setAll(!all)}>{all ? 'Mostrar só as últimas' : `Ver ${count(hidden, 'evolução anterior', 'evoluções anteriores')}`}</Button>}
      {notes.length > 0 && (
        <ol className="patient-rows">
          {(all ? notes : notes.slice(hidden)).map((note) => (
            <NoteItem
              key={note.id} note={note} patientId={patientId} attendance={attendances.find((entry) => entry.details!.id === note.attendanceId)} onShow={show}
              // Só quem escreveu ou um administrador, e nunca sobre a que já foi retificada ou anulada: a API recusa.
              onAction={canWrite && !note.voided && !note.replacedById && (role === 'admin' || note.author.id === account.data?.user.id) ? (type) => setOpen({ type, note }) : undefined}
            />
          ))}
        </ol>
      )}
      {open && open.type !== 'void' && <NoteDialog patientId={patientId} attendances={attendances} replaces={open.type === 'replace' ? open.note : undefined} onClose={() => setOpen(null)} />}
      {open?.type === 'void' && <VoidDialog patientId={patientId} note={open.note} onClose={() => setOpen(null)} />}
    </section>
  );
}

function NoteItem({ note, patientId, attendance, onShow, onAction }: { note: ClinicalNote; patientId: string; attendance?: AttendanceEntry; onShow: (id: string) => void; onAction?: (type: 'replace' | 'void') => void }) {
  const when = dateAndTime(note.occurredAt), day = shortDate(note.createdAt);
  return (
    <li id={`evolucao-${note.id}`} tabIndex={-1} aria-label={`Evolução de ${when}`} className="patient-note" data-inactive={!!(note.voided || note.replacedById) || undefined}>
      <div className="patient-row-main">
        <span className="flex flex-wrap items-center gap-2">
          <strong><time dateTime={note.occurredAt}>{when}</time></strong>
          {note.replacedById && <StatusBadge tone="warning">Retificada</StatusBadge>}
          {note.voided && <StatusBadge tone="danger">Anulada</StatusBadge>}
        </span>
        <small>{authorText(note.author)}{day !== shortDate(note.occurredAt) ? ` · registrada em ${day}` : ''}</small>
        {note.attendanceId && <small>Atendimento: <Link className="text-button" to="/pacientes/$patientId/atendimentos/$attendanceId" params={{ patientId, attendanceId: note.attendanceId }}>{attendance ? attendanceText(attendance) : 'abrir'}</Link></small>}
        {note.replacesId && <small>Retifica uma evolução anterior. <button type="button" className="text-button" onClick={() => onShow(note.replacesId!)}>Ver a original</button></small>}
        {note.replacedById && <small>Vale a versão mais nova. <button type="button" className="text-button" onClick={() => onShow(note.replacedById!)}>Ver a retificação</button></small>}
        {note.voided && <small className="whitespace-pre-line">Anulada por {authorName(note.voided.by)} em {dateAndTime(note.voided.at)}. Motivo: {note.voided.reason}</small>}
        <p className="patient-clinical-text">{note.content}</p>
        {onAction && (
          <span className="patient-note-actions">
            <button type="button" className="text-button" aria-label={`Retificar evolução de ${when}`} onClick={() => onAction('replace')}>Retificar</button>
            <button type="button" className="text-button" aria-label={`Anular evolução de ${when}`} onClick={() => onAction('void')}>Anular</button>
          </span>
        )}
      </div>
    </li>
  );
}

/** `AAAA-MM-DDTHH:mm` no horário do aparelho, como o campo de data e hora espera. */
const inputValue = (date: Date) => new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

/** A API confere só o dia; a hora de hoje que ainda não chegou é barrada aqui. */
function occurrenceError(value: string) {
  const date = new Date(value);
  if (!value || Number.isNaN(date.getTime()) || date.getFullYear() < 1900) return 'Informe a data e a hora.';
  return date.getTime() > Date.now() ? 'A data e a hora não podem ser futuras.' : null;
}

function useRefusal(patientId: string, error: Error | null) {
  const client = useQueryClient();
  const refused = error instanceof ApiError && !!error.code && NOTE_CHANGED.includes(error.code);
  // A lista por trás já mudou: relê para mostrar quem retificou ou anulou.
  useEffect(() => { if (refused) void client.invalidateQueries({ queryKey: clinicalNotesQuery(patientId).queryKey }); }, [client, patientId, refused]);
  return refused;
}

/** Nova evolução ou a retificação de `replaces`, que parte do texto original. Fechar com texto não salvo pede confirmação. */
function NoteDialog({ patientId, attendances, replaces, onClose }: { patientId: string; attendances: AttendanceEntry[]; replaces?: ClinicalNote; onClose: () => void }) {
  const create = useCreateClinicalNote(patientId), returnFocus = useReturnFocus(HEADING);
  const [initial] = useState(() => ({ content: replaces?.content ?? '', at: inputValue(replaces ? new Date(replaces.occurredAt) : new Date()), attendanceId: replaces?.attendanceId ?? '' }));
  const [content, setContent] = useState(initial.content), [at, setAt] = useState(initial.at), [attendanceId, setAttendanceId] = useState(initial.attendanceId);
  const [errors, setErrors] = useState<{ content?: string | null; at?: string | null }>({}), [leaving, setLeaving] = useState(false);
  const refused = useRefusal(patientId, create.error);
  const length = content.trim().length, unchanged = content.trim() === initial.content.trim() && at === initial.at && attendanceId === initial.attendanceId;
  const options = attendances.filter((entry) => !isCancelled(entry) || entry.details!.id === initial.attendanceId);

  function close() {
    if (create.isPending) return;
    if (content.trim() && !unchanged) setLeaving(true); else onClose();
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    const next = { content: clinicalTextError(content, 'Escreva a evolução.') ?? (replaces && unchanged ? 'Altere o que precisa ser corrigido.' : null), at: occurrenceError(at) };
    setErrors(next);
    if (next.content || next.at) return;
    create.mutateAsync({
      content: content.trim(), attendanceId: attendanceId || null,
      occurredAt: replaces && at === initial.at ? replaces.occurredAt : new Date(at).toISOString(),
      ...(replaces && { replacesId: replaces.id }),
    }).then(onClose, () => undefined);
  }

  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl" onCloseAutoFocus={returnFocus}>
        <form noValidate className="grid gap-5" onSubmit={submit}>
          <DialogHeader className="text-left">
            <DialogTitle className="font-[Manrope] text-xl font-bold tracking-tight">{replaces ? 'Retificar evolução' : 'Nova evolução'}</DialogTitle>
            <DialogDescription>{replaces ? 'A original continua no prontuário, marcada como retificada. Corrija o texto abaixo.' : 'Depois de salvo, o texto não muda. Para corrigir, você cria uma retificação.'}</DialogDescription>
          </DialogHeader>
          <div className="grid gap-1.5">
            <Label htmlFor="evolucao-texto">Evolução</Label>
            <Textarea id="evolucao-texto" className="max-h-[45vh] min-h-40 [font-family:inherit]" value={content} onChange={(event) => setContent(event.target.value)} aria-invalid={!!errors.content} aria-describedby={errors.content ? 'evolucao-texto-erro' : undefined} />
            {errors.content && <p id="evolucao-texto-erro" role="alert" className="m-0 text-sm text-destructive">{errors.content}</p>}
            {length > CLINICAL_TEXT_LIMIT * 0.9 && <p className="m-0 text-[13px] tabular-nums text-foreground-quiet">{length.toLocaleString('pt-BR')} de {CLINICAL_TEXT_LIMIT.toLocaleString('pt-BR')} caracteres</p>}
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="grid content-start gap-1.5">
              <Label htmlFor="evolucao-data">Data e hora</Label>
              <Input id="evolucao-data" type="datetime-local" max={inputValue(new Date())} value={at} onChange={(event) => setAt(event.target.value)} aria-invalid={!!errors.at} aria-describedby={errors.at ? 'evolucao-data-erro' : undefined} />
              {errors.at && <p id="evolucao-data-erro" role="alert" className="m-0 text-sm text-destructive">{errors.at}</p>}
            </div>
            <div className="grid min-w-0 content-start gap-1.5">
              <Label htmlFor="evolucao-atendimento">Atendimento (opcional)</Label>
              <NativeSelect id="evolucao-atendimento" className="w-full" value={attendanceId} onChange={(event) => setAttendanceId(event.target.value)}>
                <NativeSelectOption value="">Nenhum</NativeSelectOption>
                {options.map((entry) => <NativeSelectOption key={entry.details!.id} value={entry.details!.id}>{attendanceText(entry)}</NativeSelectOption>)}
              </NativeSelect>
            </div>
          </div>
          {refused && <p role="alert" className="m-0 text-sm text-destructive">Nada foi salvo: outra pessoa retificou ou anulou esta evolução enquanto você escrevia. Copie o seu texto, feche e confira a versão atual.</p>}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={create.isPending} onClick={close}>Cancelar</Button>
            <Button type="submit" disabled={create.isPending || refused}>{create.isPending ? 'Salvando…' : replaces ? 'Salvar retificação' : 'Salvar evolução'}</Button>
          </DialogFooter>
        </form>
        {leaving && <ConfirmDialog title="Descartar o que você escreveu?" confirmLabel="Descartar" pendingLabel="" destructive pending={false} onClose={() => setLeaving(false)} onConfirm={onClose}>O texto ainda não foi salvo.</ConfirmDialog>}
      </DialogContent>
    </Dialog>
  );
}

function VoidDialog({ patientId, note, onClose }: { patientId: string; note: ClinicalNote; onClose: () => void }) {
  const cancel = useVoidClinicalNote(patientId), returnFocus = useReturnFocus(HEADING);
  const [reason, setReason] = useState(''), [error, setError] = useState<string | null>(null);
  const refused = useRefusal(patientId, cancel.error);
  function submit(event: FormEvent) {
    event.preventDefault();
    const invalid = clinicalTextError(reason, 'Escreva o motivo.');
    setError(invalid);
    if (!invalid) cancel.mutateAsync({ id: note.id, reason: reason.trim() }).then(onClose, () => undefined);
  }
  return (
    <Dialog open onOpenChange={(open) => !open && !cancel.isPending && onClose()}>
      <DialogContent onCloseAutoFocus={returnFocus}>
        <form noValidate className="grid gap-5" onSubmit={submit}>
          <DialogHeader className="text-left">
            <DialogTitle className="font-[Manrope] text-xl font-bold tracking-tight">Anular evolução</DialogTitle>
            <DialogDescription>A evolução de {dateAndTime(note.occurredAt)} continua no prontuário, marcada como anulada, com o motivo e o seu nome. Não dá para desfazer.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-1.5">
            <Label htmlFor="evolucao-motivo">Motivo</Label>
            <Textarea id="evolucao-motivo" className="max-h-[40vh] [font-family:inherit]" rows={3} value={reason} onChange={(event) => setReason(event.target.value)} aria-invalid={!!error} aria-describedby={error ? 'evolucao-motivo-erro' : undefined} />
            {error && <p id="evolucao-motivo-erro" role="alert" className="m-0 text-sm text-destructive">{error}</p>}
          </div>
          {refused && <p role="alert" className="m-0 text-sm text-destructive">Outra pessoa já anulou esta evolução. Feche para ver como ficou.</p>}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={cancel.isPending} onClick={onClose}>Voltar</Button>
            <Button type="submit" variant="destructive" disabled={cancel.isPending || refused}>{cancel.isPending ? 'Anulando…' : 'Anular evolução'}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
