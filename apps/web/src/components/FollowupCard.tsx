import { Link } from '@tanstack/react-router';
import { ChevronDown, Lock, QrCode } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { ContractRow, ContractSignatureHistory } from '@/components/ContractSignatureHistory';
import { ChargeSchedule } from '@/components/finance/ChargeSchedule';
import { PixChargeDialog } from '@/components/pix/PixChargeDialog';
import { StatusBadge } from '@/components/StatusBadge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { currency } from '@/lib/format';
import { useFollowupFrozen } from '@/lib/entitlements';
import { followupBalance, isStandaloneCharge, useCanChargePix } from '@/lib/payments';
import { usePermissions } from '@/lib/permissions';
import { useCancelFollowup, useCancelFollowupItem } from '@/lib/queries';
import type { Followup } from '@/lib/schemas';

const offerLabel = { procedure: 'Avulso', combo: 'Combo', plan: 'Plano', event: 'Evento', quote: 'Orçamento' } as const;

// Acompanhamento do paciente: cabeçalho com estado, itens com progresso,
// contratos exigidos e uma seção de ações fácil de achar.
// `readOnly`: paciente arquivado, sem nenhuma ação.
// `startExpanded`: abre mesmo encerrado, quando a pessoa veio pelo atalho de um contrato dele.
export function FollowupCard({ followup, patientId, readOnly = false, startExpanded = false }: { followup: Followup; patientId: string; readOnly?: boolean; startExpanded?: boolean }) {
  const expired = !!followup.validUntil && new Date(followup.validUntil) < new Date();
  const cancelItem = useCancelFollowupItem();
  const cancelFollowup = useCancelFollowup();
  // Registrar, retirar item e cancelar são de quem atende; a recepção só acompanha.
  const canAct = usePermissions().can('clinical') && !readOnly;
  const [cancelOpen, setCancelOpen] = useState(false), [charging, setCharging] = useState(false);
  const canChargePix = useCanChargePix()(followup);
  // Sem a permissão de pagamentos não há saldo: a API omite o que foi recebido.
  const due = followupBalance(followup)?.due ?? 0;
  const open = followup.status !== 'completed' && followup.status !== 'cancelled';
  // Accordion começa aberto só para acompanhamentos em andamento; os
  // encerrados (cancelados/concluídos) nascem fechados para não poluir a ficha.
  const [expanded, setExpanded] = useState(open || startExpanded);
  const wasOpen = useRef(open);
  useEffect(() => {
    if (wasOpen.current && !open) setExpanded(false);
    wasOpen.current = open;
  }, [open]);
  // O backend só aceita atendimento em acompanhamento ativo; fora disso o
  // botão aparece bloqueado em vez de um link que quebraria no servidor.
  const premiumFrozen = useFollowupFrozen()(followup.offerType);
  const requiredPlan = followup.offerType === 'event' ? 'Pró' : 'Standard';
  const frozenTitle = followup.offerType === 'event' ? 'Acompanhamento congelado: disponível no Pró.' : 'Acompanhamento congelado no plano Free.';
  const canRegister = open && followup.status === 'active' && !premiumFrozen;
  const validityDays = followup.validUntil ? Math.ceil((new Date(followup.validUntil).getTime() - Date.now()) / 86400000) : null;
  const state = !open ? followup.status : followup.status === 'idle' ? 'idle' : 'active';
  const pendingAnamnesis = followup.anamneses.some((form) => form.required && !form.answered);
  const reprocessableContracts = followup.contracts.filter((contract) => contract.id && !contract.signedAt && !contract.patientSigned && !contract.professionalSigned && contract.status !== 'signed' && contract.status !== 'cancelled');
  // Reprocessamento cancela a linha antiga e cria uma substituta: o contrato
  // continua sendo um só, então linhas canceladas são só auditoria e não
  // rendem área própria no card.
  const visibleContracts = followup.contracts.filter((contract) => contract.status !== 'cancelled');
  return (
    <article className="followup-card" data-state={state} aria-label={`${followup.offerName} (${offerLabel[followup.offerType]})`}>
      <button
        type="button"
        className="followup-card__head followup-card__toggle"
        aria-expanded={expanded}
        aria-label={`${expanded ? 'Minimizar' : 'Expandir'} ${isStandaloneCharge(followup) ? 'atendimento avulso' : 'acompanhamento'} ${followup.offerName}`}
        onClick={() => setExpanded((value) => !value)}
      >
        <span className="followup-card__title">
          {/* Evento não tem preço contratado: o valor exibido é o realizado, que nasce da baixa. */}
          <strong>{followup.offerName}</strong>
          <span className="followup-card__meta">
            {offerLabel[followup.offerType]} · {followup.offerType === 'event' ? `realizado ${currency(followup.priceCents)}` : currency(followup.priceCents)}
            {followup.validUntil && ` · Válido até ${new Date(followup.validUntil).toLocaleDateString('pt-BR')}`}
            {validityDays !== null && !expired && validityDays <= 30 && ` · vence ${validityDays <= 0 ? 'hoje' : `em ${validityDays} dia${validityDays === 1 ? '' : 's'}`}`}
          </span>
        </span>
        <span className="followup-card__badges">
          {expired && <StatusBadge tone="danger">Vencido</StatusBadge>}
          {followup.status === 'cancelled' && <StatusBadge tone="danger">Cancelado</StatusBadge>}
          {followup.status === 'completed' && <StatusBadge tone="success">Concluído</StatusBadge>}
          <ChevronDown className="size-4 followup-card__chevron" data-expanded={expanded} aria-hidden />
        </span>
      </button>
      {/* Corpo sempre montado para animar abre/fecha via grid-rows + opacity;
          quando fechado fica fora da ordem de tab (inert) e da árvore de
          acessibilidade (aria-hidden), sem desmontar no meio da transição. */}
      <div className="followup-card__body" data-expanded={expanded} aria-hidden={!expanded} inert={!expanded}>
        <div className="followup-card__body-inner">
      {premiumFrozen && (
        <p role="status" className="rounded-lg border border-border bg-muted p-3 text-sm text-muted-foreground">
          {followup.offerType === 'event'
            ? `Acompanhamento congelado. Histórico preservado; reative o ${requiredPlan} para retomar operações.`
            : `Acompanhamento congelado no plano Free. Histórico preservado; reative o ${requiredPlan} para retomar operações.`}
        </p>
      )}
      {state === 'idle' && visibleContracts.length === 0 && (
        <p className="followup-alert" role="status">
          <strong>Aguardando assinatura</strong> — libera após a assinatura do paciente.
        </p>
      )}
      {state !== 'idle' && open && pendingAnamnesis && (
        <p className="followup-alert" role="status">
          <strong>Anamnese pendente</strong> — responda para liberar o agendamento.
        </p>
      )}
      {!canAct && state === 'active' && followup.blocked && (
        <p className="followup-alert" role="status">
          <strong>Aguardando liberação</strong> — quem atende precisa concluir uma pendência antes do agendamento.
        </p>
      )}
      {canAct && followup.offerType === 'event' && <p className="followup-card__note">Os Procedimentos do evento inteiros entram no acompanhamento. Deixe de realizar o que não for feito no dia.</p>}
      {followup.items.map((item) => {
        const done = item.sessionsPerformed >= item.sessionsTotal;
        const skipped = !!item.cancelledAt;
        const sessionsLabel = followup.offerType === 'event' ? 'sessões do dia' : followup.offerType === 'procedure' ? 'sessões' : 'sessões do plano';
        return (
          <div className="procedure-row" key={item.id}>
            <span className="procedure-info grid gap-1">
              <span className="text-sm font-semibold">{item.procedureName}{item.comboName ? ` · ${item.comboName}` : ''}</span>
              <span className="flex items-center gap-2 text-xs text-muted-foreground">
                <span className="h-1.5 w-40 max-w-full overflow-hidden rounded-full bg-accent"><span className="block h-full rounded-full bg-primary" style={{ width: `${Math.min(100, (item.sessionsPerformed / item.sessionsTotal) * 100)}%` }} /></span>
                {item.sessionsPerformed} de {item.sessionsTotal} {sessionsLabel}
              </span>
            </span>
            {skipped
              ? <span className="text-xs font-medium text-muted-foreground">Não realizado</span>
              : done
                ? <span className="text-xs font-medium text-primary">Concluído</span>
                : canAct && (
                  <span className="flex flex-wrap items-center justify-end gap-2">
                    {canRegister
                      ? (
                         <Button
                           variant="outline"
                           size="sm"
                           className="border-primary bg-primary text-primary-foreground hover:border-accent-foreground hover:bg-accent-foreground hover:text-primary-foreground"
                           asChild
                         >
                          <Link to="/pacientes/$patientId/novo-atendimento/$itemId" params={{ patientId, itemId: item.id }}>Registrar atendimento</Link>
                        </Button>
                      )
                      : (
                        <Button
                          variant="outline"
                          size="sm"
                          className="border-primary bg-primary text-primary-foreground"
                          disabled
                          title={premiumFrozen ? frozenTitle : followup.status === 'idle' ? 'Disponível após a assinatura do paciente.' : 'Acompanhamento encerrado.'}
                        >
                          <Lock className="size-3.5" /> Registrar atendimento
                        </Button>
                      )}
                    {followup.offerType === 'event' && (
                      <button
                        type="button"
                        className="text-button"
                        disabled={!open || premiumFrozen || cancelItem.isPending}
                        title={premiumFrozen ? frozenTitle : !open ? 'Acompanhamento encerrado.' : undefined}
                        aria-label={`Remover ${item.procedureName}`}
                        onClick={() => {
                          if (!open || premiumFrozen) return;
                          const message = item.comboId
                            ? `Remover o combo ${item.comboName}? O pacote inteiro sai do que será feito neste evento.`
                            : `Remover ${item.procedureName} deste evento?`;
                          if (window.confirm(message)) cancelItem.mutate({ followupId: followup.id, itemId: item.id });
                        }}
                      >
                        Remover
                      </button>
                    )}
                  </span>
                )}
          </div>
        );
      })}
      {visibleContracts.length > 0 && (
        <ul className="followup-contracts" aria-label={`Contratos de ${followup.offerName}`}>
          {visibleContracts.map((contract, index) => (
            <li key={contract.id ?? index} id={contract.id ? `followup-contract-${contract.id}` : undefined} className="followup-contract scroll-mt-56">
              {contract.id
                ? <ContractSignatureHistory followupContractId={contract.id} patientId={patientId} title={contract.title ?? 'Contrato'} delivery={contract.whatsapp} signedAt={contract.signedAt} status={contract.status} reprocessable={reprocessableContracts.some((item) => item.id === contract.id)} frozen={premiumFrozen} readOnly={readOnly} />
                : <ContractRow title={contract.title ?? 'Contrato'} state={contract.signedAt ? 'Assinado pelo paciente' : 'Assinatura pendente'} tone="neutral" />}
            </li>
          ))}
        </ul>
      )}
      {due > 0 && followup.status !== 'cancelled' && (
        <div className="followup-actions" role="group" aria-label={`Pagamento de ${followup.offerName}`}>
          <span className="text-sm">Falta receber <strong className="tabular-nums">{currency(due)}</strong></span>
          <span className="followup-actions__spacer" />
          {canChargePix && !readOnly && <Button type="button" size="sm" variant="outline" onClick={() => setCharging(true)}><QrCode aria-hidden="true" /> Cobrar no Pix</Button>}
        </div>
      )}
      <ChargeSchedule followup={followup} readOnly={readOnly} />
      {charging && <PixChargeDialog followup={followup} onClose={() => setCharging(false)} />}
      {canAct && open && (
        <footer className="followup-actions followup-actions--end" aria-label={`Ações de ${followup.offerName}`}>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="text-destructive border-destructive/30 hover:bg-destructive/10 hover:text-destructive"
            aria-label={`Cancelar acompanhamento ${followup.offerName}`}
            disabled={premiumFrozen}
            title={premiumFrozen ? frozenTitle : undefined}
            onClick={() => setCancelOpen(true)}
          >
            Cancelar acompanhamento
          </Button>
          <CancelFollowupDialog
            open={cancelOpen}
            offerName={followup.offerName}
            pending={cancelFollowup.isPending}
            onClose={() => setCancelOpen(false)}
            onConfirm={(reason) => cancelFollowup.mutate({ followupId: followup.id, reason }, { onSuccess: () => setCancelOpen(false) })}
          />
        </footer>
      )}
        </div>
      </div>
    </article>
  );
}

function CancelFollowupDialog({ open, offerName, pending, onClose, onConfirm }: {
  open: boolean;
  offerName: string;
  pending: boolean;
  onClose: () => void;
  onConfirm: (reason: string) => void;
}) {
  const [reason, setReason] = useState('');
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) { setReason(''); onClose(); } }}>
      <DialogContent aria-label={`Cancelar acompanhamento ${offerName}`}>
        <DialogHeader>
          <DialogTitle>Cancelar acompanhamento</DialogTitle>
          <DialogDescription>
            {offerName} sai da lista de acompanhamentos em andamento. As sessões já realizadas são mantidas, mas o contrato pendente é cancelado e os links de assinatura deixam de valer.
          </DialogDescription>
        </DialogHeader>
        <Label className="flex-col items-stretch gap-1.5">
          Motivo do cancelamento
          <Textarea value={reason} onChange={(event) => setReason(event.target.value)} rows={3} placeholder="Ex.: paciente desistiu do plano" />
        </Label>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => { setReason(''); onClose(); }}>Voltar</Button>
          <Button type="button" variant="destructive" disabled={!reason.trim() || pending} onClick={() => onConfirm(reason.trim())}>
            {pending ? 'Cancelando…' : 'Confirmar cancelamento'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
