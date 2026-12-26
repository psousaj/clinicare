import { useQuery } from '@tanstack/react-query';
import { createFileRoute, Link } from '@tanstack/react-router';
import { ArrowLeft } from 'lucide-react';
import { ContractEditPage } from '@/components/contracts/ContractEditPage';
import { QueryError } from '@/components/QueryState';
import { contractsQuery } from '@/lib/queries';

export const Route = createFileRoute('/_app/contratos/$contractId')({ staticData: { access: 'catalog.write', ownHeader: true, noticesAtBottom: true }, component: EditContract });

function EditContract() {
  const { contractId } = Route.useParams();
  const contracts = useQuery(contractsQuery);
  const contract = contracts.data?.find((candidate) => candidate.id === contractId);
  // Sem a versão na chave: publicar não pode remontar o editor.
  if (contract) return <ContractEditPage key={contract.id} contract={contract} />;
  return (
    <section className="panel">
      <Link to="/contratos" className="text-button inline-flex items-center gap-1.5"><ArrowLeft size={14} aria-hidden="true" /> Contratos</Link>
      <QueryError query={contracts} />
      {/* Logo depois de criar, a lista guardada ainda não tem o contrato: espera a releitura antes de dizer que não existe. */}
      {contracts.isFetching ? <p role="status" className="text-sm text-muted-foreground">Carregando o contrato…</p> : contracts.isSuccess && <p className="text-sm" role="alert">Contrato não encontrado. Ele pode ter sido excluído.</p>}
    </section>
  );
}
