import { useState, type ReactNode } from 'react';
import { PatientFormPreview } from '@/components/anamnesis/PatientFormPreview';
import type { FormPlace } from '@/components/anamnesis/SteppedForm';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';

/** A prévia do paciente num diálogo: para telas estreitas e para ver um modelo antes de usar. */
export function FormPreviewDialog({ title, description, schema, action, onClose }: { title: string; description?: string; schema: Record<string, unknown>; action?: ReactNode; onClose: () => void }) {
  const [answers, setAnswers] = useState<Record<string, unknown>>({}), [place, setPlace] = useState<FormPlace>({ step: '' });
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent onOpenAutoFocus={(event) => { event.preventDefault(); (event.currentTarget as HTMLElement).focus(); }} className="max-h-[96dvh] grid-cols-[minmax(0,1fr)] gap-4 overflow-y-auto p-4 sm:max-w-md sm:p-6">
        <DialogHeader className="text-left">
          <DialogTitle className="font-[Manrope] text-xl font-bold tracking-tight">Pré-visualização</DialogTitle>
          <DialogDescription>Como o paciente verá este formulário no link dele. Nada é salvo aqui.</DialogDescription>
        </DialogHeader>
        <PatientFormPreview title={title} description={description} schema={schema} answers={answers} onAnswers={setAnswers} place={place} onPlace={setPlace} />
        <DialogFooter>
          <Button type="button" variant="outline" className="h-11" onClick={onClose}>Fechar</Button>
          {action}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
