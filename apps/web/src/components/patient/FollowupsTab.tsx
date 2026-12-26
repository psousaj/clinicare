import { useRouterState } from '@tanstack/react-router';
import { useEffect } from 'react';
import { FollowupCard } from '@/components/FollowupCard';
import { QueryError } from '@/components/QueryState';
import { Button } from '@/components/ui/button';
import { isStandaloneCharge } from '@/lib/payments';
import { usePermissions } from '@/lib/permissions';
import type { Followup } from '@/lib/schemas';
import { attendancesOf, isCancelled, isStandalone, procedureOf, usePatientFollowups, usePatientRecord, type PatientTabProps } from './record';

const isClosed = ({ status }: Followup) => status === 'completed' || status === 'cancelled';

/** Combos, planos e eventos contratados. Quem não vê dado clínico acompanha as sessões e o saldo, sem as ações de quem atende. */
export function FollowupsTab({ patientId, readOnly, openDialog }: PatientTabProps) {
  const canSeeClinical = usePermissions().can('clinical'), canStart = canSeeClinical && !readOnly;
  const { history } = usePatientRecord(patientId);
  const { query, followups } = usePatientFollowups(patientId, readOnly);
  const contracted = followups.filter((followup) => !isStandaloneCharge(followup));
  const running = contracted.filter((followup) => !isClosed(followup)), closed = contracted.filter(isClosed);

  // Atalho de um contrato do Resumo: a lista pode chegar depois da navegação, então a rolagem espera por ela.
  const target = useRouterState({ select: (state) => state.location.hash });
  const found = !!target && contracted.some((followup) => hasContract(followup, target));
  useEffect(() => {
    if (found) document.getElementById(target)?.scrollIntoView({ block: 'start' });
  }, [found, target]);

  // Avulso com o mesmo nome de um procedimento contratado não abate o plano: é o que deixa o "0 de 12" confuso.
  const contractedNames = new Set(contracted.flatMap((followup) => followup.items.map((item) => item.procedureName.toLowerCase())));
  const unlinked = attendancesOf(history).filter((entry) => isStandalone(entry) && !isCancelled(entry) && contractedNames.has(procedureOf(entry).toLowerCase()));
  const one = unlinked.length === 1;
  const cards = (list: Followup[]) => list.map((followup) => <FollowupCard key={followup.id} followup={followup} patientId={patientId} readOnly={readOnly} startExpanded={!!target && hasContract(followup, target)} />);

  return (
    <section className="patient-followups" aria-labelledby="ficha-acompanhamentos">
      <div className="patient-section-header">
        <h2 id="ficha-acompanhamentos">Acompanhamentos</h2>
        {canStart && contracted.length > 0 && <Button type="button" size="sm" variant="outline" onClick={() => openDialog('followup')}>Novo acompanhamento</Button>}
      </div>
      <QueryError query={query} />
      {query.isPending && <p role="status" className="m-0 text-sm text-foreground-quiet">Carregando acompanhamentos…</p>}
      {!readOnly && unlinked.length > 0 && (
        <p role="note" className="m-0 rounded-lg bg-warning-soft p-3 text-sm text-warning-ink">
          {unlinked.length} {one ? 'atendimento avulso' : 'atendimentos avulsos'} com nome igual ao do plano ({[...new Set(unlinked.map(procedureOf))].join(', ')}): {one ? 'não abate' : 'não abatem'} as sessões contratadas. Para abater, marque a sessão dentro do acompanhamento, no agendamento ou em “Registrar atendimento”. O que for avulso nunca abate.
        </p>
      )}
      {query.isSuccess && contracted.length === 0 && (
        <div className="panel patient-empty">
          <p>{readOnly ? 'Nenhum acompanhamento contratado.' : canSeeClinical ? 'Inicie um acompanhamento para registrar sessões de um combo, plano ou evento.' : 'Nenhum acompanhamento contratado. Quem atende inicia o acompanhamento.'}</p>
          {canStart && <Button type="button" size="sm" variant="outline" onClick={() => openDialog('followup')}>Novo acompanhamento</Button>}
        </div>
      )}
      {running.length > 0 && <div>{cards(running)}</div>}
      {closed.length > 0 && <div>{running.length > 0 && <h3>Encerrados</h3>}{cards(closed)}</div>}
    </section>
  );
}

const hasContract = (followup: Followup, target: string) => followup.contracts.some(({ id }) => id && target === `followup-contract-${id}`);
