import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Archive } from 'lucide-react';
import { useState } from 'react';
import { QueryError } from '@/components/QueryState';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { clinicToday, count } from '@/lib/finance';
import { currency, dateAndTime } from '@/lib/format';
import { patientRemovalQuery, refusedArchive, useArchivePatient, type PendingItem } from '@/lib/patient-removal';
import type { Patient } from '@/lib/schemas';
import { focusHeading } from './ArchivedPatient';
import { ErasePatientButton, KeepRecords } from './ErasePatient';

const WHAT_HAPPENS = 'O cadastro sai das listas, da busca, da agenda, do radar e do a receber. A ficha continua guardada, só para leitura, e o que já foi recebido continua nos relatórios. Dá para reativar depois.';

/** Na aba Cadastro, só para quem tem `patients.remove`. */
export function ArchivePatientSection({ patient }: { patient: Patient }) {
  const removal = useQuery(patientRemovalQuery(patient.id));
  const [open, setOpen] = useState(false);
  return (
    <section className="panel" aria-labelledby="ficha-arquivar">
      <div className="panel-header"><h2 id="ficha-arquivar">Arquivar paciente</h2></div>
      <div className="patient-empty">
        <p>{WHAT_HAPPENS}</p>
        <QueryError query={removal} />
        {removal.isPending && <p role="status">Conferindo o que está em aberto…</p>}
        {!!removal.data?.pending.length && <PendingItems patientId={patient.id} items={removal.data.pending} />}
        {removal.data?.action === 'erase' && <p>Este paciente ainda não tem atendimento, cobrança nem registro clínico. Se o cadastro foi um engano, dá para apagar de vez.</p>}
        {removal.data?.action === 'archive' && <KeepRecords records={removal.data.records}>O caminho é arquivar.</KeepRecords>}
        {removal.data && (
          <div className="flex flex-wrap gap-2 empty:hidden">
            {removal.data.pending.length === 0 && <Button type="button" size="sm" variant="outline" onClick={() => setOpen(true)}><Archive aria-hidden="true" /> Arquivar paciente</Button>}
            <ErasePatientButton patient={patient} removal={removal.data} />
          </div>
        )}
      </div>
      {open && <ArchivePatientDialog patient={patient} onClose={() => setOpen(false)} />}
    </section>
  );
}

/** Confirma o arquivamento, ou mostra o que resolver antes. Serve à ficha e à lista; monte só enquanto estiver aberto. */
export function ArchivePatientDialog({ patient, onClose }: { patient: Patient; onClose: () => void }) {
  const client = useQueryClient();
  const query = patientRemovalQuery(patient.id), removal = useQuery(query);
  const archive = useArchivePatient();
  const [opener] = useState(() => document.activeElement);
  const data = removal.data, blocked = !!data?.pending.length, balance = data?.openBalanceCents ?? 0;

  async function confirm() {
    try {
      await archive.mutateAsync({ id: patient.id, acceptOpenBalance: balance > 0 });
      onClose();
    } catch (error) {
      // Surgiu algo depois da conferência: o diálogo passa a mostrar isso e pede de novo.
      const refused = refusedArchive(error);
      if (refused) client.setQueryData(query.queryKey, (current) => current && { ...current, ...refused });
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !archive.isPending && onClose()}>
      <DialogContent
        className="max-h-[90vh] overflow-y-auto"
        // Arquivar tira da tela o botão que abriu o diálogo.
        onCloseAutoFocus={(event) => { if (!opener?.isConnected) { event.preventDefault(); focusHeading(); } }}
      >
        <DialogHeader className="text-left">
          <DialogTitle className="font-[Manrope] text-xl font-bold tracking-tight">{blocked ? `Ainda não dá para arquivar ${patient.fullName}` : `Arquivar ${patient.fullName}?`}</DialogTitle>
          <DialogDescription>{blocked ? 'O que está em aberto se perderia de vista.' : WHAT_HAPPENS}</DialogDescription>
        </DialogHeader>
        <QueryError query={removal} />
        {removal.isPending && <p role="status" className="m-0 text-sm text-foreground-quiet">Conferindo o que está em aberto…</p>}
        {blocked && <PendingItems patientId={patient.id} items={data.pending} />}
        {!blocked && balance > 0 && (
          <p role="status" className="m-0 rounded-lg border border-solid border-warning-border bg-warning-soft p-3 text-sm text-warning-ink">
            <strong className="font-semibold">Falta receber {currency(balance)} deste paciente.</strong> Ao arquivar, esse valor sai do a receber da clínica. Se reativar, ele volta.
          </p>
        )}
        {!blocked && !!data?.anamnesisLinks && <p className="m-0 text-sm">{count(data.anamnesisLinks, 'link de anamnese sem resposta deixa', 'links de anamnese sem resposta deixam')} de funcionar, e reativar não {data.anamnesisLinks === 1 ? 'o traz' : 'os traz'} de volta.</p>}
        <DialogFooter className="max-sm:grid-cols-1!">
          <Button type="button" variant="outline" disabled={archive.isPending} onClick={onClose}>{blocked ? 'Fechar' : 'Voltar'}</Button>
          {!blocked && <Button type="button" disabled={!data || archive.isPending} onClick={() => void confirm()}>{archive.isPending ? 'Arquivando…' : balance > 0 ? 'Arquivar com saldo em aberto' : 'Arquivar paciente'}</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function PendingItems({ patientId, items }: { patientId: string; items: PendingItem[] }) {
  return (
    <div role="group" aria-label="Resolva antes de arquivar" className="patient-pending grid w-full gap-2">
      <strong className="text-sm font-semibold">Resolva antes de arquivar:</strong>
      <ul className="patient-rows">
        {items.map((item) => <li key={`${item.type}-${item.id}`}><PendingRow patientId={patientId} item={item} /></li>)}
      </ul>
    </div>
  );
}

function PendingRow({ patientId, item: { type, id, label, startsAt } }: { patientId: string; item: PendingItem }) {
  const followups = { to: '/pacientes/$patientId', params: { patientId }, search: { aba: 'acompanhamentos' } } as const;
  if (type === 'followup') return <div className="patient-row-main"><Link className="patient-link" {...followups}>{label}</Link><small>Acompanhamento em aberto: conclua ou cancele.</small></div>;
  if (type === 'contract') return <div className="patient-row-main"><Link className="patient-link" {...followups} hash={`followup-contract-${id}`}>{label}</Link><small>Contrato sem todas as assinaturas: conclua, ou cancele o acompanhamento.</small></div>;
  if (type === 'appointment' && startsAt) {
    const late = Date.parse(startsAt) < Date.now();
    return (
      <div className="patient-row-main">
        <Link className="patient-link" to="/agenda" search={late ? { vencidos: clinicToday(new Date(startsAt)) } : {}}>Agendamento de {dateAndTime(startsAt)}</Link>
        <small>{late ? 'Já passou: registre o atendimento ou a falta na agenda.' : 'Cancele na agenda, ou espere acontecer.'}</small>
      </div>
    );
  }
  // O rótulo de uma operação é o nome interno dela: não diz nada a quem lê.
  return <div className="patient-row-main"><strong>{type === 'operation' ? 'Operação em andamento no sistema' : label ?? 'Pendência em aberto'}</strong>{type === 'operation' && <small>Tente de novo em alguns minutos. Se continuar, fale com o suporte.</small>}</div>;
}
