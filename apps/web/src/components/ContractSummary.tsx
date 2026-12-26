import { Link } from '@tanstack/react-router';
import { StatusBadge } from '@/components/StatusBadge';
import { shortDate } from '@/lib/format';
import type { Followup } from '@/lib/schemas';

type Entry = { contract: Followup['contracts'][number]; followup: Followup };

function pendingBadge(status?: string | null) {
  if (status === 'generating') return <StatusBadge tone="warning">Gerando documento</StatusBadge>;
  if (status === 'failed') return <StatusBadge tone="danger">Falha na geração</StatusBadge>;
  return <StatusBadge tone="neutral">Aguardando assinatura</StatusBadge>;
}

// Resumo dos contratos dos acompanhamentos: os pendentes primeiro,
// com atalho para o contrato na aba Acompanhamentos. As ações
// (gerar documento, histórico de assinaturas) moram só no FollowupCard.
export function ContractSummary({ followups, patientId }: { followups: Followup[]; patientId: string }) {
  const entries: Entry[] = followups.flatMap((followup) =>
    followup.contracts
      .filter((contract) => contract.id && contract.status !== 'cancelled')
      .map((contract) => ({ contract, followup })),
  );
  if (entries.length === 0) return null;
  const ordered = [...entries.filter(({ contract }) => !contract.signedAt), ...entries.filter(({ contract }) => !!contract.signedAt)];

  return (
    <section className="panel" aria-label="Contratos">
      <div className="panel-header"><h2>Contratos</h2></div>
      <ul className="patient-rows">
        {ordered.map(({ contract, followup }) => (
          <li key={contract.id}>
            <div className="patient-row-main">
              <Link className="patient-link" to="/pacientes/$patientId" params={{ patientId }} search={{ aba: 'acompanhamentos' }} hash={`followup-contract-${contract.id}`}>{contract.title ?? 'Contrato'}</Link>
              <small>{followup.offerName}{contract.signedAt ? ` · assinado em ${shortDate(contract.signedAt)}` : ''}</small>
              {contract.status === 'failed' && contract.generationError && <small>{contract.generationError}</small>}
            </div>
            {contract.signedAt ? <StatusBadge tone="success">Assinado</StatusBadge> : pendingBadge(contract.status)}
          </li>
        ))}
      </ul>
    </section>
  );
}
