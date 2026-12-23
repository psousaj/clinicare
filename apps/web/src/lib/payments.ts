import type { Followup } from '@/lib/schemas';

/**
 * Recebido e saldo de um acompanhamento, em centavos. `null` quando a API omitiu os pagamentos (sem a permissão):
 * não há saldo a mostrar, e zero pareceria "nada recebido".
 */
export function followupBalance(followup: Followup): { received: number; due: number } | null {
  if (!followup.payments) return null;
  const received = followup.payments.reduce((sum, payment) => sum + payment.amountCents, 0);
  return { received, due: Math.max(followup.priceCents - received, 0) };
}
