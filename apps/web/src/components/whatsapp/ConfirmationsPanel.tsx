import { fillMessageTemplate, whatsappUrl } from '@clinicare/config/whatsapp';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Copy, ExternalLink, MessageCircle, TriangleAlert, UserCheck } from 'lucide-react';
import { useId, useState } from 'react';
import { toast } from 'sonner';
import { CopyButton } from '@/components/CopyButton';
import { QueryError } from '@/components/QueryState';
import { StandardPlanNotice } from '@/components/StandardPlanNotice';
import { StatusBadge } from '@/components/StatusBadge';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { WhatsAppButton } from '@/components/whatsapp/WhatsAppButton';
import { ApiError } from '@/lib/api';
import { spokenDate, timeIn } from '@/lib/civilDate';
import { copyTextToClipboard } from '@/lib/clipboard';
import { useEntitlements } from '@/lib/entitlements';
import { usePermissions } from '@/lib/permissions';
import { NO_PROFESSIONAL } from '@/lib/professionals';
import { createConfirmationLink, keys, upcomingConfirmationsQuery } from '@/lib/queries';
import type { UpcomingConfirmation } from '@/lib/schemas';
import { firstName, phoneProblem, reserveTab, useMessageTemplate } from '@/lib/whatsapp';

const FEATURE = 'appointments.patient_confirmation';

// Agenda > Confirmar próximos: os agendamentos do dia que a API escolheu, com o link de cada paciente.
export function ConfirmationsPanel() {
  const list = useQuery(upcomingConfirmationsQuery);
  const { has, isPending } = useEntitlements();
  const { can, account } = usePermissions();
  const canSendLink = has(FEATURE);
  const { data } = list;
  const day = data && (data.isTomorrow ? 'amanhã' : spokenDate(data.date));
  const confirmed = data?.appointments.filter(({ confirmation }) => confirmation.status === 'confirmed').length ?? 0;
  return (
    <section className="grid gap-4" aria-label="Confirmar próximos">
      <div>
        <h2 className="m-0 font-display text-lg font-bold tracking-tight">{day ? `Confirmar ${day}` : 'Confirmar próximos'}</h2>
        {data && data.appointments.length > 0 && (
          <p className="m-0 mt-1 text-sm text-muted-foreground">
            {data.isTomorrow ? `${spokenDate(data.date)}. ` : 'Ninguém a confirmar amanhã: este é o próximo dia com agenda. '}
            {(canSendLink || confirmed > 0) && `${confirmed} de ${data.appointments.length} ${data.appointments.length === 1 ? 'paciente confirmou' : 'pacientes confirmaram'}.`}
          </p>
        )}
      </div>
      <StandardPlanNotice feature={FEATURE} upsell="O link para o paciente confirmar a presença está disponível no Standard e no Pró. Sem ele, você ainda pode lembrar cada paciente pelo WhatsApp." />
      {data?.whatsappAuto.dropped && (
        <div role="alert" className="flex items-start gap-2 rounded-lg border border-solid border-warning-border bg-warning-soft p-3 text-sm text-warning-ink">
          <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <p className="m-0"><strong>O WhatsApp da clínica desconectou.</strong> As confirmações não estão saindo automaticamente. Envie pelos botões abaixo.{' '}
            {can('clinic.manage') ? <Link to="/configuracoes" search={{ tab: 'whatsapp' }} className="font-medium text-inherit underline underline-offset-2">Reconectar em Configurações &gt; WhatsApp</Link> : account.data && 'Avise um administrador da clínica para reconectar.'}
          </p>
        </div>
      )}
      {data?.whatsappAuto.active && !data.whatsappAuto.dropped && <p className="m-0 text-sm">As confirmações são enviadas automaticamente pelo WhatsApp na véspera.</p>}
      <QueryError query={list} />
      {(list.isPending || (data && isPending)) && <p role="status" className="m-0 text-sm text-muted-foreground">Carregando agendamentos…</p>}
      {data && !isPending && data.appointments.length === 0 && <p className="m-0 text-sm text-muted-foreground">Nenhum agendamento a confirmar nos próximos 7 dias.</p>}
      {data && !isPending && data.appointments.length > 0 && (
        <ul className="m-0 grid list-none gap-3 p-0" aria-label={`Agendamentos de ${day}`}>
          {data.appointments.map((appointment) => <ConfirmationRow key={appointment.id} appointment={appointment} date={data.date} time={timeIn(appointment.startsAt, data.timeZone)} timeZone={data.timeZone} canSendLink={canSendLink} />)}
        </ul>
      )}
    </section>
  );
}

/** Mensagem gerada agora. O token só vem nesta resposta e fica só na memória desta tela. */
type ReadyMessage = { text: string; url: string | null; linkCreatedAt: string | null };

function ConfirmationRow({ appointment, date, time, timeZone, canSendLink }: { appointment: UpcomingConfirmation; date: string; time: string; timeZone: string; canSendLink: boolean }) {
  const queryClient = useQueryClient();
  const clinicName = usePermissions().account.data?.tenant.name;
  const template = useMessageTemplate('confirmation');
  const [ready, setReady] = useState<ReadyMessage | null>(null);
  const [blocked, setBlocked] = useState(false);
  const id = useId();
  const { patientName, patientPhone, confirmation, autoDelivery } = appointment;
  const problem = phoneProblem(patientPhone);
  const waiting = confirmation.status === 'pending', confirmed = confirmation.status === 'confirmed';
  // Outra pessoa gerou um link novo, ou o horário mudou: o que está nesta tela não vale mais.
  const message = ready && canSendLink && !confirmed && ready.linkCreatedAt === confirmation.linkCreatedAt ? ready : null;

  const compose = (link?: string) => template === undefined || !clinicName
    ? undefined
    : fillMessageTemplate(template, { paciente: firstName(patientName), clinica: clinicName, data: spokenDate(date), hora: time, link });

  const generate = useMutation({
    networkMode: 'always',
    mutationFn: async ({ deliver }: { deliver: (message: { text: string; url: string | null }) => void | Promise<void> }) => {
      const { url: link } = await createConfirmationLink(appointment.id);
      const text = compose(link)!;
      const created = { text, url: whatsappUrl(patientPhone, text) };
      // Primeiro entrega: reler a lista não pode atrasar a abertura do WhatsApp.
      await deliver(created);
      await queryClient.invalidateQueries({ queryKey: keys.upcomingConfirmations });
      const current = queryClient.getQueryData(upcomingConfirmationsQuery.queryKey)?.appointments.find(({ id: other }) => other === appointment.id);
      setReady({ ...created, linkCreatedAt: current?.confirmation.linkCreatedAt ?? null });
    },
    onError: (error) => {
      toast.error(error instanceof ApiError ? error.message : 'Sem conexão. Verifique a internet e tente de novo.');
      void queryClient.invalidateQueries({ queryKey: keys.upcomingConfirmations });
    },
  });

  function send() {
    setBlocked(false);
    const tab = reserveTab(`Preparando a mensagem para ${firstName(patientName)}…`);
    generate.mutate({ deliver: ({ url }) => { if (!url || !tab.go(url)) setBlocked(true); } }, { onError: tab.close });
  }
  function copy() {
    setBlocked(false);
    generate.mutate({
      deliver: async ({ text }) => {
        if (await copyTextToClipboard(text)) toast.success('Mensagem copiada.');
        else toast.info('Não copiou sozinho. A mensagem está pronta abaixo: toque em Copiar mensagem.');
      },
    });
  }

  const busy = generate.isPending || template === undefined || !clinicName;
  return (
    <li className="grid gap-3 rounded-lg border border-border bg-card p-4">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="flex min-w-0 gap-3">
          <strong className="font-display text-base tabular-nums">{time}</strong>
          <div className="min-w-0">
            <strong className="text-sm break-words">{patientName}</strong>
            <p className="m-0 text-xs text-muted-foreground">{appointment.professionalName ?? NO_PROFESSIONAL}</p>
          </div>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {autoDelivery === 'sent' && <StatusBadge tone="neutral">Enviado automaticamente</StatusBadge>}
          {autoDelivery === 'failed' && !confirmed && <StatusBadge tone="danger">Envio automático falhou</StatusBadge>}
          {confirmed
            ? <StatusBadge tone="success" icon={<UserCheck className="size-3" aria-hidden="true" />}>Confirmado pelo paciente</StatusBadge>
            : canSendLink && (waiting || !autoDelivery) && <StatusBadge tone={waiting ? 'warning' : 'neutral'}>{waiting ? 'Aguardando resposta' : 'Não enviado'}</StatusBadge>}
        </div>
      </div>
      {!confirmed && !canSendLink && <WhatsAppButton phone={patientPhone} text={compose()} label="Lembrar pelo WhatsApp" size="sm" variant="outline" className="justify-self-start" />}
      {!confirmed && canSendLink && (
        <div className="grid gap-2">
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" variant={waiting ? 'outline' : 'default'} disabled={busy || !!problem} aria-describedby={problem || waiting ? `${id}-note` : undefined} aria-label={`${waiting ? 'Reenviar' : 'Enviar'} pelo WhatsApp para ${patientName}`} onClick={send}><MessageCircle aria-hidden="true" /> {generate.isPending ? 'Gerando link…' : waiting ? 'Reenviar pelo WhatsApp' : 'Enviar pelo WhatsApp'}</Button>
            {!message && <Button type="button" size="sm" variant="outline" disabled={busy} aria-describedby={waiting ? `${id}-note` : undefined} aria-label={`Copiar mensagem para ${patientName}`} onClick={copy}><Copy aria-hidden="true" /> Copiar mensagem</Button>}
          </div>
          {(problem || waiting) && (
            <p id={`${id}-note`} className="m-0 text-xs text-muted-foreground">
              {problem && <>{problem} <Link to="/pacientes/$patientId" params={{ patientId: appointment.patientId }} className="font-medium text-primary underline underline-offset-2">Abrir cadastro</Link>{waiting ? ' ' : ''}</>}
              {waiting && `Link gerado às ${confirmation.linkCreatedAt ? timeIn(confirmation.linkCreatedAt, timeZone) : '—'}. Reenviar ou copiar de novo cria outro link, e o anterior deixa de valer.`}
            </p>
          )}
        </div>
      )}
      {message && (
        <div className="grid gap-2 rounded-lg border border-border bg-muted p-3">
          <p role="status" className="m-0 text-sm">{blocked ? 'O navegador não deixou abrir o WhatsApp sozinho. Use o botão abaixo: a mensagem já está pronta.' : 'Mensagem pronta. Este link é o que vale agora.'}</p>
          <Label htmlFor={`${id}-text`} className="sr-only">Mensagem para {patientName}</Label>
          <Textarea id={`${id}-text`} readOnly rows={4} value={message.text} onFocus={(event) => event.target.select()} className="max-h-40 bg-card" />
          <div className="flex flex-wrap gap-2">
            {message.url && <Button asChild size="sm" variant="outline"><a href={message.url} target="_blank" rel="noopener noreferrer"><ExternalLink aria-hidden="true" /> Abrir no WhatsApp</a></Button>}
            <CopyButton size="sm" text={message.text} label="Copiar mensagem" />
          </div>
        </div>
      )}
    </li>
  );
}
