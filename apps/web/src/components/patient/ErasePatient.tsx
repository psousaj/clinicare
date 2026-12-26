import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { Trash2 } from 'lucide-react';
import { useState, type FormEvent, type ReactNode } from 'react';
import { FormField, useFieldErrors } from '@/components/FormField';
import { QueryError } from '@/components/QueryState';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { nameRefused, onlyAcceptedQuotes, patientRemovalQuery, recordsRefused, recordsText, removesText, sameName, useErasePatient, type PatientRemoval } from '@/lib/patient-removal';
import type { Patient } from '@/lib/schemas';
import { focusHeading } from './ArchivedPatient';

/** Por que não dá para apagar. `children` diz o que fazer no lugar. */
export function KeepRecords({ records, children }: { records: Record<string, number>; children: ReactNode }) {
  const list = recordsText(records);
  if (onlyAcceptedQuotes(records)) return <p>Este cadastro não pode ser apagado enquanto houver orçamento aceito. Se ele não vale mais, cancele o orçamento antes.</p>;
  return <p>Este cadastro tem {list.length ? new Intl.ListFormat('pt-BR').format(list) : 'registros do paciente'}. A lei ou a clínica precisa guardar esses registros, mesmo os cancelados e excluídos, então não dá para apagar. {children}</p>;
}

/** Na aba Cadastro de um arquivado, só para quem tem `patients.remove`. */
export function EraseArchivedSection({ patient }: { patient: Patient }) {
  const removal = useQuery(patientRemovalQuery(patient.id));
  return (
    <section className="panel" aria-labelledby="ficha-apagar">
      <div className="panel-header"><h2 id="ficha-apagar">Apagar cadastro</h2></div>
      <div className="patient-empty">
        <QueryError query={removal} />
        {removal.isPending && <p role="status">Conferindo se há registros…</p>}
        {removal.data?.action === 'erase' && <p>Este paciente não tem atendimento, cobrança nem registro clínico. Se o cadastro foi um engano, dá para apagar de vez.</p>}
        {removal.data && removal.data.action !== 'erase' && <KeepRecords records={removal.data.records}>Ele continua arquivado.</KeepRecords>}
        {removal.data && <div className="empty:hidden"><ErasePatientButton patient={patient} removal={removal.data} /></div>}
      </div>
    </section>
  );
}

/** O botão some se surgir um registro, mas o diálogo aberto fica para dizer isso. */
export function ErasePatientButton({ patient, removal }: { patient: Patient; removal: PatientRemoval }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      {removal.action === 'erase' && <Button type="button" size="sm" variant="ghost" className="bg-transparent text-destructive first:-ml-2.5 hover:text-destructive" onClick={() => setOpen(true)}><Trash2 aria-hidden="true" /> Apagar cadastro</Button>}
      {open && <ErasePatientDialog patient={patient} removal={removal} onClose={() => setOpen(false)} />}
    </>
  );
}

function ErasePatientDialog({ patient, removal, onClose }: { patient: Patient; removal: PatientRemoval; onClose: () => void }) {
  const client = useQueryClient(), navigate = useNavigate(), erase = useErasePatient();
  const [opener] = useState(() => document.activeElement);
  const { form, errors, clear, show } = useFieldErrors(['confirmName']);
  const blocked = removal.action !== 'erase', removes = removesText(removal.removes);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const confirmName = String(new FormData(event.currentTarget).get('confirmName') ?? '');
    if (show({ confirmName: !confirmName.trim() ? 'Digite o nome completo do paciente.' : sameName(confirmName, patient.fullName) ? undefined : 'O nome não confere. Digite como está no cadastro, com os acentos.' })) return;
    try {
      await erase.mutateAsync({ id: patient.id, confirmName, leave: () => navigate({ to: '/pacientes', search: removal.archived ? { archived: true } : {} }) });
    } catch (error) {
      const records = recordsRefused(error);
      if (records) client.setQueryData(patientRemovalQuery(patient.id).queryKey, (current) => current && { ...current, action: current.archived ? 'unarchive' as const : 'archive' as const, records, removes: undefined });
      if (nameRefused(error)) show({ confirmName: 'O nome do cadastro mudou em outro computador. Feche, atualize a página e confira antes de apagar.' });
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !erase.isPending && onClose()}>
      <DialogContent
        className="max-h-[90vh] overflow-y-auto"
        // Apagar troca de tela, e a recusa tira o botão que abriu o diálogo.
        onCloseAutoFocus={(event) => { if (!opener?.isConnected) { event.preventDefault(); focusHeading(); } }}
      >
        <DialogHeader className="text-left">
          <DialogTitle className="font-[Manrope] text-xl leading-tight font-bold tracking-tight">{blocked ? `Não dá para apagar ${patient.fullName}` : `Apagar ${patient.fullName} de vez?`}</DialogTitle>
          <DialogDescription>{blocked ? 'Surgiu um registro depois que esta tela abriu. Nada foi apagado.' : 'O cadastro some do sistema e não tem volta: não dá para reativar depois.'}</DialogDescription>
        </DialogHeader>
        {blocked ? (
          <>
            <div role="alert" className="text-sm [&_p]:m-0"><KeepRecords records={removal.records}>{removal.archived ? 'Ele continua arquivado.' : 'O caminho é arquivar.'}</KeepRecords></div>
            <DialogFooter className="max-sm:grid-cols-1!"><Button type="button" variant="outline" onClick={onClose}>Fechar</Button></DialogFooter>
          </>
        ) : (
          <form ref={form} noValidate className="grid gap-5" onSubmit={(event) => void submit(event)}>
            {removes.length > 0 ? (
              <div className="grid gap-1 text-sm">
                <strong id="apagar-junto" className="font-semibold">Some junto:</strong>
                <ul aria-labelledby="apagar-junto" className="m-0 grid gap-1 pl-5">{removes.map((text) => <li key={text}>{text}</li>)}</ul>
              </div>
            ) : <p className="m-0 text-sm">Nada mais está ligado a este cadastro.</p>}
            <FormField label="Para confirmar, digite o nome completo" name="confirmName" hint={patient.fullName} error={errors.confirmName}>
              {(control) => <Input {...control} autoComplete="off" autoCapitalize="words" spellCheck={false} disabled={erase.isPending} onChange={() => clear('confirmName')} />}
            </FormField>
            <DialogFooter className="max-sm:grid-cols-1!">
              <Button type="button" variant="outline" disabled={erase.isPending} onClick={onClose}>Voltar</Button>
              <Button type="submit" variant="destructive" disabled={erase.isPending}>{erase.isPending ? 'Apagando…' : 'Apagar de vez'}</Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
