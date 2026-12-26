import { createFileRoute } from '@tanstack/react-router';
import { NewContractForm } from '@/components/contracts/NewContractForm';

export const Route = createFileRoute('/_app/contratos/novo')({ staticData: { access: 'catalog.write', ownHeader: true }, component: NewContractForm });
