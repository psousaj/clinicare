import { offerFeature, useEntitlements } from '@/lib/entitlements';
import { usePermissions } from '@/lib/permissions';
import type { Appointment, Followup } from '@/lib/schemas';

/** O que um pagamento recebido a partir de um agendamento manda: ele só vai junto se tiver um item do acompanhamento pago. */
export const appointmentPaid = (appointment: Appointment | undefined, followup: Followup) =>
  appointment?.items.some(({ followupId }) => followupId === followup.id) ? { appointmentId: appointment.id } : {};

/** A cobrança de um atendimento avulso realizado: vem na lista de acompanhamentos, mas não é um (ADR 0018). */
export const isStandaloneCharge = (followup: Followup) => followup.offerType === 'procedure';

/**
 * Recebido e saldo de um acompanhamento, em centavos. `null` quando a API omitiu os pagamentos (sem a permissão):
 * não há saldo a mostrar, e zero pareceria "nada recebido".
 */
export function followupBalance(followup: Followup): { received: number; due: number } | null {
  if (!followup.payments) return null;
  const received = followup.payments.reduce((sum, payment) => sum + payment.amountCents, 0);
  return { received, due: Math.max(followup.priceCents - received, 0) };
}

/** Se dá para cobrar este acompanhamento no Pix: as mesmas exigências da API (permissão, plano, estado e saldo). */
export function useCanChargePix() {
  const { can } = usePermissions();
  const { has } = useEntitlements();
  return (followup: Followup) => {
    const requires = offerFeature(followup.offerType);
    return can('payments') && has('finance.pix_charge') && (requires === null || has(requires))
      && followup.status !== 'cancelled' && (followupBalance(followup)?.due ?? 0) > 0;
  };
}
