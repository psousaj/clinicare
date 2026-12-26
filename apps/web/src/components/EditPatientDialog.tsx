import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { toast } from 'sonner';
import { FormDialog, Field } from '@/components/FormDialog';
import { CpfField } from '@/components/CpfField';
import { PatientContractFields } from '@/components/PatientContractFields';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { focusHeading } from '@/components/patient/ArchivedPatient';
import { ClinicalNotesNotice } from '@/components/ClinicalNotesNotice';
import { usePermissions } from '@/lib/permissions';
import { useUpdatePatient } from '@/lib/queries';
import type { Patient } from '@/lib/schemas';

export function EditPatientDialog({ open, onOpenChange, patient }: { open: boolean; onOpenChange: (open: boolean) => void; patient: Patient }) {
  const update = useUpdatePatient(patient.id);
  const canSeeNotes = usePermissions().can('clinical');
  const [revokedLinks, setRevokedLinks] = useState(0);

  return (
    <>
      <FormDialog
        open={open}
        onOpenChange={onOpenChange}
        title="Editar paciente"
        description="Atualize os dados cadastrais do paciente."
        submitLabel="Salvar alterações"
        onSubmit={async (form) => {
          const { revokedContractLinks } = await update.mutateAsync({
            fullName: String(form.get('fullName') ?? ''),
            email: String(form.get('email') ?? '').trim() || null,
            phone: String(form.get('phone') ?? '').trim() || null,
            cpf: String(form.get('cpf') ?? '').trim() || null,
            birthDate: String(form.get('birthDate') ?? '') || null,
            rg: String(form.get('rg') ?? '').trim() || null,
            address: String(form.get('address') ?? '').trim() || null,
            maritalStatus: String(form.get('maritalStatus') ?? '') || null,
            profession: String(form.get('profession') ?? '').trim() || null,
            // Sem ver as observações, enviá-las vazias apagaria o que outra pessoa registrou.
            ...(canSeeNotes && { notes: String(form.get('notes') ?? '').trim() || null }),
          });
          if (revokedContractLinks > 0) setRevokedLinks(revokedContractLinks);
          else toast.success('Dados do paciente atualizados.');
        }}
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Nome completo" name="fullName" required minLength={2} defaultValue={patient.fullName} />
          <Field label="Data de nascimento" name="birthDate" type="date" defaultValue={patient.birthDate ?? ''} />
          <Field label="E-mail" name="email" type="email" defaultValue={patient.email ?? ''} />
          <Field label="Telefone" name="phone" type="tel" defaultValue={patient.phone ?? ''} />
          <CpfField defaultValue={patient.cpf ?? ''} />
          {canSeeNotes ? (
            <Label className="flex-col items-stretch gap-1.5 sm:col-span-2">
              Observações
              <Textarea name="notes" defaultValue={patient.notes ?? ''} />
            </Label>
          ) : <ClinicalNotesNotice existing />}
          <PatientContractFields patient={patient} />
        </div>
      </FormDialog>
      {revokedLinks > 0 && <RevokedLinksDialog patientId={patient.id} count={revokedLinks} onClose={() => setRevokedLinks(0)} />}
    </>
  );
}

/** Depois de salvar: sem um link novo o paciente não consegue assinar, então o aviso espera a pessoa ler. */
function RevokedLinksDialog({ patientId, count, onClose }: { patientId: string; count: number; onClose: () => void }) {
  const canSeeContracts = usePermissions().can('documents'), one = count === 1;
  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      {/* Quem abriu a edição já não está à mão: o foco vai para o nome do paciente. */}
      <DialogContent onCloseAutoFocus={(event) => { event.preventDefault(); focusHeading(); }}>
        <DialogHeader className="pr-6 text-left">
          <DialogTitle className="font-[Manrope] text-xl leading-tight font-bold tracking-tight">{one ? 'O contrato precisa de um link novo' : 'Os contratos precisam de links novos'}</DialogTitle>
          <DialogDescription className="leading-normal text-foreground-soft">
            Os dados foram salvos. Como o telefone mudou, {one ? 'o link de assinatura criado antes não funciona mais' : `os links de assinatura de ${count} contratos criados antes não funcionam mais`}. {canSeeContracts ? `Se o paciente já tinha começado a assinar${one ? '' : ' algum'}, use “Reprocessar PDF”, no menu do contrato, antes de enviar.` : `Peça a quem cuida dos contratos para enviar ${one ? 'um link novo' : 'links novos'}.`}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          {canSeeContracts ? (
            <>
              <Button type="button" variant="outline" onClick={onClose}>Agora não</Button>
              <Button asChild><Link className="text-primary-foreground" to="/pacientes/$patientId" params={{ patientId }} search={{ aba: 'acompanhamentos' }} onClick={onClose}>{one ? 'Ver contrato' : 'Ver contratos'}</Link></Button>
            </>
          ) : <Button type="button" onClick={onClose}>Entendi</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
