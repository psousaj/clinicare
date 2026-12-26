import { Link, useNavigate } from '@tanstack/react-router';
import { useCallback, useEffect, useId, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, ChevronsUpDown, CircleCheckBig, Search, UserCheck } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { StatusBadge } from '@/components/StatusBadge';
import { Field, FormDialog } from '@/components/FormDialog';
import { AnamnesisAlerts } from '@/components/patient/AnamnesisAlerts';
import { DatePicker, TimePicker } from '@/components/pickers';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { appointmentForm, followupForm, parseForm, paymentForm } from '@/lib/forms';
import { useEntitlements } from '@/lib/entitlements';
import { ApiError } from '@/lib/api';
import { civil, dayAfter, paymentMethods } from '@/lib/finance';
import { parseReais } from '@/lib/money';
import { appointmentPaid, followupBalance, isStandaloneCharge } from '@/lib/payments';
import { comboOutOfValidity, hiddenCombosText } from '@/lib/planOffers';
import { suggestedAmount } from '@/lib/receivables';
import { usePermissions } from '@/lib/permissions';
import { COMBO_OUT_OF_VALIDITY, followupsQuery, isScheduleConflict, PROFESSIONAL_PROFILE_REQUIRED, useConfirmAppointment, useCreateAppointment, useCreateFollowup, useCreatePayment, useDeleteAppointment, useUpdateAppointment, type PaymentInput } from '@/lib/queries';
import type { Appointment, EventOffer, Followup, Combo, Patient, Plan, Procedure } from '@/lib/schemas';
import { currency, dateTime, offerLabel, statusLabel, statusTone } from '@/lib/format';
import { StandardPlanNotice } from '@/components/StandardPlanNotice';
import { ProPlanNotice } from '@/components/ProPlanNotice';
import { ProfessionalName, ProfessionalSelect } from '@/components/ProfessionalSelect';

const PaymentMethodOptions = () => <>{Object.entries(paymentMethods).map(([value, label]) => <NativeSelectOption key={value} value={value}>{label}</NativeSelectOption>)}</>;

type Selection = { start: string; end: string };
type PlannedItem = { followupItemId?: string; procedureId?: string; quantity: number };

const minutesBetween = (start: string, end: string) => Math.round((new Date(end).getTime() - new Date(start).getTime()) / 60000);

/** Até quanto um fim "antes" do início ainda é uma sessão que passa da meia-noite, e não um engano. */
const OVERNIGHT_LIMIT_MINUTES = 12 * 60;
/** A sessão digitada em um dia e dois horários. O fim passa para o dia seguinte só quando for plausível. */
function typedSession(date: string, start: string, end: string) {
  const next = dayAfter(date, 1);
  const overnight = end <= start && minutesBetween(`${date}T${start}`, `${next}T${end}`) <= OVERNIGHT_LIMIT_MINUTES;
  const session = { start: `${date}T${start}`, end: `${overnight ? next : date}T${end}` };
  return { startsAt: new Date(session.start).toISOString(), endsAt: new Date(session.end).toISOString(), minutes: minutesBetween(session.start, session.end), endsOn: overnight ? next : null };
}
function OvernightNote({ date, start, end }: { date: string | undefined; start: string | undefined; end: string | undefined }) {
  const endsOn = date && start && end ? typedSession(date, start, end).endsOn : null;
  return endsOn && <p role="status" className="m-0 -mt-2 text-sm text-foreground-quiet">Termina no dia seguinte, {civil(endsOn)}.</p>;
}
const sessionText = (start: string, end: string) => `${new Date(start).toLocaleString('pt-BR')} – ${new Date(end).toLocaleTimeString('pt-BR')}${localDate(start) === localDate(end) ? '' : ' do dia seguinte'}`;

// Sem `selection` (ex.: botão da visão geral) o horário é escolhido no próprio formulário.
const localDate = (value: string) => { const date = new Date(value); return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`; };
const localTime = (value: string) => { const date = new Date(value); return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`; };

export function AppointmentDialog({ open, selection, appointment, patientId, patients, followups, procedures, onClose }: { open: boolean; selection?: Selection | null; appointment?: Appointment | null; patientId?: string; patients: Patient[]; followups: Followup[]; procedures: Procedure[]; onClose: () => void }) {
  const { has } = useEntitlements();
  const canConfirm = usePermissions().can('clinical');
  const navigate = useNavigate(), queryClient = useQueryClient();
  const followupsLookup = useQuery(followupsQuery);
  const create = useCreateAppointment(), update = useUpdateAppointment(), remove = useDeleteAppointment(), confirm = useConfirmAppointment();
  const createPayment = useCreatePayment();
  // O que já entrou neste atendimento, pela agenda: vale também depois de recarregar a página.
  const paidCents = (appointment?.payments ?? []).reduce((sum, payment) => sum + payment.amountCents, 0);
  const [date, setDate] = useState<string>(), [start, setStart] = useState<string>(), [end, setEnd] = useState<string>();
  const [selectedItemIds, setSelectedItemIds] = useState<string[]>([]);
  const [paymentStep, setPaymentStep] = useState(false), [paymentAmount, setPaymentAmount] = useState(''), [paymentMethod, setPaymentMethod] = useState<PaymentInput['method']>('pix');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [professionalId, setProfessionalId] = useState('');
  /** Horário ocupado (409). `retry` reenvia o que foi recusado, agora como encaixe; sem ele, a recusa veio da confirmação. */
  const [conflict, setConflict] = useState<{ message: string; retry?: () => Promise<unknown> } | null>(null);
  // O aviso é do horário recusado: mudar o que será enviado o tira da tela.
  const clearConflict = useCallback(() => setConflict(null), []);
  useEffect(clearConflict, [clearConflict, date, start, end, professionalId]);
  const linkedFollowupIds = appointment?.items.flatMap((item) => item.followupId ? [item.followupId] : []) ?? [];
  const eventFollowupLookupUnresolved = linkedFollowupIds.length > 0 && (
    !followupsLookup.isSuccess
    || linkedFollowupIds.some((id) => !followupsLookup.data?.some((followup) => followup.id === id))
  );
  const appointmentFrozen = !has('events') && !!appointment && (
    eventFollowupLookupUnresolved
    || linkedFollowupIds.some((id) => followupsLookup.data?.some((followup) => followup.id === id && followup.offerType === 'event'))
  );
  // Confirmado já é atendimento realizado: a API recusa (409) mudar horário, itens ou quem atende.
  const confirmed = appointment?.status === 'confirmed';
  const locked = appointmentFrozen || confirmed;
  const professionalChanged = !!appointment && professionalId !== (appointment.professionalUserId ?? '');
  useEffect(() => {
    setConfirmDelete(false); setConflict(null);
    setProfessionalId(appointment?.professionalUserId ?? '');
    setPaymentStep(false); setPaymentAmount('');
    if (!appointment) { setDate(undefined); setStart(undefined); setEnd(undefined); setSelectedItemIds([]); return; }
    setDate(localDate(appointment.startsAt)); setStart(localTime(appointment.startsAt)); setEnd(localTime(appointment.endsAt));
    setSelectedItemIds(appointment.items.filter((item) => item.confirmationStatus !== 'deselected').map((item) => item.id));
  }, [appointment?.id, open]);
  // Entrou um pagamento: o formulário dele se fecha, e um complemento só vai por nova escolha.
  useEffect(() => { setPaymentStep(false); setPaymentAmount(''); }, [paidCents]);
  const description = appointment
    ? sessionText(appointment.startsAt, appointment.endsAt)
    : selection ? sessionText(selection.start, selection.end) : 'Escolha o paciente, o horário e o que será realizado na sessão.';
  const selectedFollowupIds = appointment ? [...new Set(appointment.items.filter((item) => selectedItemIds.includes(item.id) && item.followupId).map((item) => item.followupId!))] : [];
  const unpaidFollowups = selectedFollowupIds.map((id) => followups.find((followup) => followup.id === id)).filter((followup): followup is Followup => !!followup).map((followup) => ({ followup, due: followupBalance(followup)?.due ?? 0 })).filter(({ due }) => due > 0);
  const sendOrOfferFitIn = (send: (fitIn?: true) => Promise<unknown>) => {
    setConflict(null);
    return send().catch((error: unknown) => {
      if (isScheduleConflict(error)) setConflict({ message: error.message, retry: () => send(true) });
      throw error;
    });
  };
  const confirmSelected = async (fitIn?: true) => {
    if (!appointment) return;
    if (appointmentFrozen) throw new Error('Agendamento congelado: confirmação exige Pró.');
    const parsedAmount = Number(paymentAmount.replace(',', '.'));
    if (paymentStep && paymentAmount.trim() && (!Number.isFinite(parsedAmount) || parsedAmount < 0)) throw new Error('Informe um valor válido ou deixe zero para registrar depois.');
    const amountCents = Math.round(parsedAmount * 100);
    // Quem atende precisa estar gravado antes: é o profissional do agendamento que fica no atendimento. E antes do
    // pagamento: a agenda dele pode estar ocupada, e tentar de novo não pode cobrar duas vezes.
    if (professionalChanged) await update.mutateAsync({ id: appointment.id, professionalUserId: professionalId || null, fitIn });
    if (paymentStep && amountCents > 0) {
      const target = unpaidFollowups[0];
      if (!target || amountCents > target.due) throw new Error('O valor não pode exceder o saldo do acompanhamento.');
      const { repeated } = await createPayment.mutateAsync({ followupId: target.followup.id, amountCents, method: paymentMethod, ...appointmentPaid(appointment, target.followup) });
      // Era o reenvio de um que já estava na tela, e nada novo entrou: quem confirma precisa ver isso antes.
      if (repeated) return;
    }
    const cached = () => queryClient.getQueryData(followupsQuery.queryKey);
    const before = cached();
    await confirm.mutateAsync({ id: appointment.id, selectedItemIds });
    // A lista já foi relida: as cobranças dos avulsos realizados agora. Sem a permissão de pagamentos não há saldo, nem aviso.
    const created = before ? cached()?.filter(({ id }) => !before.some((known) => known.id === id)) ?? [] : [];
    const due = created.filter((followup) => followup.patientId === appointment.patientId && isStandaloneCharge(followup)).reduce((sum, charge) => sum + (followupBalance(charge)?.due ?? 0), 0);
    const patientName = patients.find(({ id }) => id === appointment.patientId)?.fullName;
    if (due > 0) toast(`Falta receber ${currency(due)}${patientName ? ` de ${patientName}` : ''} pelo atendimento avulso.`, { duration: 15_000, action: { label: 'Cobrar', onClick: () => void navigate({ to: '/financeiro', search: { q: patientName, filter: 'pending' } }) } });
    onClose();
  };
  const confirmAttendance = (fitIn?: true) => {
    setConflict(null);
    confirmSelected(fitIn).catch((error: Error) => { if (isScheduleConflict(error)) setConflict({ message: error.message }); else toast.error(error.message, { id: error.message }); });
  };
  const fitIn = () => {
    if (!conflict?.retry) return confirmAttendance(true);
    // Outra falha já foi avisada pelo hook; o aviso do horário continua, com o digitado.
    conflict.retry().then(onClose, () => undefined);
  };
  const saving = create.isPending || update.isPending || confirm.isPending || createPayment.isPending;
  const actions = appointment && !locked ? (
    confirmDelete ? <><Button type="button" variant="outline" onClick={() => setConfirmDelete(false)}>Manter</Button><Button type="button" variant="destructive" disabled={remove.isPending} onClick={() => remove.mutateAsync(appointment.id).then(onClose)}>Confirmar exclusão</Button></>
      : <Button type="button" variant="destructive" onClick={() => setConfirmDelete(true)}>Excluir agendamento</Button>
  ) : undefined;
  return (
    <FormDialog
      open={open}
      onOpenChange={(next) => !next && onClose()}
      title={appointment ? confirmed ? 'Atendimento realizado' : 'Editar agendamento' : 'Novo agendamento'}
      wide
      submitLabel={appointment ? 'Salvar alterações' : 'Agendar'}
      submitDisabled={locked}
      description={description}
      actions={actions}
      onSubmit={(form) => {
        if (appointment) {
          if (appointmentFrozen) throw new Error('Agendamento congelado: alterações exigem Pró.');
          if (confirmed) throw new Error('Atendimento realizado: horário e profissional não mudam mais.');
          if (!date || !start || !end) throw new Error('Informe a data e os horários de início e fim.');
          const { startsAt, endsAt } = typedSession(date, start, end);
          if (new Date(endsAt) <= new Date(startsAt)) throw new Error('O horário final deve ser depois do início.');
          return sendOrOfferFitIn((fitIn) => update.mutateAsync({ id: appointment.id, startsAt, endsAt, ...(professionalChanged && { professionalUserId: professionalId || null }), fitIn }));
        }
        const { patientId: patient } = parseForm(appointmentForm, form);
        const items = JSON.parse(String(form.get('items') ?? '[]')) as PlannedItem[];
        let startsAt = selection?.start, endsAt = selection?.end;
        if (!selection) {
          const date = String(form.get('date') ?? ''), start = String(form.get('start') ?? ''), end = String(form.get('end') ?? '');
          if (!date || !start || !end) throw new Error('Informe a data e os horários de início e fim.');
          ({ startsAt, endsAt } = typedSession(date, start, end));
        }
        if (new Date(endsAt!) <= new Date(startsAt!)) throw new Error('O horário final deve ser depois do início.');
        if (!items.length) throw new Error('Escolha ao menos um procedimento para a sessão.');
        return sendOrOfferFitIn((fitIn) => create.mutateAsync({ patientId: patient, items, startsAt: new Date(startsAt!).toISOString(), endsAt: new Date(endsAt!).toISOString(), status: 'planned', ...(professionalId && { professionalUserId: professionalId }), fitIn }));
      }}
    >
      {appointment ? (
        <>
          {appointmentFrozen && <p role="status" className="m-0 rounded-lg border border-warning-border bg-warning-soft p-3 text-sm text-warning-ink">Agendamento congelado: alterações, exclusão e confirmação exigem Pró. O histórico foi preservado.</p>}
          {confirmed && <p role="status" className="m-0 rounded-lg border border-border bg-muted p-3 text-sm">O atendimento já foi confirmado. Horário, procedimentos e quem atende não podem mais ser alterados.</p>}
          <div role="group" aria-label="Situação do agendamento" className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <StatusBadge tone={statusTone(appointment.status)} icon={confirmed ? <CircleCheckBig className="size-3" aria-hidden="true" /> : undefined}>{statusLabel(appointment.status)}</StatusBadge>
            {appointment.fitIn && <StatusBadge tone="neutral">Encaixe</StatusBadge>}
            {appointment.patientConfirmedAt && <><StatusBadge tone="neutral" icon={<UserCheck className="size-3" aria-hidden="true" />}>Confirmado pelo paciente</StatusBadge> <span>em {dateTime(appointment.patientConfirmedAt)}</span></>}
          </div>
          <Field label="Paciente"><div className="flex h-9 items-center rounded-lg border border-border bg-muted px-3 text-sm">{patients.find((patient) => patient.id === appointment.patientId)?.fullName ?? 'Paciente'}</div></Field>
          {canConfirm && !confirmed && <AnamnesisAlerts key={appointment.id} patientId={appointment.patientId} />}
          {locked
            ? <Field label="Quem atende"><div className="flex min-h-9 items-center rounded-lg border border-border bg-muted px-3 text-sm"><ProfessionalName userId={appointment.professionalUserId} recorded={appointment.professionalName} /></div></Field>
            : <ProfessionalSelect value={professionalId} onChange={setProfessionalId} recorded={professionalChanged ? null : appointment.professionalName} hint={!professionalId ? 'Sem escolha, o atendimento fica em nome de quem confirmar.' : undefined} />}
          <fieldset disabled={locked} className="m-0 grid gap-4 border-0 p-0 sm:grid-cols-3">
            <Field label="Data"><DatePicker value={date} onChange={setDate} /></Field>
            <Field label="Início"><TimePicker value={start} onChange={setStart} /></Field>
            <Field label="Fim"><TimePicker value={end} onChange={setEnd} /></Field>
          </fieldset>
          <OvernightNote date={date} start={start} end={end} />
          <div className="rounded-lg border border-border p-3"><div className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Procedimentos agendados</div><ul className="m-0 grid gap-1 text-sm">{appointment.items.map((item) => <li key={item.id} className="flex items-center gap-2">{canConfirm && <Checkbox checked={selectedItemIds.includes(item.id)} onCheckedChange={(checked) => setSelectedItemIds((current) => checked === true ? [...new Set([...current, item.id])] : current.filter((id) => id !== item.id))} disabled={locked || item.confirmationStatus === 'confirmed'} aria-label={`Selecionar ${item.procedureName}`} />} <span>{item.procedureName}{item.quantity > 1 ? ` ×${item.quantity}` : ''}</span> <StatusBadge tone={item.followupItemId ? 'neutral' : 'warning'}>{item.followupItemId ? 'Abate o plano' : 'Avulso'}</StatusBadge></li>)}</ul>
            {!locked && paidCents > 0 && <p role="status" className="m-0 mt-3 rounded-lg border border-solid border-border-accent bg-accent p-3 text-sm text-success-ink"><strong>{currency(paidCents)} já entrou neste atendimento.</strong>{canConfirm && ' Falta só confirmar.'}{canConfirm && unpaidFollowups[0] && ` Ainda há ${currency(unpaidFollowups[0].due)} a receber de ${unpaidFollowups[0].followup.offerName}.`}</p>}
            {canConfirm && !locked && (!paidCents || paymentStep) && unpaidFollowups.length > 0 && <div className="mt-3 grid gap-2 rounded-lg border border-warning-border bg-warning-soft p-3"><strong className="text-sm">{paidCents ? 'Complemento do pagamento' : 'Pagamento do acompanhamento pendente'}</strong><p className="m-0 text-xs text-muted-foreground">Saldo de {unpaidFollowups[0]!.followup.offerName}: {currency(unpaidFollowups[0]!.due)}. Informe o valor recebido agora ou deixe zero para registrar depois no Financeiro.</p><div className="grid gap-2 sm:grid-cols-2"><Field label="Valor recebido (R$)"><Input aria-label="Valor recebido do plano" inputMode="decimal" value={paymentAmount} onChange={(event) => setPaymentAmount(event.target.value)} placeholder="0,00" /></Field><Field label="Forma de pagamento"><NativeSelect aria-label="Forma de pagamento da confirmação" value={paymentMethod} onChange={(event) => setPaymentMethod(event.target.value as typeof paymentMethod)}><PaymentMethodOptions /></NativeSelect></Field></div></div>}
            {canConfirm && !locked && appointment.items.some((item) => !item.followupItemId && selectedItemIds.includes(item.id)) && <p className="m-0 mt-3 text-xs text-muted-foreground">Ao confirmar, cada avulso gera uma cobrança com o preço do procedimento.</p>}
            {!canConfirm && !locked && <p className="m-0 mt-3 text-xs text-muted-foreground">A confirmação do atendimento é feita por quem atende. Você pode remarcar, trocar quem atende ou excluir o agendamento.</p>}
            {canConfirm && !locked && <div className="mt-3 flex flex-wrap gap-2">{!paidCents && unpaidFollowups.length > 0 && !paymentStep ? <Button type="button" disabled={appointment.status !== 'planned' && appointment.status !== 'rescheduled'} onClick={() => setPaymentStep(true)}>Continuar para pagamento</Button> : <Button type="button" disabled={saving || appointment.status !== 'planned' && appointment.status !== 'rescheduled'} onClick={() => confirmAttendance()}>{paymentStep ? 'Registrar e confirmar atendimento' : 'Confirmar atendimento'}</Button>}{paidCents > 0 && unpaidFollowups.length > 0 && !paymentStep && <Button type="button" variant="outline" disabled={saving} onClick={() => setPaymentStep(true)}>Receber complemento</Button>}{paymentStep && <Button type="button" variant="outline" disabled={saving} onClick={() => { setPaymentAmount(''); setPaymentStep(false); }}>Voltar</Button>}</div>}</div>
        </>
      ) : (
        <>
          <AppointmentFields selection={selection} lockedPatientId={patientId} patients={patients} followups={followups} procedures={procedures} onEdit={clearConflict} />
          <ProfessionalSelect value={professionalId} onChange={setProfessionalId} />
        </>
      )}
      {conflict && (
        <div ref={showInView} role="alert" className="grid justify-items-start gap-3 rounded-lg border border-solid border-warning-border bg-warning-soft p-3 text-sm text-warning-ink">
          <p className="m-0"><strong>{conflict.message}</strong> Nada foi salvo. Escolha outro horário ou outro profissional, ou marque mesmo assim, como encaixe.</p>
          <Button type="button" variant="outline" disabled={saving} onClick={fitIn}>{conflict.retry ? 'Marcar como encaixe' : 'Marcar como encaixe e confirmar'}</Button>
        </div>
      )}
    </FormDialog>
  );
}

/** Num diálogo comprido, o aviso pode nascer fora da vista. */
const showInView = (element: HTMLElement | null) => element?.scrollIntoView?.({ block: 'nearest' });

// Monta a sessão: procedimentos avulsos e sessões dos acompanhamentos do paciente, limitados pelos minutos do horário.
function AppointmentFields({ selection, lockedPatientId, patients, followups, procedures, onEdit }: { selection?: Selection | null; lockedPatientId?: string; patients: Patient[]; followups: Followup[]; procedures: Procedure[]; onEdit: () => void }) {
  const { has } = useEntitlements();
  // A API exige `appointments.followup_sessions` para sessões de acompanhamento e `events` para as de evento.
  const canUsePremiumFollowups = has('appointments.followup_sessions');
  const canUseEventFollowups = has('appointments.followup_sessions') && has('events');
  const canSeeClinical = usePermissions().can('clinical');
  const [patientId, setPatientId] = useState(lockedPatientId ?? patients[0]?.id ?? '');
  const [patientPickerOpen, setPatientPickerOpen] = useState(false), [patientQuery, setPatientQuery] = useState('');
  const [date, setDate] = useState<string>(), [start, setStart] = useState<string>(), [end, setEnd] = useState<string>();
  const [quantities, setQuantities] = useState<Record<string, number>>({});
  useEffect(onEdit, [onEdit, patientId, date, start, end, quantities]);
  const capacity = selection ? minutesBetween(selection.start, selection.end) : date && start && end ? typedSession(date, start, end).minutes : 0;
  const minutesOf = (procedureId?: string | null) => procedures.find((procedure) => procedure.id === procedureId)?.durationMinutes ?? 60;
  const minutesOfItem = (item: { procedureId?: string | null; durationMinutes?: number | null }) => item.durationMinutes ?? minutesOf(item.procedureId);
  const patientFollowups = followups.filter((followup) =>
    followup.patientId === patientId &&
    ((followup.offerType === 'event' && canUseEventFollowups) ||
      ((followup.offerType === 'combo' || followup.offerType === 'plan' || followup.offerType === 'quote') && canUsePremiumFollowups) ||
      followup.offerType === 'procedure'));
  const blockedStandalone = new Set(patientFollowups.filter((followup) => followup.offerType === 'procedure' && followup.blocked).flatMap((followup) => followup.items.map((item) => item.procedureId)));
  const mine = patientFollowups.filter((followup) => followup.offerType !== 'procedure').map((followup) => ({ ...followup, items: followup.items.filter((item) => !item.cancelledAt && item.sessionsPerformed < item.sessionsTotal) })).filter((followup) => followup.items.length > 0);
  const contractedProcedureIds = new Set(mine.flatMap((followup) => followup.items.map((item) => item.procedureId).filter(Boolean)));
  const avulsos = procedures.filter((procedure) => procedure.active !== false && procedure.standalone !== false);
  const pending = patientFollowups.filter((followup) => followup.blocked).flatMap((followup) => followup.anamneses.filter((form) => form.required && !form.answered).map((form) => form.title));
  // Sem dado clínico, a API informa só que está bloqueado, não qual anamnese falta.
  const blockedOffers = canSeeClinical ? [] : [...new Set(patientFollowups.filter((followup) => followup.blocked && ['idle', 'active'].includes(followup.status ?? '')).map((followup) => followup.offerName))];
  const rows = [
    ...avulsos.map((procedure) => ({ key: `p:${procedure.id}`, minutes: minutesOf(procedure.id), max: 1 })),
    ...mine.flatMap((followup) => followup.items.map((item) => ({ key: `f:${item.id}`, minutes: minutesOfItem(item), max: item.sessionsTotal - item.sessionsPerformed }))),
  ];
  const used = rows.reduce((total, row) => total + (quantities[row.key] ?? 0) * row.minutes, 0);
  const left = capacity - used;
  const change = (key: string, quantity: number) => setQuantities((current) => ({ ...current, [key]: quantity }));
  const planned: PlannedItem[] = Object.entries(quantities).filter(([key, quantity]) => quantity > 0 && rows.some((row) => row.key === key)).map(([key, quantity]) => (key.startsWith('f:') ? { followupItemId: key.slice(2), quantity } : { procedureId: key.slice(2), quantity }));
  const fits = (minutes: number) => minutes <= left;
  return (
    <>
      <input type="hidden" name="items" value={JSON.stringify(planned)} />
      <Field label="Paciente">
        {lockedPatientId ? (
          <>
            <input type="hidden" name="patientId" value={lockedPatientId} />
            <div className="flex h-9 items-center rounded-lg border border-border bg-muted px-3 text-sm">{patients.find((patient) => patient.id === lockedPatientId)?.fullName}</div>
          </>
        ) : (
          <>
          <input type="hidden" name="patientId" value={patientId} required />
          <Popover open={patientPickerOpen} onOpenChange={(open) => { setPatientPickerOpen(open); if (!open) setPatientQuery(''); }}>
            <PopoverTrigger asChild>
              <Button type="button" variant="outline" role="combobox" aria-expanded={patientPickerOpen} aria-label="Paciente" className="w-full justify-between font-normal">
                {patients.find((patient) => patient.id === patientId)?.fullName ?? 'Selecione o paciente'}
                <ChevronsUpDown className="size-4 text-muted-foreground" />
              </Button>
            </PopoverTrigger>
            <PopoverContent align="start" className="w-[var(--radix-popover-trigger-width)] p-2">
              <label className="mb-2 flex items-center gap-2 rounded-md border border-border px-2">
                <Search className="size-4 text-muted-foreground" />
                <input autoFocus className="h-9 min-w-0 flex-1 border-0 bg-transparent text-sm outline-none" placeholder="Buscar paciente por nome" aria-label="Buscar paciente" value={patientQuery} onChange={(event) => setPatientQuery(event.target.value)} />
              </label>
              <div role="listbox" aria-label="Pacientes" className="grid max-h-64 gap-1 overflow-y-auto">
                {patients.filter((patient) => patient.fullName.toLocaleLowerCase('pt-BR').includes(patientQuery.trim().toLocaleLowerCase('pt-BR'))).map((patient) => (
                  <button key={patient.id} type="button" role="option" aria-selected={patientId === patient.id} className="flex cursor-pointer items-center justify-between rounded-md border-0 bg-transparent px-2 py-2 text-left text-sm hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" onClick={() => { setPatientId(patient.id); setQuantities({}); setPatientPickerOpen(false); setPatientQuery(''); }}>
                    {patient.fullName}{patientId === patient.id && <Check aria-hidden="true" className="size-4 text-primary" />}
                  </button>
                ))}
                {patients.filter((patient) => patient.fullName.toLocaleLowerCase('pt-BR').includes(patientQuery.trim().toLocaleLowerCase('pt-BR'))).length === 0 && <p className="m-0 p-3 text-center text-sm text-muted-foreground">Nenhum paciente encontrado.</p>}
              </div>
            </PopoverContent>
          </Popover>
          </>
        )}
      </Field>
      {!selection && (
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Data"><DatePicker name="date" value={date} onChange={setDate} /></Field>
          <Field label="Início"><TimePicker name="start" value={start} onChange={setStart} /></Field>
          <Field label="Fim"><TimePicker name="end" value={end} onChange={setEnd} /></Field>
        </div>
      )}
      {!selection && <OvernightNote date={date} start={start} end={end} />}
      <div role="status" className="rounded-lg border border-border p-3">
        <div className="flex items-center justify-between text-sm">
          <strong>Tempo da sessão</strong>
          <span className={left < 0 ? 'font-semibold text-destructive' : 'text-muted-foreground'}>{capacity > 0 ? `${used} de ${capacity} min usados` : 'Defina o horário para ver o tempo disponível'}</span>
        </div>
        <div className="mt-2 h-2 overflow-hidden rounded-full bg-muted"><div className={left < 0 ? 'h-full rounded-full bg-destructive transition-[width] duration-300 ease-out' : 'h-full rounded-full bg-primary transition-[width] duration-300 ease-out'} style={{ width: `${capacity > 0 ? Math.min(100, (used / capacity) * 100) : 0}%` }} /></div>
      </div>
      {pending.length > 0 && <p role="alert" className="m-0 rounded-lg bg-warning-soft p-3 text-sm text-warning-ink">Procedimentos bloqueados por anamnese pendente ({pending.join(", ")}). Conclua na ficha do paciente para liberar o agendamento.</p>}
      {blockedOffers.length > 0 && <p role="alert" className="m-0 rounded-lg bg-warning-soft p-3 text-sm text-warning-ink">Ainda sem liberação para agendar: {blockedOffers.join(', ')}. Quem atende precisa concluir a anamnese ou a assinatura do contrato.</p>}
      <fieldset className="m-0 grid gap-2 border-0 border-l-4 border-primary p-3 pl-4">
        <legend className="px-1 text-sm font-semibold text-primary">Do acompanhamento <StatusBadge tone="success">ABATE SESSÕES</StatusBadge></legend>
        <p className="m-0 text-xs text-muted-foreground">Selecione aqui para usar uma sessão já contratada. A baixa acontece quando confirmar o atendimento.</p>
        {mine.length === 0 && <p className="m-0 text-sm text-muted-foreground">Nenhum combo ou plano ativo para este paciente.</p>}
        {mine.map((followup) => (
          <div key={followup.id} className="grid gap-1">
            <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{offerLabel(followup.offerType, followup.offerName)}</div>
            {followup.items.map((item) => {
              const key = `f:${item.id}`, minutes = minutesOfItem(item), quantity = quantities[key] ?? 0, max = item.sessionsTotal - item.sessionsPerformed;
              return (
                <div key={item.id} className="flex items-center gap-3 rounded-lg border border-border px-3 py-2.5">
                  <div className="flex-1 text-sm"><strong>{item.procedureName}</strong><div className="text-xs text-muted-foreground">{minutes} min por sessão · {item.sessionsPerformed}/{item.sessionsTotal} realizadas · abate do plano</div></div>
                  <Input aria-label={`Sessões de ${item.procedureName} (${followup.offerName}) — abate do plano`} className="w-20" type="number" min={0} max={Math.min(max, quantity + Math.floor(Math.max(left, 0) / minutes))} disabled={followup.blocked} value={quantity} onChange={(event) => change(key, Math.max(0, Math.min(max, Number(event.target.value) || 0)))} />
                </div>
              );
            })}
          </div>
        ))}
      </fieldset>
      <fieldset className="m-0 grid gap-2 border-0 border-l-4 border-warning-solid p-3 pl-4">
        <legend className="px-1 text-sm font-semibold text-warning-ink">Avulso <StatusBadge tone="warning">COBRADO À PARTE</StatusBadge></legend>
        <p className="m-0 text-xs text-muted-foreground">Selecione aqui para cobrar como avulso. A cobrança é criada quando o atendimento for confirmado. Isso <strong>não usa</strong> sessões do plano, mesmo que o procedimento tenha o mesmo nome.</p>
        {avulsos.length === 0 && <p className="m-0 text-sm text-muted-foreground">Nenhum procedimento avulso cadastrado.</p>}
        {avulsos.map((procedure) => {
          const key = `p:${procedure.id}`, minutes = minutesOf(procedure.id), checked = (quantities[key] ?? 0) > 0;
          const contracted = contractedProcedureIds.has(procedure.id);
          return (
            <Label key={procedure.id} className="cursor-pointer gap-3 rounded-lg border border-border px-3 py-2.5 transition-colors duration-150 hover:bg-muted/40">
              <Checkbox checked={checked} disabled={!checked && (!fits(minutes) || blockedStandalone.has(procedure.id))} onCheckedChange={(value) => change(key, value === true ? 1 : 0)} />
              <span className="flex-1 text-sm"><strong>{procedure.name}</strong> <span className="text-xs text-muted-foreground">· {minutes} min · avulso</span>
                {contracted && <span className="mt-0.5 block text-xs font-medium text-warning-ink">Também contratado no plano: marcar aqui faz avulso (não abate). Para abater, marque na seção do acompanhamento acima.</span>}
              </span>
            </Label>
          );
        })}
      </fieldset>
      {planned.length > 0 && (
        <div role="status" className="rounded-lg border border-border p-3">
          <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Resumo da sessão</div>
          <ul className="m-0 grid gap-1 pl-5 text-sm">
            {planned.map((entry) => {
              if (entry.followupItemId) {
                const found = patientFollowups.flatMap((followup) => followup.items.map((item) => ({ item, offerName: followup.offerName }))).find((candidate) => candidate.item.id === entry.followupItemId);
                return <li key={`f:${entry.followupItemId}`}>{found?.item.procedureName ?? 'Procedimento'} ×{entry.quantity} — <strong>abate do plano</strong>{found ? ` ${found.offerName}` : ''}</li>;
              }
              return <li key={`p:${entry.procedureId}`}>{procedures.find((procedure) => procedure.id === entry.procedureId)?.name ?? 'Procedimento'} ×{entry.quantity} — <strong>avulso (não abate)</strong></li>;
            })}
          </ul>
        </div>
      )}
    </>
  );
}

// Escolha uma oferta do catálogo (combo ou plano) para iniciar o acompanhamento do paciente.
export function NewFollowupDialog({ open, patientId, patients, combos, plans, events = [], onClose }: { open: boolean; patientId?: string; patients: Patient[]; combos: Combo[]; plans: Plan[]; events?: EventOffer[]; onClose: () => void }) {
  const create = useCreateFollowup();
  const navigate = useNavigate();
  const [profileRequired, setProfileRequired] = useState(false), [refusal, setRefusal] = useState<string | null>(null);
  const { has, isPending: entitlementsPending, isError: entitlementsError } = useEntitlements();
  // Combos e planos clínicos exigem a própria funcionalidade do catálogo mais `followups`; eventos exigem `events`.
  const canApplyCombos = has('followups') && has('catalog.combos');
  const canApplyPlans = has('followups') && has('catalog.clinical_plans');
  const canApplyStandardOffers = canApplyCombos || canApplyPlans;
  const canApplyEvents = has('events');
  useEffect(() => { if (open) { setProfileRequired(false); setRefusal(null); } }, [open]);
  return (
    <FormDialog
      open={open}
      onOpenChange={(next) => !next && onClose()}
      title="Novo acompanhamento"
      description="Escolha um combo, plano ou evento. Contratos e anamneses exigidos são gerados automaticamente. Procedimento avulso não precisa de acompanhamento: é só agendar."
      submitLabel="Iniciar"
      onSubmit={async (form) => {
        const { patientId: patient, offer } = parseForm(followupForm, form);
        const [offerType, offerId] = offer.split(':');
        setProfileRequired(false); setRefusal(null);
        await create.mutateAsync({ patientId: patient, offerType, offerId }).catch((error: unknown) => {
          if (error instanceof ApiError && error.code === PROFESSIONAL_PROFILE_REQUIRED) setProfileRequired(true);
          if (error instanceof ApiError && error.code === COMBO_OUT_OF_VALIDITY) setRefusal(error.message);
          throw error;
        });
        if (!patientId) await navigate({ to: '/pacientes/$patientId', params: { patientId: patient } });
      }}
    >
      {/* Sem combos nem planos aplicáveis, explica as funcionalidades que faltam (inclusive por exceção); com só um dos dois, avisa só da parte que falta; eventos têm aviso próprio. */}
      {/* Carregando ou com erro na assinatura, um único status/alerta; os demais avisos só aparecem com a assinatura carregada. */}
      {entitlementsPending || entitlementsError ? <StandardPlanNotice /> : (
        <>
          {!canApplyStandardOffers && <StandardPlanNotice feature={['followups', 'catalog.combos', 'catalog.clinical_plans']} />}
          {canApplyStandardOffers && !canApplyCombos && (
            <StandardPlanNotice feature={['followups', 'catalog.combos']} upsell="Combos estão disponíveis no Standard." unavailable="Combos não estão disponíveis para esta clínica." />
          )}
          {canApplyStandardOffers && !canApplyPlans && (
            <StandardPlanNotice feature={['followups', 'catalog.clinical_plans']} upsell="Planos clínicos estão disponíveis no Standard." unavailable="Planos clínicos não estão disponíveis para esta clínica." />
          )}
          {!canApplyEvents && <ProPlanNotice />}
        </>
      )}
      <OfferFields lockedPatientId={patientId} patients={patients} combos={canApplyCombos ? combos : []} plans={canApplyPlans ? plans : []} events={canApplyEvents ? events : []} />
      {refusal && <p role="alert" className="m-0 rounded-lg border border-solid border-warning-border bg-warning-soft p-3 text-sm text-warning-ink"><strong>{refusal}</strong> Nada foi criado. Escolha outra oferta, ou peça para ajustar as datas do combo em Procedimentos.</p>}
      {profileRequired && (
        <p role="alert" className="m-0 rounded-lg border border-warning-border bg-warning-soft p-3 text-sm text-warning-ink">
          Esta oferta gera contrato, e ele sai com o seu registro profissional. Nada foi criado ainda: complete o perfil e tente de novo.{' '}
          <Link to="/configuracoes" search={{ tab: 'identity' }} className="font-semibold underline">Completar meu perfil profissional</Link>
        </p>
      )}
    </FormDialog>
  );
}

function OfferFields({ lockedPatientId, patients, combos, plans, events }: { lockedPatientId?: string; patients: Patient[]; combos: Combo[]; plans: Plan[]; events: EventOffer[] }) {
  const [offer, setOffer] = useState('');
  const [type, id] = offer.split(':');
  const hiddenCombos = hiddenCombosText(combos), offered = combos.filter((combo) => combo.active !== false && !comboOutOfValidity(combo));
  const price = type === 'combo' ? (offered.find((item) => item.id === id)?.promotionalPriceCents ?? offered.find((item) => item.id === id)?.priceCents) : type === 'plan' ? plans.find((item) => item.id === id)?.priceCents : undefined;
  return (
    <>
      <Field label="Paciente">
        {lockedPatientId ? (
          <>
            <input type="hidden" name="patientId" value={lockedPatientId} />
            <div className="flex h-9 items-center rounded-lg border border-border bg-muted px-3 text-sm">{patients.find((patient) => patient.id === lockedPatientId)?.fullName}</div>
          </>
        ) : (
          <NativeSelect name="patientId" required>
            {patients.map((patient) => <NativeSelectOption key={patient.id} value={patient.id}>{patient.fullName}</NativeSelectOption>)}
          </NativeSelect>
        )}
      </Field>
      <Field label="Oferta">
        <NativeSelect name="offer" required value={offer} onChange={(event) => setOffer(event.target.value)}>
          <NativeSelectOption value="">Selecione…</NativeSelectOption>
          {offered.map((combo) => <NativeSelectOption key={combo.id} value={`combo:${combo.id}`}>{offerLabel('combo', combo.name)}</NativeSelectOption>)}
          {plans.map((plan) => <NativeSelectOption key={plan.id} value={`plan:${plan.id}`}>{offerLabel('plan', plan.name)}</NativeSelectOption>)}
          {events.filter((event) => event.active !== false).map((event) => <NativeSelectOption key={event.id} value={`event:${event.id}`}>{offerLabel('event', `${event.name} (${event.eventDate.split('-').reverse().join('/')})`)}</NativeSelectOption>)}
        </NativeSelect>
      </Field>
      {hiddenCombos && <p className="m-0 -mt-2 text-sm text-foreground-quiet">{hiddenCombos}</p>}
      {price !== undefined && <p className="m-0 text-sm text-muted-foreground">Valor: <strong className="text-foreground">{currency(price)}</strong></p>}
      {type === 'event' && <p className="m-0 text-xs text-muted-foreground">Entra com os Procedimentos do evento inteiros do dia; ajuste o que não for fazer pelo card de acompanhamento do paciente.</p>}
    </>
  );
}

/** Registrar um pagamento. Cada abertura começa do zero, com o saldo daquele momento. */
export function PaymentDialog({ followup, appointment, onClose }: { followup: Followup | null; appointment?: Appointment | undefined; onClose: () => void }) {
  return followup && <PaymentForm key={followup.id} followup={followup} appointment={appointment} onClose={onClose} />;
}

function PaymentForm({ followup, appointment, onClose }: { followup: Followup; appointment: Appointment | undefined; onClose: () => void }) {
  const create = useCreatePayment();
  const { received, due } = followupBalance(followup) ?? { received: 0, due: 0 };
  const [suggestion] = useState(() => suggestedAmount(followup));
  const [amount, setAmount] = useState((suggestion.cents / 100).toFixed(2)), [method, setMethod] = useState<PaymentInput['method']>('pix');
  // O valor entregue só serve para a conta do troco: nunca é enviado.
  const [handed, setHanded] = useState('');
  const hint = useId();
  const typed = method === 'cash' && handed.trim() !== '';
  const handedCents = parseReais(handed), change = handedCents === null ? null : handedCents - Math.round(Number(amount) * 100);
  return (
    <FormDialog
      open
      onOpenChange={(open) => !open && onClose()}
      title="Registrar pagamento"
      submitLabel="Registrar"
      submitDisabled={typed && (change === null || change < 0)}
      description={`${followup.offerName} · ${followup.offerType === 'event' ? 'realizado' : 'total'} ${currency(followup.priceCents)} · recebido ${currency(received)} · falta ${currency(due)}`}
      onSubmit={(form) => {
        const { amount, ...data } = parseForm(paymentForm, form);
        return create.mutateAsync({ ...data, followupId: followup.id, amountCents: amount, ...appointmentPaid(appointment, followup) });
      }}
    >
      <Field label="Valor recebido R$" name="amount" type="number" step="0.01" min="0.01" value={amount} onChange={(event) => setAmount(event.target.value)} required />
      {suggestion.reason !== 'all' && <p className="m-0 -mt-3 text-sm text-foreground-quiet">Começa com {suggestion.reason === 'overdue' ? 'o que está em atraso' : 'a próxima parcela'}. Mude se o paciente pagar outro valor.</p>}
      <Field label="Forma de pagamento">
        <NativeSelect name="method" value={method} onChange={(event) => setMethod(event.target.value as typeof method)}><PaymentMethodOptions /></NativeSelect>
      </Field>
      {method === 'credit_card' && <Field label="Parcelas no cartão" name="installments" type="number" min="1" defaultValue="1" />}
      {method === 'cash' && (
        <div className="grid gap-2">
          <Field label="Valor entregue R$" inputMode="decimal" autoComplete="off" placeholder="Ex.: 200,00" value={handed} onChange={(event) => setHanded(event.target.value)} aria-invalid={typed && (change === null || change < 0)} aria-describedby={hint} />
          <p id={hint} role="status" className="m-0 text-sm text-foreground-quiet">
            {!typed ? 'Digite quanto o paciente entregou para ver o troco. Se for o valor exato, deixe vazio.'
              : change === null ? <span className="text-destructive">Digite um valor, como 200,00.</span>
                : change < 0 ? <span className="text-destructive">Faltam {currency(-change)} para o valor recebido.</span>
                  : change === 0 ? 'Valor exato, sem troco.'
                    : <>Troco: <strong className="text-xl font-bold text-foreground tabular-nums">{currency(change)}</strong></>}
          </p>
        </div>
      )}
    </FormDialog>
  );
}

// Atendimento avulso: sem acompanhamento nem contrato, só registrar o procedimento realizado.
export function StandaloneAttendanceDialog({ open, patientId, procedures, onClose }: { open: boolean; patientId: string; procedures: Procedure[]; onClose: () => void }) {
  const navigate = useNavigate();
  const avulsos = procedures.filter((procedure) => procedure.active !== false && procedure.standalone !== false);
  return (
    <FormDialog
      open={open}
      onOpenChange={(next) => !next && onClose()}
      title="Atendimento avulso"
      description="Procedimento feito em uma única sessão, sem combo ou plano. A cobrança é criada quando você salvar o registro."
      submitLabel="Continuar"
      onSubmit={async (form) => {
        const procedureId = String(form.get('procedureId') ?? '');
        if (!procedureId) throw new Error('Escolha o procedimento.');
        await navigate({ to: '/pacientes/$patientId/avulso/$procedureId', params: { patientId, procedureId } });
      }}
    >
      <Field label="Procedimento">
        <NativeSelect name="procedureId" required>
          <NativeSelectOption value="">{avulsos.length ? 'Selecione…' : 'Nenhum procedimento avulso cadastrado'}</NativeSelectOption>
          {avulsos.map((procedure) => <NativeSelectOption key={procedure.id} value={procedure.id}>{procedure.name} · {currency(procedure.priceCents)}</NativeSelectOption>)}
        </NativeSelect>
      </Field>
    </FormDialog>
  );
}
