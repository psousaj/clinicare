import { Archive, ArchiveRestore } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { contactsInUse, useUnarchivePatient } from '@/lib/patient-removal';
import { usePermissions } from '@/lib/permissions';
import type { Patient } from '@/lib/schemas';

/** Para as telas de escrita que se abrem pelo endereço. */
export const ARCHIVED_TEXT = 'Paciente arquivado. O registro fica só para consulta.';

/** Arquivar e reativar tiram da tela o botão usado: o foco vai para o título, que continua nela. */
export const focusHeading = () => document.querySelector<HTMLElement>('[data-archive-focus]')?.focus();

export function ArchivedBanner({ patient }: { patient: Patient }) {
  const canReactivate = usePermissions().can('patients.remove');
  return (
    <section className="patient-archived" aria-label="Paciente arquivado">
      <Archive aria-hidden="true" />
      <div>
        <strong>Paciente arquivado</strong>
        <p>Esta ficha está só para leitura. {canReactivate ? 'Para agendar, atender ou editar, reative o cadastro.' : 'Se precisar atender de novo, peça a um administrador para reativar o cadastro.'}</p>
      </div>
      {canReactivate && <ReactivateButton patient={patient} />}
    </section>
  );
}

/** Reativa na hora, porque dá para desfazer. Só pede algo quando o contato já está em outro cadastro. */
export function ReactivateButton({ patient, label }: { patient: Patient; label?: string }) {
  const reactivate = useUnarchivePatient();
  const conflict = contactsInUse(reactivate.error);
  return (
    <>
      <Button type="button" size="sm" variant="outline" aria-label={label} disabled={reactivate.isPending} onClick={() => { reactivate.mutateAsync(patient.id).then(focusHeading, () => undefined); }}>
        <ArchiveRestore aria-hidden="true" /> {reactivate.isPending ? 'Reativando…' : 'Reativar'}
      </Button>
      {conflict && (
        <Dialog open onOpenChange={(open) => !open && reactivate.reset()}>
          <DialogContent>
            <DialogHeader className="text-left">
              <DialogTitle className="font-[Manrope] text-xl font-bold tracking-tight">{patient.fullName} continua no arquivo</DialogTitle>
              <DialogDescription>Há outro cadastro ativo com o mesmo contato. Altere o contato no outro cadastro e reative de novo.</DialogDescription>
            </DialogHeader>
            {conflict.length > 0 && <ul role="alert" className="m-0 grid gap-1 pl-5 text-sm">{conflict.map((text) => <li key={text}>{text}</li>)}</ul>}
            <DialogFooter><Button type="button" variant="outline" onClick={() => reactivate.reset()}>Entendi</Button></DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}
