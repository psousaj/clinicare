import type { FormEvent, ReactNode, Ref } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';

type CrmDialogProps = {
  title: string; description?: ReactNode; submitLabel: string; pendingLabel?: string; pending: boolean; error?: string | null;
  cancelLabel?: string; onCancel?: () => void; form?: Ref<HTMLFormElement>; onSubmit: () => void; onClose: () => void;
  onCloseAutoFocus?: (event: Event) => void; children?: ReactNode;
};

/** Casca dos diálogos do funil: título, formulário, recusa da API e ações. `onCancel` troca o "Cancelar" por outra saída. */
export function CrmDialog({ title, description, submitLabel, pendingLabel = 'Salvando…', pending, error, cancelLabel = 'Cancelar', onCancel, form, onSubmit, onClose, onCloseAutoFocus, children }: CrmDialogProps) {
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto max-sm:p-5" onCloseAutoFocus={onCloseAutoFocus}>
        <form ref={form} noValidate className="grid min-w-0 gap-5" onSubmit={(event: FormEvent) => { event.preventDefault(); if (!pending) onSubmit(); }}>
          <DialogHeader className="text-left">
            <DialogTitle className="pr-6 font-display text-xl leading-tight font-bold tracking-tight wrap-anywhere">{title}</DialogTitle>
            <DialogDescription className={description ? 'leading-relaxed text-foreground-quiet wrap-anywhere' : 'sr-only'}>{description ?? title}</DialogDescription>
          </DialogHeader>
          {children}
          {error && <p role="alert" className="m-0 text-sm text-destructive">{error}</p>}
          <DialogFooter className="max-sm:[&>button]:h-auto max-sm:[&>button]:min-h-11 max-sm:[&>button]:whitespace-normal">
            <Button type="button" variant="outline" disabled={pending && !!onCancel} onClick={onCancel ?? onClose}>{cancelLabel}</Button>
            <Button type="submit" disabled={pending}>{pending ? pendingLabel : submitLabel}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
