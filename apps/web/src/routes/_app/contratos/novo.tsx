import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { ContractFormPage } from '@/components/ContractFormPage';
import { useCreateContract } from '@/lib/queries';

export const Route = createFileRoute('/_app/contratos/novo')({ staticData: { access: 'catalog.write' }, component: NewContract });

function NewContract() {
  const navigate = useNavigate();
  const create = useCreateContract();
  return (
    <ContractFormPage
      heading="Novo contrato"
      submitLabel="Salvar contrato"
      saving={create.isPending}
      onSave={async (data) => {
        const created = (await create.mutateAsync(data)) as { id?: string };
        if (created?.id) await navigate({ to: '/contratos/$contractId', params: { contractId: created.id } });
        else await navigate({ to: '/contratos' });
      }}
    />
  );
}
