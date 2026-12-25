import { useState } from 'react';
import { PaymentDialog } from '@/components/dialogs';
import { ChargeRow } from '@/components/finance/PaymentsPanel';
import { PixChargeDialog } from '@/components/pix/PixChargeDialog';
import { Button } from '@/components/ui/button';
import { count } from '@/lib/finance';
import { shortDate } from '@/lib/format';
import type { Followup } from '@/lib/schemas';

const RECENT = 5;

/** Cobranças de atendimentos avulsos, para receber ali mesmo. Só para quem tem `payments`. */
export function StandaloneCharges({ charges }: { charges: Followup[] }) {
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
          <ChargeRow key={charge.id} followup={charge} heading={charge.offerName} detail={charge.completedAt ? `Realizado em ${shortDate(charge.completedAt)}` : undefined} onPay={() => setPaying(charge)} onCharge={() => setChargingId(charge.id)} />
        ))}
      </ul>
      {hidden > 0 && <Button type="button" variant="outline" className="mt-4 w-full" aria-expanded={all} onClick={() => setAll(!all)}>{all ? 'Mostrar só os últimos' : `Ver mais ${count(hidden, 'atendimento avulso', 'atendimentos avulsos')}`}</Button>}
      {charging && <PixChargeDialog key={charging.id} followup={charging} onClose={() => setChargingId(null)} />}
      <PaymentDialog followup={paying} onClose={() => setPaying(null)} />
    </>
  );
}
