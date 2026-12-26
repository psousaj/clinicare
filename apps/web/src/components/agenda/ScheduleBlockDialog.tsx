import './agenda.css';
import { Link } from '@tanstack/react-router';
import { useId, useState, type FormEvent, type ReactNode } from 'react';
import { Field } from '@/components/Field';
import { useReturnFocus } from '@/components/patient/returnFocus';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { spokenDate, timeIn } from '@/lib/civilDate';
import { CLINIC_TIME_ZONE, clinicToday, count } from '@/lib/finance';
import { NO_PROFESSIONAL, useProfessionals } from '@/lib/professionals';
import { BLOCK_TITLE_LIMIT, blockForm, blockOwner, blockWhen, isSeries, newBlockForm, readBlockForm, refusedFields, useDeleteScheduleBlock, useSaveScheduleBlock, WEEKDAYS, type AffectedAppointment, type BlockErrors, type BlockForm, type BlockRepeat, type ScheduleBlock } from '@/lib/schedule-blocks';

const repeats: Record<BlockRepeat, string> = { day: 'Um dia', range: 'Vários dias seguidos', weekly: 'Toda semana' };
const Title = ({ children }: { children: ReactNode }) => <DialogTitle className="font-[Manrope] text-xl font-bold tracking-tight">{children}</DialogTitle>;

/** Bloquear um horário, ou mudar e apagar um bloqueio. `headingId`: para onde vai o foco se quem abriu saiu da tela. */
export function ScheduleBlockDialog({ block, professionalId, headingId, onClose }: { block: ScheduleBlock | null; professionalId: string; headingId: string; onClose: () => void }) {
  const save = useSaveScheduleBlock(), remove = useDeleteScheduleBlock(), returnFocus = useReturnFocus(headingId);
  const [initial] = useState(() => block ? blockForm(block) : newBlockForm(clinicToday(), professionalId));
  const [form, setForm] = useState(initial), [errors, setErrors] = useState<BlockErrors>({});
  const [deleting, setDeleting] = useState(false), [affected, setAffected] = useState<AffectedAppointment[] | null>(null);
  const pending = save.isPending || remove.isPending, series = !!block && isSeries(block);

  function submit(event: FormEvent) {
    event.preventDefault();
    const read = readBlockForm(form);
    setErrors(read.errors ?? {});
    if (read.errors) return focusFirstError(event.currentTarget as HTMLFormElement);
    save.mutateAsync({ ...read.input, ...(block && { id: block.id }) }).then(
      ({ affectedAppointments }) => affectedAppointments.length > 0 ? setAffected(affectedAppointments) : onClose(),
      (error: unknown) => setErrors(refusedFields(error) ?? {}),
    );
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !pending && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto" onCloseAutoFocus={returnFocus} onInteractOutside={(event) => { if (form !== initial && !affected) event.preventDefault(); }}>
        {affected ? (
          <Affected appointments={affected} title={block ? 'Bloqueio atualizado' : 'Horário bloqueado'} onClose={onClose} />
        ) : deleting && block ? (
          <>
            <DialogHeader className="text-left">
              <Title>Apagar “{block.title}”?</Title>
              <DialogDescription>{series ? 'O bloqueio sai de todas as datas, inclusive as que já passaram. Não dá para apagar só uma.' : 'O horário volta a ficar livre.'} Nenhum agendamento muda.</DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button type="button" variant="outline" disabled={pending} onClick={() => setDeleting(false)}>Voltar</Button>
              <Button type="button" variant="destructive" disabled={pending} onClick={() => { remove.mutateAsync(block.id).then(onClose, () => undefined); }}>{remove.isPending ? 'Apagando…' : 'Apagar bloqueio'}</Button>
            </DialogFooter>
          </>
        ) : (
          <form noValidate className="grid gap-5" onSubmit={submit}>
            <DialogHeader className="text-left">
              <Title>{block ? 'Editar bloqueio' : 'Bloquear horário'}</Title>
              <DialogDescription>{block ? series ? 'A mudança vale para todas as datas deste bloqueio, inclusive as que já passaram.' : 'Mude o que precisar ou apague o bloqueio.' : 'Reserve um tempo sem paciente, como almoço, curso ou feriado.'}</DialogDescription>
            </DialogHeader>
            <BlockFields form={form} errors={errors} recorded={block} onChange={(change) => setForm((current) => ({ ...current, ...change }))} />
            <DialogFooter>
              {block && <div className="dialog-extra-actions"><Button type="button" variant="destructive" disabled={pending} onClick={() => setDeleting(true)}>Apagar</Button></div>}
              <Button type="button" variant="outline" disabled={pending} onClick={onClose}>Cancelar</Button>
              <Button type="submit" disabled={pending}>{save.isPending ? 'Salvando…' : block ? 'Salvar alterações' : 'Bloquear'}</Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** Depois que os avisos aparecem, o foco vai para o primeiro campo com problema. */
const focusFirstError = (form: HTMLFormElement) => { requestAnimationFrame(() => form.querySelector<HTMLElement>('[aria-invalid="true"], [data-invalid] button')?.focus()); };

function BlockFields({ form, errors, recorded, onChange }: { form: BlockForm; errors: BlockErrors; recorded: ScheduleBlock | null; onChange: (change: Partial<BlockForm>) => void }) {
  const id = useId(), { list, query } = useProfessionals();
  const { repeat, allDay, professionalUserId } = form;
  const read = readBlockForm(form);
  const owner = professionalUserId ? list.find((professional) => professional.id === professionalUserId)?.name ?? (professionalUserId === recorded?.professionalUserId ? recorded.professionalName : null) : null;
  /** O aviso fica ligado ao campo: quem usa leitor de tela ouve o problema ao chegar nele. */
  const invalid = (field: keyof BlockErrors) => errors[field] ? { 'aria-invalid': true, 'aria-describedby': `${id}-${field}` } as const : {};
  const message = (field: keyof BlockErrors) => errors[field] && <p id={`${id}-${field}`} className="m-0 text-xs text-destructive">{errors[field]}</p>;
  return (
    <>
      <div className="grid gap-1.5">
        <Field label="Nome" placeholder="Ex.: Almoço" autoComplete="off" maxLength={BLOCK_TITLE_LIMIT} value={form.title} onChange={(event) => onChange({ title: event.target.value })} {...invalid('title')} />
        {message('title')}
      </div>
      <div className="grid gap-1.5">
        <Field label="Para quem">
          <NativeSelect value={professionalUserId} onChange={(event) => onChange({ professionalUserId: event.target.value })} {...invalid('professionalUserId')}>
            <NativeSelectOption value="">Toda a clínica</NativeSelectOption>
            {professionalUserId && !list.some((professional) => professional.id === professionalUserId) && <NativeSelectOption value={professionalUserId}>{owner ?? 'Profissional fora da equipe'}</NativeSelectOption>}
            {list.map((professional) => <NativeSelectOption key={professional.id} value={professional.id}>{professional.name}</NativeSelectOption>)}
          </NativeSelect>
        </Field>
        {query.isError && <p role="alert" className="m-0 text-xs text-destructive">Não foi possível carregar quem atende. <button type="button" className="text-button inline-flex" onClick={() => { void query.refetch(); }}>Tentar novamente</button></p>}
        {message('professionalUserId')}
      </div>
      <fieldset className="block-choices">
        <legend>Quando</legend>
        <div className="block-repeat">
          {(Object.keys(repeats) as BlockRepeat[]).map((value) => <label key={value}><input type="radio" name={`${id}-repeat`} value={value} checked={repeat === value} onChange={() => onChange({ repeat: value })} />{repeats[value]}</label>)}
        </div>
      </fieldset>
      {repeat === 'weekly' && (
        <fieldset className="block-choices" data-invalid={errors.weekdays ? '' : undefined} aria-describedby={errors.weekdays && `${id}-weekdays`}>
          <legend>Dias da semana</legend>
          <div className="block-weekdays">
            {WEEKDAYS.map((name, day) => <label key={name}><Checkbox checked={form.weekdays.includes(day)} onCheckedChange={(checked) => onChange({ weekdays: checked === true ? [...form.weekdays, day] : form.weekdays.filter((other) => other !== day) })} />{name}</label>)}
          </div>
          {message('weekdays')}
        </fieldset>
      )}
      <div className="grid items-start gap-4 sm:grid-cols-2">
        <div className="grid gap-1.5"><Field label={repeat === 'day' ? 'Data' : repeat === 'range' ? 'Primeiro dia' : 'A partir de'} type="date" value={form.startsOn} onChange={(event) => onChange({ startsOn: event.target.value })} {...invalid('startsOn')} />{message('startsOn')}</div>
        {repeat !== 'day' && <div className="grid gap-1.5"><Field label={repeat === 'range' ? 'Último dia' : 'Até (deixe vazio se não tem fim)'} type="date" min={form.startsOn || undefined} value={form.endsOn} onChange={(event) => onChange({ endsOn: event.target.value })} {...invalid('endsOn')} />{message('endsOn')}</div>}
      </div>
      <div className="grid gap-3">
        <Label className="w-fit cursor-pointer gap-2"><Checkbox checked={allDay} onCheckedChange={(checked) => onChange({ allDay: checked === true })} /> O dia inteiro</Label>
        {!allDay && (
          <div className="grid grid-cols-2 items-start gap-4">
            <div className="grid gap-1.5"><Field label="Das" type="time" value={form.start} onChange={(event) => onChange({ start: event.target.value })} {...invalid('startMinute')} />{message('startMinute')}</div>
            <div className="grid gap-1.5"><Field label="Às" type="time" value={form.end} onChange={(event) => onChange({ end: event.target.value })} {...invalid('endMinute')} />{message('endMinute')}</div>
          </div>
        )}
      </div>
      <p role="status" className="block-summary">{read.input && <><strong>{blockOwner({ professionalUserId: read.input.professionalUserId, professionalName: owner ?? null })}.</strong> {blockWhen(read.input)}.</>}</p>
    </>
  );
}

function Affected({ appointments, title, onClose }: { appointments: AffectedAppointment[]; title: string; onClose: () => void }) {
  const one = appointments.length === 1;
  return (
    <>
      <DialogHeader className="text-left">
        <Title>{title}</Title>
        <DialogDescription>
          {count(appointments.length, 'agendamento já estava marcado', 'agendamentos já estavam marcados')} neste horário e {one ? 'não foi mexido' : 'não foram mexidos'}. Se {one ? 'ele não puder' : 'eles não puderem'} acontecer, avise {one ? 'o paciente' : 'os pacientes'} e remarque na agenda.
        </DialogDescription>
      </DialogHeader>
      <ul className="block-affected" aria-label="Agendamentos neste horário">
        {appointments.map((appointment) => (
          <li key={appointment.id}>
            <Link to="/pacientes/$patientId" params={{ patientId: appointment.patientId }} target="_blank">{appointment.patientName || 'Paciente'}<span className="sr-only"> (abre a ficha em outra aba)</span></Link>
            <small>{spokenDate(clinicToday(new Date(appointment.startsAt)))}, das {timeIn(appointment.startsAt, CLINIC_TIME_ZONE)} às {timeIn(appointment.endsAt, CLINIC_TIME_ZONE)}, {appointment.professionalUserId ? `com ${appointment.professionalName || 'profissional fora da equipe'}` : NO_PROFESSIONAL.toLocaleLowerCase('pt-BR')}</small>
          </li>
        ))}
      </ul>
      <DialogFooter><Button type="button" onClick={onClose}>Entendi</Button></DialogFooter>
    </>
  );
}
