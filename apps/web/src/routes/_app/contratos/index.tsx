import '@/components/contracts/contracts.css';
import { useQuery } from '@tanstack/react-query';
import { createFileRoute, Link } from '@tanstack/react-router';
import { Ellipsis, FileText, History, Pencil, Plus, Trash2 } from 'lucide-react';
import { useRef, useState } from 'react';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { publication, useContractScope } from '@/components/contracts/contract';
import { ContractVersionsDialog } from '@/components/contracts/ContractDialogs';
import { QueryError } from '@/components/QueryState';
import { StatusBadge } from '@/components/StatusBadge';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { usePermissions } from '@/lib/permissions';
import { contractsQuery, useDeleteContract } from '@/lib/queries';
import type { Contract } from '@/lib/schemas';

export const Route = createFileRoute('/_app/contratos/')({ staticData: { access: 'catalog.read' }, component: Contracts });

function Contracts() {
  const contracts = useQuery(contractsQuery);
  const canEdit = usePermissions().can('catalog.write');
  const empty = contracts.isSuccess && contracts.data.length === 0;
  return (
    <section className="panel" aria-labelledby="contracts-title">
      <div className="panel-header"><h2 id="contracts-title" tabIndex={-1}>Contratos</h2>{canEdit && !empty && <Button asChild className="pointer-coarse:h-11"><Link to="/contratos/novo"><Plus size={17} aria-hidden="true" /> Novo contrato</Link></Button>}</div>
      <QueryError query={contracts} />
      {contracts.isPending && <p role="status" className="text-sm text-muted-foreground">Carregando os contratos…</p>}
      {empty && (
        <div className="contract-empty">
          <FileText aria-hidden="true" />
          <strong>Nenhum contrato ainda</strong>
          <p>{canEdit ? 'Escreva uma vez, ou traga do Word, e a clínica gera o documento de cada paciente com os dados já preenchidos.' : 'Quando um administrador criar os contratos da clínica, eles aparecem aqui.'}</p>
          {canEdit && <Button asChild className="pointer-coarse:h-11"><Link to="/contratos/novo"><Plus size={17} aria-hidden="true" /> Criar o primeiro contrato</Link></Button>}
        </div>
      )}
      {!!contracts.data?.length && <ul className="contract-list">{contracts.data.map((contract) => <ContractRow key={contract.id} contract={contract} canEdit={canEdit} />)}</ul>}
    </section>
  );
}

function ContractRow({ contract, canEdit }: { contract: Contract; canEdit: boolean }) {
  const remove = useDeleteContract();
  const scope = useContractScope()(contract), { label, pending, tone } = publication(contract);
  const [dialog, setDialog] = useState<'versions' | 'remove' | null>(null);
  const more = useRef<HTMLButtonElement>(null);
  // Excluído, o contrato some da lista: o foco vai para o título dela.
  const returnFocus = (event: Event) => { event.preventDefault(); (more.current?.isConnected ? more.current : document.getElementById('contracts-title'))?.focus(); };
  return (
    <li>
      <FileText aria-hidden="true" />
      <div>
        {canEdit ? <Link to="/contratos/$contractId" params={{ contractId: contract.id }}>{contract.title}</Link> : <strong>{contract.title}</strong>}
        <small>{scope}{pending && ' · Há mudanças ainda não publicadas'}</small>
      </div>
      <StatusBadge tone={tone}>{label}</StatusBadge>
      {canEdit && (
        <div className="contract-row-actions">
          <Button variant="outline" size="sm" asChild className="pointer-coarse:h-11"><Link to="/contratos/$contractId" params={{ contractId: contract.id }} aria-label={`Editar ${contract.title}`}><Pencil aria-hidden="true" /> Editar</Link></Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild><Button ref={more} type="button" variant="ghost" size="icon-sm" className="bg-transparent pointer-coarse:size-11" aria-label={`Mais ações de ${contract.title}`}><Ellipsis aria-hidden="true" /></Button></DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => setDialog('versions')}><History aria-hidden="true" /> Histórico de versões</DropdownMenuItem>
              <DropdownMenuItem className="text-destructive data-[highlighted]:text-destructive" onSelect={() => setDialog('remove')}><Trash2 aria-hidden="true" /> Excluir</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      )}
      {dialog === 'versions' && <ContractVersionsDialog contract={contract} onClose={() => setDialog(null)} onCloseAutoFocus={returnFocus} />}
      {dialog === 'remove' && (
        <ConfirmDialog
          title="Excluir este contrato?" confirmLabel="Excluir contrato" pendingLabel="Excluindo…" destructive pending={remove.isPending}
          onClose={() => setDialog(null)} onCloseAutoFocus={returnFocus} onConfirm={() => remove.mutate(contract.id, { onSettled: () => setDialog(null) })}
        >
          <strong>{contract.title}</strong> sai da lista e não pode mais ser usado em planos novos. Os contratos já gerados para pacientes continuam guardados.
        </ConfirmDialog>
      )}
    </li>
  );
}
