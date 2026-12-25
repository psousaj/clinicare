import { useState } from 'react';
import { PaymentDialog } from '@/components/dialogs';
import { ChargeRow } from '@/components/finance/PaymentsPanel';
import { PixChargeDialog } from '@/components/pix/PixChargeDialog';
import { Button } from '@/components/ui/button';
import { count } from '@/lib/finance';
import { offerKinds, shortDate } from '@/lib/format';
import { isStandaloneCharge } from '@/lib/payments';
import type { Appointment, Followup } from '@/lib/schemas';

const RECENT = 5;

/** Cobranças de um paciente (avulsos ou acompanhamentos), para receber ali mesmo. Só para quem tem `payments`. `noun` nomeia o que falta mostrar; `readOnly` tira as ações de receber. `appointment` é o agendamento de onde se está recebendo. */
export function StandaloneCharges({ charges, noun = ['atendimento avulso', 'atendimentos avulsos'], readOnly = false, appointment }: { charges: Followup[]; appointment?: Appointment | undefined; readOnly?: boolean; noun?: readonly [string, string] }) {
  const [all, setAll] = useState(false);
  const [paying, setPaying] = useState<Followup | null>(null);
  const [chargingId, setChargingId] = useState<string | null>(null);
  // Pelo id, para o diálogo acompanhar o saldo quando a lista recarrega.
  const charging = charges.find(({ id }) => id === chargingId);
  const hidden = charges.length - RECENT;
  return (
    <>
      <ul className="m-0 grid list-none p-0">
        {(all ? charges : charges.slice(0, RECENT)).map((charge) => (
          <ChargeRow key={charge.id} readOnly={readOnly} followup={charge} heading={charge.offerName} detail={isStandaloneCharge(charge) ? charge.completedAt ? `Realizado em ${shortDate(charge.completedAt)}` : undefined : offerKinds[charge.offerType]} onPay={() => setPaying(charge)} onCharge={() => setChargingId(charge.id)} />
        ))}
      </ul>
      {hidden > 0 && <Button type="button" variant="outline" className="mt-4 w-full" aria-expanded={all} onClick={() => setAll(!all)}>{all ? 'Mostrar só os últimos' : `Ver mais ${count(hidden, ...noun)}`}</Button>}
      {charging && <PixChargeDialog key={charging.id} followup={charging} appointment={appointment} onClose={() => setChargingId(null)} />}
      <PaymentDialog followup={paying} appointment={appointment} onClose={() => setPaying(null)} />
    </>
  );
}
