import { useState } from 'react';
import { FormField } from '@/components/FormField';
import { CrmDialog } from '@/components/crm/CrmDialog';
import { Textarea } from '@/components/ui/textarea';
import { lostReasonLabels } from '@/lib/opportunities';
import { LOST_REASONS, type LostReason } from '@/lib/schemas';

/** O motivo é pedido antes de gravar: cancelar devolve o cartão. */
export function LostReasonDialog({ name, onConfirm, onClose, onCloseAutoFocus }: { name: string; onConfirm: (reason: LostReason, note: string) => Promise<void>; onClose: () => void; onCloseAutoFocus: (event: Event) => void }) {
  const [reason, setReason] = useState<LostReason | null>(null);
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  function submit() {
    if (!reason) return setError('Escolha o motivo.');
    setError(null);
    setPending(true);
    onConfirm(reason, note.trim()).catch((failure: Error) => { setError(failure.message); setPending(false); });
  }
  return (
    <CrmDialog
      title={`Por que ${name} não fechou?`} description="O motivo aparece no cartão. Cancelar devolve o cartão para a etapa em que estava."
      submitLabel="Mover para Perdido" pending={pending} error={error} onClose={() => { if (!pending) onClose(); }} onCloseAutoFocus={onCloseAutoFocus}
      onSubmit={submit}
    >
      <fieldset className="crm-options">
        <legend>Motivo</legend>
        <div className="grid gap-1.5 sm:grid-cols-2">
          {LOST_REASONS.map((item) => (
            <label key={item} className="crm-option">
              <input type="radio" name="lostReason" value={item} checked={reason === item} onChange={() => { setReason(item); setError(null); }} />
              <span>{lostReasonLabels[item]}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <FormField label="Observação (opcional)" name="lostNote">
        {(control) => <Textarea {...control} rows={2} maxLength={500} value={note} onChange={(event) => setNote(event.target.value)} />}
      </FormField>
    </CrmDialog>
  );
}
