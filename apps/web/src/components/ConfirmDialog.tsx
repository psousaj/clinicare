import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';

export function ConfirmDialog({ title, confirmLabel, pendingLabel, destructive, pending, refusal, onClose, onConfirm, onCloseAutoFocus, children }: { title: string; confirmLabel: string; pendingLabel: string; destructive?: boolean; pending: boolean; refusal?: string; onClose: () => void; onConfirm: () => void; onCloseAutoFocus?: (event: Event) => void; children: ReactNode }) {
  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent onCloseAutoFocus={onCloseAutoFocus}>
        <DialogHeader>
          <DialogTitle className="font-[Manrope] text-xl font-bold tracking-tight">{title}</DialogTitle>
          <DialogDescription>{children}</DialogDescription>
        </DialogHeader>
        {refusal && <p role="alert" className="m-0 text-sm text-destructive">{refusal}</p>}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>Voltar</Button>
          <Button type="button" variant={destructive ? 'destructive' : 'default'} disabled={pending || !!refusal} onClick={onConfirm}>{pending ? pendingLabel : confirmLabel}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
