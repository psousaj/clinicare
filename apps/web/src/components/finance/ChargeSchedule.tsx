import { ChevronDown } from 'lucide-react';
import { useId, useState } from 'react';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { ScheduleDialog } from '@/components/finance/ScheduleDialog';
import { civil } from '@/lib/finance';
import { currency } from '@/lib/format';
import { followupBalance } from '@/lib/payments';
import { scheduleSummary, useSaveSchedule } from '@/lib/receivables';
import type { Followup, Installment } from '@/lib/schemas';
import './receivables.css';

function situation({ status, amountCents, openCents }: Installment) {
  if (status === 'void') return 'Sem cobrança';
  if (status === 'paid') return 'Paga';
  const partial = openCents < amountCents ? `, faltam ${currency(openCents)}` : '';
  return status === 'overdue' ? `Atrasada${partial}` : `A vencer${partial}`;
}

/** Os vencimentos combinados de uma cobrança: uma linha que abre o detalhe. Sem nenhum, só o convite para definir. */
export function ChargeSchedule({ followup, readOnly = false }: { followup: Followup; readOnly?: boolean }) {
  const [expanded, setExpanded] = useState(false), [editing, setEditing] = useState(false), [removing, setRemoving] = useState(false);
  const remove = useSaveSchedule();
  const id = useId();
  const installments = followup.installments ?? [], undated = followup.receivable?.undatedCents ?? 0;
  const cancelled = followup.status === 'cancelled';
  // Sem os pagamentos na resposta não há saldo, e a pessoa não vê cobrança nenhuma.
  const canEdit = !readOnly && !cancelled && (followupBalance(followup)?.due ?? 0) > 0;
  const { late, text } = scheduleSummary(installments);
  return (
    <>
      {installments.length === 0 && canEdit && <button type="button" className="text-button schedule-define" aria-label={`Definir vencimentos: ${followup.offerName}`} onClick={() => setEditing(true)}>Definir vencimentos</button>}
      {installments.length > 0 && (
        <div className="schedule">
          <button type="button" className="schedule-toggle" aria-expanded={expanded} aria-controls={id} onClick={() => setExpanded(!expanded)}>
            <span><strong>Vencimentos:</strong> {late && <><span className="schedule-late">{late}</span>, </>}{text}</span>
            <ChevronDown aria-hidden="true" />
          </button>
          {expanded && (
            <div id={id} className="schedule-detail">
              <ol aria-label={`Vencimentos de ${followup.offerName}`}>
                {installments.map((installment) => (
                  <li key={installment.position} data-status={installment.status}>
                    <span>{civil(installment.dueOn)}</span> <span>{currency(installment.amountCents)}</span> <span>{situation(installment)}</span>
                  </li>
                ))}
              </ol>
              {cancelled
                ? <p>Esta contratação foi cancelada, então nenhuma parcela será cobrada.</p>
                : installments.some(({ status }) => status === 'void') && <p>O valor total diminuiu depois do combinado. As parcelas “sem cobrança” não precisam mais ser pagas.</p>}
              {undated > 0 && <p>{currency(undated)} ainda sem vencimento: o valor total aumentou depois do combinado.{canEdit && ' Ajuste os vencimentos para dar uma data a essa parte.'}</p>}
              {canEdit && (
                <div className="schedule-actions">
                  <button type="button" className="text-button" aria-label={`Ajustar vencimentos: ${followup.offerName}`} onClick={() => setEditing(true)}>Ajustar</button>
                  <button type="button" className="text-button" aria-label={`Remover vencimentos: ${followup.offerName}`} onClick={() => setRemoving(true)}>Remover vencimentos</button>
                </div>
              )}
            </div>
          )}
        </div>
      )}
      {editing && <ScheduleDialog followup={followup} onClose={() => setEditing(false)} />}
      {removing && (
        <ConfirmDialog
          title="Remover os vencimentos?" confirmLabel="Remover" pendingLabel="Removendo…" destructive pending={remove.isPending} onClose={() => setRemoving(false)}
          onConfirm={() => remove.mutate({ followupId: followup.id, expectedPriceCents: followup.priceCents, installments: [] }, { onSuccess: () => setRemoving(false) })}
        >
          As datas combinadas de {followup.offerName} são apagadas. Os pagamentos já registrados e o que falta receber não mudam.
        </ConfirmDialog>
      )}
    </>
  );
}
