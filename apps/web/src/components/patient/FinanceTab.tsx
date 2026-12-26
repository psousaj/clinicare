import { dueOf, receivedOf } from '@/components/finance/PaymentsPanel';
import { StandaloneCharges } from '@/components/finance/StandaloneCharges';
import { QueryError } from '@/components/QueryState';
import { currency } from '@/lib/format';
import { followupBalance, isStandaloneCharge } from '@/lib/payments';
import { usePermissions } from '@/lib/permissions';
import type { Followup } from '@/lib/schemas';
import { usePatientFollowups, type PatientTabProps } from './record';

const total = (charges: Followup[], amount: (charge: Followup) => number) => currency(charges.reduce((sum, charge) => sum + amount(charge), 0));

/** O saldo do paciente e cada cobrança, para receber ali mesmo. Só para quem tem `payments`. */
export function FinanceTab({ patientId, readOnly }: PatientTabProps) {
  const canSeeClinical = usePermissions().can('clinical');
  const { query, followups } = usePatientFollowups(patientId, readOnly);
  // Sem os pagamentos na resposta não há saldo a calcular.
  const charges = followups.filter((followup) => followupBalance(followup) !== null);
  const contracted = charges.filter((charge) => !isStandaloneCharge(charge)), standalone = charges.filter(isStandaloneCharge);
  return (
    <>
      <QueryError query={query} />
      {query.isPending && <p role="status" className="m-0 text-sm text-foreground-quiet">Carregando cobranças…</p>}
      {query.isSuccess && charges.length === 0 && (
        <div className="panel patient-empty"><p>Nada para receber deste paciente. {readOnly ? '' : canSeeClinical ? 'Inicie um acompanhamento ou registre um atendimento avulso, e a cobrança aparece aqui.' : 'A cobrança aparece aqui quando quem atende iniciar um acompanhamento ou realizar um atendimento avulso.'}</p></div>
      )}
      {charges.length > 0 && (
        <dl className="patient-balance" aria-label="Saldo do paciente">
          <div><dt>Falta receber</dt><dd>{total(charges, dueOf)}</dd></div>
          <div><dt>Já recebido</dt><dd>{total(charges, receivedOf)}</dd></div>
        </dl>
      )}
      {readOnly && charges.some((charge) => dueOf(charge) > 0) && <p role="note" className="m-0 text-sm text-foreground-quiet">Enquanto o paciente estiver arquivado, o que falta receber não entra no a receber da clínica.</p>}
      {standalone.length > 0 && (
        <section className="panel" aria-labelledby="ficha-avulsos">
          <div className="panel-header"><h2 id="ficha-avulsos">Atendimentos avulsos</h2></div>
          <StandaloneCharges charges={standalone} readOnly={readOnly} />
        </section>
      )}
      {contracted.length > 0 && (
        <section className="panel" aria-labelledby="ficha-contratado">
          <div className="panel-header"><h2 id="ficha-contratado">Acompanhamentos</h2></div>
          <StandaloneCharges charges={contracted} readOnly={readOnly} noun={['acompanhamento', 'acompanhamentos']} />
        </section>
      )}
    </>
  );
}
