import { useQuery } from '@tanstack/react-query';
import { createFileRoute, Link } from '@tanstack/react-router';
import { ClipboardList, Pencil, Trash2 } from 'lucide-react';
import { QueryError } from '@/components/QueryState';
import { VersionsButton } from '@/components/VersionsDialog';
import { Button } from '@/components/ui/button';
import { usePermissions } from '@/lib/permissions';
import { anamnesesQuery, useDeleteAnamnesis } from '@/lib/queries';
import { originLabel } from '@/lib/versions';

export const Route = createFileRoute('/_app/formularios-anamnese/')({ staticData: { access: 'catalog.read' }, component: Anamneses });

function Anamneses() {
  const anamneses = useQuery(anamnesesQuery);
  const remove = useDeleteAnamnesis();
  const canEdit = usePermissions().can('catalog.write');
  return (
    <section className="panel">
      <div className="panel-header"><h2>Formulários de anamnese</h2>{canEdit && <Button asChild><Link to="/formularios-anamnese/nova">＋ Novo formulário de anamnese</Link></Button>}</div>
      <QueryError query={anamneses} />
      {anamneses.isSuccess && anamneses.data.length === 0 && <p className="text-sm text-muted-foreground">Nenhum formulário cadastrado.</p>}
      {(anamneses.data ?? []).map((anamnesis) => {
        const current = anamnesis.versions.at(-1);
        return (
          <div className="procedure-row" key={anamnesis.id}>
            <ClipboardList size={18} />
            <span className="procedure-info">
              <strong>{anamnesis.title}</strong>
              <small>{anamnesis.versions.length} {anamnesis.versions.length === 1 ? 'versão' : 'versões'} · atual v{current?.version}{current && current.origin && current.origin !== 'created' ? ` (${originLabel(current).toLowerCase()})` : ''}</small>
            </span>
            {canEdit && <div className="row-actions flex gap-2">
              <Button variant="outline" size="sm" asChild><Link to="/formularios-anamnese/$anamnesisId" params={{ anamnesisId: anamnesis.id }}><Pencil /> Editar</Link></Button>
              <Button variant="ghost" size="sm" className="text-destructive" disabled={remove.isPending} onClick={() => { if (window.confirm('Excluir este formulário?')) remove.mutate(anamnesis.id); }} aria-label={`Excluir ${anamnesis.title}`}><Trash2 /></Button>
              <VersionsButton anamnesis={anamnesis} />
            </div>}
          </div>
        );
      })}
    </section>
  );
}
