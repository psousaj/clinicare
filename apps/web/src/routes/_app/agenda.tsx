import { useQuery } from '@tanstack/react-query';
import { createFileRoute } from '@tanstack/react-router';
import { CalendarDays, CalendarOff, MessageCircle } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { z } from 'zod';
import { Textarea } from '@/components/ui/textarea';
import { Button } from '@/components/ui/button';
import { AppointmentDialog } from '@/components/dialogs';
import { CalendarView, type VisiblePeriod } from '@/components/CalendarView';
import { ScheduleBlockDialog } from '@/components/agenda/ScheduleBlockDialog';
import { ScheduleBlockList } from '@/components/agenda/ScheduleBlockList';
import { QueryError } from '@/components/QueryState';
import { ApiError } from '@/lib/api';
import { timeIn } from '@/lib/civilDate';
import { CLINIC_TIME_ZONE, clinicToday } from '@/lib/finance';
import { statusLabel, statusTone } from '@/lib/format';
import { Field } from '@/components/Field';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ConfirmationsPanel } from '@/components/whatsapp/ConfirmationsPanel';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { useEntitlements } from '@/lib/entitlements';
import { usePermissions } from '@/lib/permissions';
import { NO_PROFESSIONAL, useProfessionals } from '@/lib/professionals';
import { ARRIVAL_REGISTERED, appointmentsBetweenQuery, appointmentsQuery, appointmentsSinceQuery, patientsQuery, followupsQuery, proceduresQuery, useNoShowAppointment } from '@/lib/queries';
import { useUndoArrival } from '@/lib/reception';
import type { Appointment } from '@/lib/schemas';
import { agendaGrid, blocksFor, placeBlocks, scheduleBlocksQuery, type ScheduleBlock } from '@/lib/schedule-blocks';

export const Route = createFileRoute('/_app/agenda')({
  staticData: { access: 'schedule' },
  // No endereço, para a lista continuar aberta se o celular recarregar a página na volta do WhatsApp.
  validateSearch: z.object({
    aba: z.enum(['confirmar']).optional().catch(undefined),
    /** Dia do agendamento sem registro mais antigo: a lista padrão só volta 7 dias. */
    vencidos: z.iso.date().optional().catch(undefined),
  }),
  component: AgendaPage,
});

function AgendaPage() {
  const { aba, vencidos } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <Tabs value={aba ?? 'semana'} onValueChange={(value) => { void navigate({ search: { aba: value === 'confirmar' ? value : undefined } }); }} className="items-stretch">
      <TabsList aria-label="Seções da agenda">
        <TabsTrigger value="semana"><CalendarDays aria-hidden="true" /> Semana</TabsTrigger>
        <TabsTrigger value="confirmar"><MessageCircle aria-hidden="true" /> Confirmar próximos</TabsTrigger>
      </TabsList>
      <TabsContent value="semana"><WeekAgenda overdueSince={vencidos} /></TabsContent>
      <TabsContent value="confirmar"><ConfirmationsPanel /></TabsContent>
    </Tabs>
  );
}

const HEADING = 'agenda-titulo';

function WeekAgenda({ overdueSince }: { overdueSince?: string }) {
  // A lista dos sem registro tem período próprio; a grade pede o que está à vista (`onScreen`).
  const recent = useQuery({ ...appointmentsQuery, enabled: !overdueSince }), since = useQuery({ ...appointmentsSinceQuery(overdueSince ?? ''), enabled: !!overdueSince });
  const appointments = overdueSince ? since : recent;
  const patients = useQuery(patientsQuery), followups = useQuery(followupsQuery), procedures = useQuery(proceduresQuery);
  const { has } = useEntitlements();
  const { can, account } = usePermissions(), canConfirm = can('clinical');
  const professionals = useProfessionals();
  const noShowAppointment = useNoShowAppointment(), undoArrival = useUndoArrival();
  const [attendedBy, setAttendedBy] = useState('all');
  const [selection, setSelection] = useState<{ start: string; end: string } | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [period, setPeriod] = useState<VisiblePeriod | null>(null);
  const onScreen = useQuery({ ...appointmentsBetweenQuery(period ?? { from: '', to: '' }), enabled: !!period });
  const blocks = useQuery({ ...scheduleBlocksQuery(period ?? { from: '', to: '' }), enabled: !!period });
  const loading = onScreen.isPending || blocks.isPending, today = clinicToday();
  const [grid, setGrid] = useState(() => agendaGrid({ from: today, to: today }, [], [], today));
  const [blockDialog, setBlockDialog] = useState<{ block: ScheduleBlock | null } | null>(null);
  const [reasons, setReasons] = useState<Record<string, string>>({});
  function registerNoShow(id: string) {
    noShowAppointment.mutate({ id, reason: reasons[id]!.trim() }, {
      onSuccess: () => setReasons((current) => ({ ...current, [id]: '' })),
      onError: (error) => {
        if (!(error instanceof ApiError) || error.code !== ARRIVAL_REGISTERED) return;
        // A chegada foi registrada em outro computador depois que esta lista abriu.
        void appointments.refetch();
        void onScreen.refetch();
        toast.error('A chegada deste paciente foi registrada. Se ele não foi atendido, desfaça a chegada e registre a falta.', { id: ARRIVAL_REGISTERED, duration: 15_000, action: { label: 'Desfazer chegada', onClick: () => undoArrival.mutate(id) } });
      },
    });
  }
  const patientName = (id: string) => patients.data?.find((patient) => patient.id === id)?.fullName ?? 'Paciente';
  const procedureNames = (items: { procedureName: string; quantity: number }[] = []) => items.map((item) => (item.quantity > 1 ? `${item.procedureName} ×${item.quantity}` : item.procedureName));
  const canFilter = professionals.list.length > 1;
  // Quem saiu da lista (desativado enquanto a tela estava aberta) não deixa a agenda presa num filtro invisível.
  const activeFilter = canFilter && (attendedBy === 'none' || professionals.list.some((professional) => professional.id === attendedBy)) ? attendedBy : 'all';
  const inFilter = (appointment: Appointment) => activeFilter === 'all' || (appointment.professionalUserId ?? 'none') === activeFilter;
  const shown = (appointments.data ?? []).filter(inFilter);
  // Até o período chegar, a grade mostra os que já se conhecem, com o aviso de que faltam.
  const visible = (onScreen.data ?? appointments.data ?? []).filter(inFilter);
  const events = visible.map((appointment) => ({
    id: appointment.id,
    title: patientName(appointment.patientId),
    start: appointment.startsAt,
    end: appointment.endsAt,
    extendedProps: { patient: patientName(appointment.patientId), procedure: procedureNames(appointment.items).join(', ') || 'Procedimento', statusLabel: statusLabel(appointment.status), tone: statusTone(appointment.status), performed: appointment.status === 'confirmed', patientConfirmed: !!appointment.patientConfirmedAt && ['planned', 'rescheduled'].includes(appointment.status), fitIn: appointment.fitIn === true },
  }));
  const shownBlocks = blocksFor(blocks.data ?? [], activeFilter);
  // Enquanto carrega, a grade fica do tamanho em que estava; muda uma vez só, com tudo na mão.
  const fitted = loading || !period ? grid : agendaGrid(period, visible, shownBlocks, today);
  if (fitted.start !== grid.start || fitted.end !== grid.end || fitted.sunday !== grid.sunday) setGrid(fitted);
  // Quem atende costuma bloquear a própria agenda; quem filtrou a de alguém, a dela.
  const ownId = account.data?.role === 'professional' ? account.data.user.id : undefined;
  const blockFor = professionals.list.find(({ id }) => id === (activeFilter === 'all' ? ownId : activeFilter))?.id ?? '';
  const opened = [...onScreen.data ?? [], ...appointments.data ?? []].find((appointment) => appointment.id === openId) ?? null;
  const overdue = shown.filter((appointment) => ['planned', 'rescheduled'].includes(appointment.status) && new Date(appointment.endsAt) < new Date());
  return (
    <section className="panel">
      <div className="panel-header"><div><div className="section-kicker">{canFilter ? 'AGENDA DA EQUIPE' : 'AGENDA DO PROFISSIONAL'}</div><h2 id={HEADING} tabIndex={-1} className="outline-none">Semana de agendamentos</h2><p className="m-0 text-sm text-muted-foreground">Agendamentos passados aguardam confirmação do atendimento ou registro de falta.</p></div><div className="flex shrink-0 flex-wrap items-center gap-3">{overdue.length ? <span className="rounded-full bg-warning-soft px-2 py-1 text-xs">{overdue.length} sem baixa</span> : null}<Button type="button" variant="outline" onClick={() => setBlockDialog({ block: null })}><CalendarOff aria-hidden="true" /> Bloquear horário</Button></div></div>
      <QueryError query={appointments} />
      {overdueSince && appointments.isPending && <p role="status" className="text-sm text-foreground-quiet">Carregando os agendamentos sem registro…</p>}
      {overdueSince && appointments.isSuccess && overdue.length === 0 && <p role="status" className="text-sm text-foreground-quiet">{activeFilter === 'all' ? 'Tudo registrado: nenhum agendamento passado espera resposta.' : 'Nenhum agendamento sem registro nesta agenda.'}</p>}
      {canFilter && (
        <div className="mb-4 max-w-xs">
          <Field label="Mostrar agenda de">
            <NativeSelect value={activeFilter} onChange={(event) => setAttendedBy(event.target.value)}>
              <NativeSelectOption value="all">Toda a equipe</NativeSelectOption>
              {professionals.list.map((professional) => <NativeSelectOption key={professional.id} value={professional.id}>{professional.name}</NativeSelectOption>)}
              <NativeSelectOption value="none">{NO_PROFESSIONAL}</NativeSelectOption>
            </NativeSelect>
          </Field>
        </div>
      )}
      {overdue.length > 0 && <section aria-label="Agendamentos vencidos" className="mb-4 rounded-xl border border-warning-border bg-warning-soft/50 p-4">
        <div className="mb-3"><h3 className="m-0 text-sm font-semibold">Aconteceu ou faltou?</h3><p className="m-0 mt-1 text-xs text-muted-foreground">{canConfirm ? 'Escolha se o atendimento aconteceu ou registre o motivo da falta.' : 'Registre o motivo da falta, se houve. A confirmação do atendimento é feita por quem atende.'}</p></div>
        <div className="grid gap-3">{overdue.map((appointment) => {
          const linkedFollowupIds = appointment.items.flatMap((item) => item.followupId ? [item.followupId] : []);
          const followupLookupUnresolved = linkedFollowupIds.length > 0 && (
            !followups.isSuccess || linkedFollowupIds.some((id) => !followups.data?.some((followup) => followup.id === id))
          );
          const eventFrozen = !has('events') && (
            followupLookupUnresolved
            || linkedFollowupIds.some((id) => followups.data?.some((followup) => followup.id === id && followup.offerType === 'event'))
          );
          return <article key={appointment.id} className="grid gap-2 rounded-lg border border-border bg-card p-3 sm:grid-cols-[1fr_1fr_auto] sm:items-center">
          <div><strong className="text-sm">{patientName(appointment.patientId)}</strong><p className="m-0 text-xs text-muted-foreground">{new Date(appointment.startsAt).toLocaleString('pt-BR')} · {procedureNames(appointment.items).join(', ')}</p><p className="m-0 text-xs text-muted-foreground">{professionals.nameOf(appointment.professionalUserId, appointment.professionalName)}</p>{eventFrozen && <p className="m-0 mt-1 text-xs text-warning-ink" role="status">Agendamento de evento congelado. Confirmação e falta exigem Pró.</p>}{appointment.arrivedAt && <p className="m-0 mt-1 text-xs">Chegou às {timeIn(appointment.arrivedAt, CLINIC_TIME_ZONE)}. Para registrar falta, <button type="button" className="text-button inline p-0" disabled={undoArrival.isPending} aria-label={`desfaça a chegada de ${patientName(appointment.patientId)}`} onClick={() => undoArrival.mutate(appointment.id)}>desfaça a chegada</button>.</p>}</div>
          <Textarea aria-label={`Motivo da falta — ${patientName(appointment.patientId)}`} rows={2} placeholder="Se faltou, descreva o motivo…" value={reasons[appointment.id] ?? ''} disabled={eventFrozen} onChange={(event) => setReasons((current) => ({ ...current, [appointment.id]: event.target.value }))} />
          <div className="flex flex-wrap gap-2 sm:flex-col"><Button type="button" size="sm" disabled={eventFrozen} onClick={() => { setSelection(null); setOpenId(appointment.id); }}>{canConfirm ? 'Confirmar atendimento' : 'Abrir agendamento'}</Button><Button type="button" size="sm" variant="outline" disabled={eventFrozen || !!appointment.arrivedAt || !reasons[appointment.id]?.trim() || noShowAppointment.isPending} onClick={() => registerNoShow(appointment.id)}>Registrar falta</Button></div>
        </article>;
        })}</div>
      </section>}
      {onScreen.isError && <p role="alert" className="section-note block">Os agendamentos deste período não carregaram. Um horário vazio na grade pode estar ocupado. <button type="button" className="text-button inline-flex" onClick={() => void onScreen.refetch()}>Tentar novamente</button></p>}
      {/* Sem a lista, um horário bloqueado pareceria livre. */}
      <QueryError query={blocks} />
      <CalendarView
        events={events}
        blocks={placeBlocks(shownBlocks)}
        grid={fitted}
        loading={loading}
        incomplete={onScreen.isError || blocks.isError}
        onOpenBlock={(block) => setBlockDialog({ block })}
        onPeriodChange={(next) => setPeriod((current) => current?.from === next.from && current.to === next.to ? current : next)}
        onSelect={(range) => { setOpenId(null); setSelection({ start: range.startStr, end: range.endStr }); }}
        onDateClick={(click) => { const end = new Date(click.date.getTime() + 60 * 60000); setOpenId(null); setSelection({ start: click.date.toISOString(), end: end.toISOString() }); }}
        onSlotClick={(date) => { const end = new Date(date.getTime() + 60 * 60000); setOpenId(null); setSelection({ start: date.toISOString(), end: end.toISOString() }); }}
        onOpen={(event) => setOpenId(event.event.id)}
      />
      <ScheduleBlockList occurrences={shownBlocks} grid={fitted} title={period?.from === period?.to ? 'Bloqueios do dia' : 'Bloqueios da semana'} onOpen={(block) => setBlockDialog({ block })} />
      {blockDialog && <ScheduleBlockDialog block={blockDialog.block} professionalId={blockFor} headingId={HEADING} onClose={() => setBlockDialog(null)} />}
      <AppointmentDialog open={!!selection || !!opened} selection={selection} appointment={opened} patients={patients.data ?? []} followups={followups.data ?? []} procedures={procedures.data ?? []} onClose={() => { setSelection(null); setOpenId(null); }} />
    </section>
  );
}
