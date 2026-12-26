import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { currency } from '@/lib/format';
import { followupBalance } from '@/lib/payments';
import { usePermissions } from '@/lib/permissions';
import { useCancelAttendance } from '@/lib/queries';
import type { Attendance, Followup } from '@/lib/schemas';

/** Cancela um avulso realizado. A cobrança dele cai junto, e o que já foi pago fica: isso é dito antes. */
export function CancelAttendanceDialog({ attendance, charge, onClose }: { attendance: Attendance; charge: Followup | undefined; onClose: () => void }) {
  const cancel = useCancelAttendance();
  const canSeePayments = usePermissions().can('payments');
  const [reason, setReason] = useState('');
  const received = charge && followupBalance(charge)?.received;
  return (
    <Dialog open onOpenChange={(open) => !open && !cancel.isPending && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <form className="grid gap-5" onSubmit={(event) => { event.preventDefault(); if (reason.trim()) cancel.mutate({ id: attendance.id, reason: reason.trim() }, { onSuccess: onClose }); }}>
          <DialogHeader className="text-left">
            <DialogTitle>Cancelar atendimento avulso</DialogTitle>
            <DialogDescription>{attendance.procedureName} fica no histórico como cancelado, sem poder ser alterado nem reaberto.</DialogDescription>
          </DialogHeader>
          {attendance.followupId && charge?.priceCents !== 0 && (
            <div className="grid gap-2 rounded-lg border border-solid border-warning-border bg-warning-soft p-3 text-sm text-warning-ink">
              <p className="m-0"><strong className="font-semibold">A cobrança deste atendimento também será cancelada.</strong> Ela não poderá mais receber pagamento.</p>
              {canSeePayments && received !== 0 && (
                <p className="m-0">{received ? `Os ${currency(received)} já pagos continuam` : 'Se já houve pagamento, ele continua'} no recebido da clínica. Se for devolver ao paciente, faça a devolução por fora: o sistema não devolve dinheiro.</p>
              )}
            </div>
          )}
          <Label className="flex-col items-stretch gap-1.5">
            Motivo do cancelamento
            <Textarea value={reason} onChange={(event) => setReason(event.target.value)} rows={3} required placeholder="Ex.: registrado no paciente errado" />
          </Label>
          <DialogFooter className="max-sm:grid-cols-1!">
            <Button type="button" variant="outline" disabled={cancel.isPending} onClick={onClose}>Voltar</Button>
            <Button type="submit" variant="destructive" disabled={!reason.trim() || cancel.isPending}>{cancel.isPending ? 'Cancelando…' : 'Cancelar atendimento'}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
