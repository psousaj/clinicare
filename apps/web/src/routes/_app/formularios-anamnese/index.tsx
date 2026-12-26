import { useQuery } from '@tanstack/react-query';
import { createFileRoute, Link } from '@tanstack/react-router';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { QueryError } from '@/components/QueryState';
import { VersionsButton } from '@/components/VersionsDialog';
import { Button } from '@/components/ui/button';
import { count } from '@/lib/finance';
import { usePermissions } from '@/lib/permissions';
import { anamnesesQuery, useDeleteAnamnesis } from '@/lib/queries';
import type { Anamnesis } from '@/lib/schemas';
import { sectionsOf } from '@/lib/anamnesisSteps';
import { fieldCount, originLabel } from '@/lib/versions';

export const Route = createFileRoute('/_app/formularios-anamnese/')({ staticData: { access: 'catalog.read' }, component: Anamneses });

function Anamneses() {
  const anamneses = useQuery(anamnesesQuery);
  const { can } = usePermissions();
  const canEdit = can('anamnesis.write');
  // Excluir derruba a exigência em todos os procedimentos: é decisão de quem cuida do catálogo.
  const canRemove = can('catalog.write');
  const [removing, setRemoving] = useState<Anamnesis | null>(null);
  const create = <Button className="h-11" asChild><Link to="/formularios-anamnese/modelos"><Plus aria-hidden="true" /> Novo formulário</Link></Button>;
  const forms = anamneses.data ?? [];
  return (
    <section className="panel">
      <div className="panel-header"><h2>Formulários de anamnese</h2>{canEdit && forms.length > 0 && create}</div>
      <QueryError query={anamneses} />
      {anamneses.isPending && <p role="status" className="m-0 text-sm text-foreground/75">Carregando os formulários…</p>}
      {anamneses.isSuccess && forms.length === 0 && (
        <div className="grid justify-items-start gap-4 py-2">
          <div className="grid max-w-xl gap-1">
            <h3 className="m-0 text-base font-semibold">Nenhum formulário ainda</h3>
            <p className="m-0 text-sm leading-normal text-foreground/75">{canEdit ? 'Crie o primeiro do zero ou a partir de um modelo pronto. Depois, ' + (canRemove ? 'vincule o formulário a um procedimento' : 'um administrador vincula o formulário a um procedimento') + ': o paciente responde pelo celular, por um link.' : 'Quando a clínica criar formulários, eles aparecem aqui.'}</p>
          </div>
          {canEdit && create}
        </div>
      )}
      {forms.length > 0 && (
        <ul className="m-0 grid list-none p-0">
          {forms.map((anamnesis) => <FormRow key={anamnesis.id} anamnesis={anamnesis} canEdit={canEdit} onRemove={canRemove ? () => setRemoving(anamnesis) : undefined} />)}
        </ul>
      )}
      {removing && <RemoveDialog anamnesis={removing} onClose={() => setRemoving(null)} />}
    </section>
  );
}

function FormRow({ anamnesis, canEdit, onRemove }: { anamnesis: Anamnesis; canEdit: boolean; onRemove?: () => void }) {
  const current = anamnesis.versions.at(-1), sections = current ? sectionsOf(current.schema as Record<string, unknown>).length : 0;
  const origin = current?.origin && current.origin !== 'created' ? ` (${originLabel(current).toLowerCase()})` : '';
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-0 border-t border-solid border-border py-3.5 first:border-t-0">
      <div className="min-w-0 flex-[1_1_16rem] [overflow-wrap:anywhere]">
        <strong className="text-[15px] font-semibold">{anamnesis.title}</strong>
        <p className="m-0 mt-0.5 text-[13px] leading-normal text-foreground/75">
          {current && `${count(fieldCount(current), 'campo', 'campos')}${sections ? ` em ${count(sections, 'seção', 'seções')}` : ''}, `}validade de {count(anamnesis.validityMonths, 'mês', 'meses')}{current && `, versão ${current.version}${origin}`}
        </p>
      </div>
      {canEdit && (
        <div className="flex flex-wrap items-center gap-2 [&_[data-slot=button]]:h-11">
          <Button variant="outline" size="sm" asChild><Link to="/formularios-anamnese/$anamnesisId" params={{ anamnesisId: anamnesis.id }}><Pencil aria-hidden="true" /> Editar{' '}<span className="sr-only">{anamnesis.title}</span></Link></Button>
          <VersionsButton anamnesis={anamnesis} />
          {onRemove && <Button type="button" variant="ghost" size="icon" className="w-11 bg-transparent text-destructive" onClick={onRemove} aria-label={`Excluir ${anamnesis.title}`}><Trash2 aria-hidden="true" /></Button>}
        </div>
      )}
    </li>
  );
}

function RemoveDialog({ anamnesis, onClose }: { anamnesis: Anamnesis; onClose: () => void }) {
  const remove = useDeleteAnamnesis();
  return (
    <ConfirmDialog title={`Excluir “${anamnesis.title}”?`} confirmLabel="Excluir formulário" pendingLabel="Excluindo…" destructive pending={remove.isPending} onClose={() => !remove.isPending && onClose()} onConfirm={() => { remove.mutateAsync(anamnesis.id).then(onClose, () => undefined); }}>
      Ele sai da lista e não é mais pedido em novos atendimentos. As respostas já enviadas continuam na ficha de cada paciente.
    </ConfirmDialog>
  );
}
