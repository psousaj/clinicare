import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { dueOf } from '@/components/finance/PaymentsPanel';
import { StandaloneCharges } from '@/components/finance/StandaloneCharges';
import { QueryError } from '@/components/QueryState';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { currency } from '@/lib/format';
import { patientChargesQuery } from '@/lib/reception';
import '@/components/reception/reception.css';

/** As cobranças em aberto de um paciente, para receber uma por vez. */
export function ReceiveDialog({ patient, onClose }: { patient: { id: string; name: string }; onClose: () => void }) {
  const charges = useQuery(patientChargesQuery(patient.id)), { data } = charges;
  // A que for quitada aqui continua na lista, com o recibo à mão, até o diálogo fechar.
  const [opened, setOpened] = useState<string[] | null>(null);
  if (data && charges.isFetchedAfterMount && !opened) setOpened(data.filter((charge) => dueOf(charge) > 0).map(({ id }) => id));
  const shown = (data ?? []).filter((charge) => dueOf(charge) > 0 || opened?.includes(charge.id));
  const due = shown.reduce((sum, charge) => sum + dueOf(charge), 0);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="reception-receive max-h-[90vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader className="text-left">
          <DialogTitle className="font-[Manrope] text-xl font-bold tracking-tight wrap-anywhere">Receber de {patient.name}</DialogTitle>
          <DialogDescription>{!data ? 'Cobranças em aberto' : due > 0 ? `Falta receber ${currency(due)}` : shown.length ? 'Tudo recebido' : 'Nada em aberto'}</DialogDescription>
        </DialogHeader>
        {charges.isPending && <p role="status" className="m-0 text-sm text-[#5b6862]">Carregando cobranças…</p>}
        <QueryError query={charges} />
        {data && shown.length === 0 && <p className="m-0 text-sm text-[#5b6862]">Este paciente não tem cobrança em aberto. Talvez já tenham recebido em outro computador.</p>}
        {shown.length > 0 && <StandaloneCharges charges={shown} noun={['cobrança', 'cobranças']} />}
      </DialogContent>
    </Dialog>
  );
}
