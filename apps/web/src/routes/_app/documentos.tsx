import { useQuery } from '@tanstack/react-query';
import { createFileRoute, Link, Outlet, useRouterState } from '@tanstack/react-router';
import { FileSignature, Hourglass, MoreHorizontal } from 'lucide-react';
import { ContractReprocessButton, ReprocessItem, useReprocess } from '@/components/ContractSignatureHistory';
import { QueryError } from '@/components/QueryState';
import { StatusBadge } from '@/components/StatusBadge';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { ContractLinkButton, ContractLinkNotes, CopyLinkItem } from '@/components/whatsapp/ContractLinkActions';
import { deliveryColor, deliveryText, useCopySignatureLink, useSendContract } from '@/lib/contractDelivery';
import { useEntitlements } from '@/lib/entitlements';
import { usePermissions } from '@/lib/permissions';
import { followupsQuery, saasSubscriptionQuery, signaturePendingQuery } from '@/lib/queries';
import type { ContractDelivery, SignaturePending } from '@/lib/schemas';
import { cn } from '@/lib/utils';

// Documentos: fila de assinaturas do lado da clínica. O representante assina
// na página dedicada /documentos/:id/assinar; o paciente assina pelo link
// público, enviado pelo WhatsApp ou copiado aqui e na ficha dele.
export const Route = createFileRoute('/_app/documentos')({ staticData: { access: 'documents' }, component: Documents });

function Documents() {
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  // `documentos` is also the route parent for the dedicated signing page.
  // Render the child in place instead of leaving the list mounted above it.
  if (pathname.includes('/assinar')) return <Outlet />;

  return <DocumentsContent />;
}

function DocumentsContent() {
  const subscription = useQuery(saasSubscriptionQuery);
  // Assinar em nome da clínica é só do administrador; quem atende acompanha a fila.
  const canSign = usePermissions().can('clinic.manage');
  const canSeeDocumentTasks = useEntitlements().has('dashboard.document_tasks');
  const pending = useQuery({
    ...signaturePendingQuery,
    enabled: canSeeDocumentTasks,
    // A geração do contrato e a criação dos participantes acontecem em
    // background; mantém a fila viva até o processo aparecer.
    refetchInterval: 4000,
  });
  const mine = (pending.data ?? []).filter((item) => item.role === 'professional' && item.status === 'pending');
  const waitingPatient = (pending.data ?? []).filter((item) => item.role === 'patient' && item.status === 'pending');
  // O último envio pelo WhatsApp vem com o acompanhamento.
  const followups = useQuery({ ...followupsQuery, enabled: canSeeDocumentTasks && waitingPatient.length > 0 });
  const deliveries = new Map((followups.data ?? []).flatMap(({ contracts }) => contracts.map((contract) => [contract.id, contract.whatsapp] as const)));
  if (!subscription.isSuccess) return <div role="status" className="panel">Carregando o acesso aos documentos…</div>;
  if (!canSeeDocumentTasks) return <section className="panel grid gap-3">
    <div className="section-kicker">DOCUMENTOS HISTÓRICOS</div>
    <h2 className="m-0">Pendências e assinaturas exigem Standard</h2>
    <p className="m-0 text-sm text-muted-foreground">Acesso insuficiente para iniciar ou acompanhar assinaturas. Os documentos históricos autorizados continuam preservados.</p>
  </section>;
  const queue = mine.map((item) => item.contractId).join(',');

  return (
    <div className="grid gap-4">
      <section className="panel grid gap-3">
        <div className="panel-header"><div><div className="section-kicker">{canSign ? 'SUA VEZ' : 'AGUARDANDO A CLÍNICA'}</div><h2>{canSign ? 'Sua assinatura' : 'Falta a clínica'}</h2></div>
          {mine.length > 0 && <span className="text-sm font-medium text-muted-foreground" role="status">{mine.length} {canSign ? 'aguardando sua assinatura' : 'aguardando a clínica'}</span>}
        </div>
        <QueryError query={pending} />
        {!canSign && <p className="m-0 text-sm text-muted-foreground">Um administrador assina em nome da clínica.</p>}
        {pending.isSuccess && mine.length === 0 && <p className="m-0 text-sm text-muted-foreground">{canSign ? 'Nenhum contrato esperando sua assinatura de representante.' : 'Nenhum contrato esperando a assinatura da clínica.'}</p>}
        {mine.map((item) => (
          <div className="procedure-row" key={item.participantId}>
            <FileSignature size={18} />
            <span className="procedure-info"><strong>{item.title}</strong><small>{item.patient.fullName}{item.blocking ? ' · bloqueia a liberação do plano' : ''}</small></span>
            <span className="flex items-center gap-2">
              <ContractReprocessButton followupContractId={item.contractId} title={item.title} disabled={Boolean(item.hasSignature)} disabledReason="Contrato já possui assinatura e não pode ser reprocessado." />
              {canSign && <Button size="sm" asChild>
                <Link
                  to="/documentos/$followupContractId/assinar"
                  params={{ followupContractId: item.contractId }}
                  search={{ queue, participant: item.participantId }}
                >
                  Revisar e assinar
                </Link>
              </Button>}
            </span>
          </div>
        ))}
        {canSign && mine.length > 1 && (
          <div>
            <Button size="sm" variant="outline" asChild>
              <Link to="/documentos/$followupContractId/assinar" params={{ followupContractId: mine[0]!.contractId }} search={{ queue }}>
                Assinar todos em sequência ({mine.length})
              </Link>
            </Button>
          </div>
        )}
      </section>
      <section className="panel grid gap-3">
        <div className="panel-header"><div><div className="section-kicker">AGUARDANDO PACIENTE</div><h2>Falta o paciente</h2></div></div>
        {pending.isSuccess && waitingPatient.length === 0 && <p className="m-0 text-sm text-muted-foreground">Nenhum contrato parado com o paciente.</p>}
        {waitingPatient.length > 0 && <div>{waitingPatient.map((item) => <WaitingPatientRow key={item.participantId} item={item} delivery={deliveries.get(item.contractId)} />)}</div>}
      </section>
    </div>
  );
}

function WaitingPatientRow({ item, delivery }: { item: SignaturePending; delivery?: ContractDelivery | null }) {
  const { contractId: followupContractId, participantId, title, patient } = item;
  const send = useSendContract({ followupContractId, participantId, patientId: patient.id });
  const copy = useCopySignatureLink();
  const reprocess = useReprocess(followupContractId, title);
  const sending = deliveryText(delivery);
  return (
    <div className="grid border-0 border-b border-solid border-border pb-1 last:border-b-0">
      <div className="procedure-row border-b-0">
        <Hourglass size={18} aria-hidden="true" />
        <span className="procedure-info">
          <strong>{title}</strong>
          <Link className="text-button justify-self-start p-0" to="/pacientes/$patientId" params={{ patientId: patient.id }} aria-label={`Abrir paciente ${patient.fullName}`}>{patient.fullName}</Link>
          {sending && <small className={cn('tabular-nums', deliveryColor(delivery))}>{sending}</small>}
          {send.problem && <small className="text-foreground/75">{send.problem}</small>}
        </span>
        <span className="flex items-center gap-2">
          {item.blocking && <StatusBadge tone="warning">Bloqueia liberação</StatusBadge>}
          <ContractLinkButton title={title} participantId={participantId} send={send} copy={copy} delivery={delivery} />
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" variant="ghost" size="icon-sm" className="flex-none bg-transparent text-foreground/75" aria-label={`Mais ações de ${title}, de ${patient.fullName}`}><MoreHorizontal aria-hidden="true" /></Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {!send.problem && <CopyLinkItem participantId={participantId} send={send} copy={copy} delivery={delivery} />}
              <ReprocessItem reprocess={reprocess} locked={item.hasSignature ? 'Já possui assinatura' : null} />
            </DropdownMenuContent>
          </DropdownMenu>
        </span>
      </div>
      {(send.notice || copy.phoneChanged || copy.link) && <div className="grid gap-2 px-2.5 pt-1 pb-3"><ContractLinkNotes send={send} copy={copy} reprocess={item.hasSignature ? null : reprocess} /></div>}
    </div>
  );
}
