import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Pencil, Trash2, UserPlus, UserRound } from 'lucide-react';
import { useState } from 'react';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { ConvertDialog } from '@/components/crm/ConvertDialog';
import { MoveMenu } from '@/components/crm/MoveMenu';
import { OpportunityFormDialog } from '@/components/crm/OpportunityFormDialog';
import { QuoteSection } from '@/components/quotes/QuoteSection';
import { WhatsAppButton } from '@/components/whatsapp/WhatsAppButton';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { ApiError } from '@/lib/api';
import { formatPhone } from '@/lib/fieldKinds';
import { currency } from '@/lib/format';
import { idleDays, idleLabel, lostReasonLabels, originLabels, stageLabels } from '@/lib/opportunities';
import { usePermissions } from '@/lib/permissions';
import { opportunityQuery, useDeleteOpportunity } from '@/lib/queries';
import type { Opportunity, OpportunityCard, OpportunityStage } from '@/lib/schemas';
import { firstName } from '@/lib/whatsapp';

const moment = (value: string) => new Date(value).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const shownPhone = (phone: string) => /^\d{10,11}$/.test(phone) ? formatPhone(phone) : phone;

type Event = Opportunity['events'][number];
function eventText({ type, fromStage, toStage }: Event) {
  if (type === 'created') return toStage ? `Criada em ${stageLabels[toStage]}` : 'Criada';
  if (type === 'stage_changed' && fromStage && toStage) return `De ${stageLabels[fromStage]} para ${stageLabels[toStage]}`;
  return type === 'converted' ? 'Vinculada a um paciente' : 'Alteração';
}
const eventAuthor = (event: Event, { origin }: Opportunity) =>
  event.actor ? event.actor.name || 'Alguém da equipe' : event.type === 'created' && origin === 'site' ? 'Formulário do site' : 'Autor não registrado';

type OpportunityDetailsProps = {
  id: string;
  /** O cartão do quadro, para o painel abrir já com o nome. */
  card: OpportunityCard | undefined;
  onMove: (card: OpportunityCard, stage: OpportunityStage) => void;
  onClose: () => void;
  onCloseAutoFocus: (event: globalThis.Event) => void;
};

export function OpportunityDetails({ id, card, onMove, onClose, onCloseAutoFocus }: OpportunityDetailsProps) {
  const query = useQuery(opportunityQuery(id));
  const opportunity = query.data;
  const clinicName = usePermissions().account.data?.tenant.name ?? '';
  const remove = useDeleteOpportunity();
  const [dialog, setDialog] = useState<'edit' | 'convert' | 'delete' | null>(null);
  // O cartão do quadro muda antes da resposta: a etapa mostrada é sempre a dele.
  const head = card ?? opportunity;
  const gone = query.error instanceof ApiError && query.error.status === 404;
  const close = () => setDialog(null);

  return (
    <Sheet open onOpenChange={(open) => !open && onClose()}>
      <SheetContent className="crm-details" onCloseAutoFocus={onCloseAutoFocus}>
        <SheetHeader className="pr-14">
          <SheetTitle className="font-display text-xl leading-tight font-bold tracking-tight wrap-anywhere">{head?.name ?? 'Oportunidade'}</SheetTitle>
          <SheetDescription className="text-foreground-quiet">{head ? `${stageLabels[head.stage]}, ${idleDays(head) === 0 ? 'desde hoje' : idleLabel(idleDays(head))}` : 'Detalhe da oportunidade'}</SheetDescription>
        </SheetHeader>
        {query.isPending && <section><p role="status" className="m-0 text-sm text-foreground-quiet">Carregando os dados…</p></section>}
        {query.isError && !opportunity && (
          <section className="grid justify-items-start gap-3">
            <p role="alert" className="m-0 text-sm">{gone ? 'Esta oportunidade não está mais no quadro. Alguém pode tê-la excluído.' : query.error.message}</p>
            {gone ? <Button type="button" variant="outline" onClick={onClose}>Voltar ao quadro</Button> : <Button type="button" variant="outline" onClick={() => void query.refetch()}>Tentar novamente</Button>}
          </section>
        )}
        {opportunity && head && <>
          <section className="crm-actions" aria-label="Ações">
            <WhatsAppButton label="WhatsApp" phone={opportunity.phone} text={`Olá, ${firstName(opportunity.name)}! Aqui é da ${clinicName}.`} className="w-full" />
            <MoveMenu name={opportunity.name} stage={head.stage} variant="outline" onStage={(stage) => onMove(card ?? opportunity, stage)}>Mover</MoveMenu>
            {opportunity.patient?.active
              ? <Button asChild variant="outline"><Link to="/pacientes/$patientId" params={{ patientId: opportunity.patient.id }}><UserRound aria-hidden="true" /> Abrir a ficha</Link></Button>
              : !opportunity.patient && <Button type="button" variant="outline" onClick={() => setDialog('convert')}><UserPlus aria-hidden="true" /> Tornar paciente</Button>}
            <Button type="button" variant="outline" onClick={() => setDialog('edit')}><Pencil aria-hidden="true" /> Editar</Button>
          </section>
          <QuoteSection
            id="crm-quotes-title" heading="h3" owner={{ opportunityId: id }} person={opportunity} procedureId={opportunity.procedureId}
            readOnly={opportunity.patient?.active === false} onConvert={opportunity.patient ? undefined : () => setDialog('convert')}
          />
          <section aria-label="Dados">
            <dl className="crm-facts">
              <dt>Telefone</dt><dd>{opportunity.phone ? shownPhone(opportunity.phone) : 'Não informado'}</dd>
              {opportunity.interest && <><dt>Interesse</dt><dd>{opportunity.interest}</dd></>}
              {opportunity.procedureName && <><dt>Procedimento</dt><dd>{opportunity.procedureName}</dd></>}
              <dt>Valor</dt><dd>{opportunity.valueCents === null ? 'Sem estimativa' : currency(opportunity.valueCents)}</dd>
              <dt>Origem</dt><dd>{originLabels[opportunity.origin]}</dd>
              {opportunity.patient && <><dt>Paciente</dt><dd>{opportunity.patient.fullName}{!opportunity.patient.active && ' (cadastro desativado)'}</dd></>}
              {opportunity.lostReason && <><dt>Motivo da perda</dt><dd>{lostReasonLabels[opportunity.lostReason]}{opportunity.lostNote && `\n${opportunity.lostNote}`}</dd></>}
              {opportunity.notes && <><dt>Observação</dt><dd>{opportunity.notes}</dd></>}
            </dl>
          </section>
          <section aria-labelledby="crm-history-title">
            <h3 id="crm-history-title">Histórico</h3>
            <ol className="crm-history">
              {[...opportunity.events].reverse().map((event) => (
                <li key={event.id} data-stage={event.toStage ?? undefined}>{eventText(event)}<small>{eventAuthor(event, opportunity)}, {moment(event.createdAt)}</small></li>
              ))}
            </ol>
          </section>
          <section><Button type="button" variant="ghost" className="bg-transparent text-destructive" onClick={() => setDialog('delete')}><Trash2 aria-hidden="true" /> Excluir oportunidade</Button></section>
          {dialog === 'edit' && <OpportunityFormDialog opportunity={opportunity} onClose={close} />}
          {dialog === 'convert' && <ConvertDialog opportunity={opportunity} onClose={close} />}
          {dialog === 'delete' && (
            <ConfirmDialog
              title={`Excluir a oportunidade de ${opportunity.name}?`} confirmLabel="Excluir" pendingLabel="Excluindo…" destructive pending={remove.isPending} onClose={close}
              onConfirm={() => remove.mutate(id, { onSuccess: onClose })}
            >Ela sai do quadro e das somas, e não dá para trazer de volta. Orçamentos não aceitos são cancelados junto.{opportunity.patient ? ' O cadastro do paciente continua como está.' : ' Se a pessoa só desistiu, mova para Perdido.'}</ConfirmDialog>
          )}
        </>}
      </SheetContent>
    </Sheet>
  );
}
