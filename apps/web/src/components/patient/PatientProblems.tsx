import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Plus, TriangleAlert } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { QueryError } from '@/components/QueryState';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Textarea } from '@/components/ui/textarea';
import { authorName, clinicalTextError, PROBLEM_KINDS, patientProblemsQuery, useCreatePatientProblem, useResolvePatientProblem, type PatientProblem, type ProblemKind } from '@/lib/clinical-notes';
import { count } from '@/lib/finance';
import { shortDate } from '@/lib/format';
import { usePermissions } from '@/lib/permissions';
import { useReturnFocus } from './returnFocus';

const kinds: Record<ProblemKind, { one: string; many: string }> = {
  allergy: { one: 'Alergia', many: 'Alergias' },
  medication: { one: 'Medicamento em uso', many: 'Medicamentos em uso' },
  problem: { one: 'Problema', many: 'Problemas' },
  observation: { one: 'Observação', many: 'Observações' },
};
const HEADING = 'ficha-problemas';

/** O que vale hoje para este paciente, por tipo. O resolvido fica recolhido. */
export function PatientProblems({ patientId, canWrite }: { patientId: string; canWrite: boolean }) {
  const query = useQuery(patientProblemsQuery(patientId));
  const [adding, setAdding] = useState(false), [resolving, setResolving] = useState<PatientProblem | null>(null), [showResolved, setShowResolved] = useState(false);
  const problems = query.data ?? [], active = problems.filter(({ resolvedAt }) => !resolvedAt), resolved = problems.filter(({ resolvedAt }) => resolvedAt);
  return (
    <section className="panel" aria-labelledby={HEADING}>
      <div className="panel-header">
        <h2 id={HEADING} tabIndex={-1} className="outline-none">Alergias, medicamentos e problemas</h2>
        {canWrite && query.isSuccess && <Button type="button" size="sm" variant="outline" onClick={() => setAdding(true)}><Plus aria-hidden="true" /> Adicionar</Button>}
      </div>
      <QueryError query={query} />
      {query.isPending && <p role="status" className="m-0 text-sm text-foreground-quiet">Carregando…</p>}
      {query.isSuccess && active.length === 0 && <div className="patient-empty"><p>Nada registrado.{canWrite && ' Uma alergia registrada aqui passa a aparecer no topo da ficha e em cada atendimento.'}</p></div>}
      {active.length > 0 && (
        <div className="patient-problems">
          {PROBLEM_KINDS.map((kind) => {
            const items = active.filter((problem) => problem.kind === kind);
            // Só a falta de alergia é dita: quem lê precisa saber que ninguém registrou, e não que a tela deixou de mostrar.
            if (items.length === 0 && kind !== 'allergy') return null;
            return (
              <div key={kind} role="group" aria-labelledby={`${HEADING}-${kind}`}>
                <h3 id={`${HEADING}-${kind}`}>{kinds[kind].many}</h3>
                {items.length === 0 && <p className="m-0 text-sm text-foreground-quiet">Nenhuma registrada.</p>}
                <ul className="patient-rows">
                  {items.map((problem) => (
                    <li key={problem.id}>
                      <div className="patient-row-main"><p className="patient-clinical-text">{problem.content}</p><small>{authorName(problem.author)}, {shortDate(problem.createdAt)}</small></div>
                      {canWrite && <button type="button" className="text-button shrink-0" aria-label={`Resolver ${kinds[kind].one.toLowerCase()}: ${problem.content.slice(0, 80)}`} onClick={() => setResolving(problem)}>Resolver</button>}
                    </li>
                  ))}
                </ul>
              </div>
            );
          })}
        </div>
      )}
      {resolved.length > 0 && (
        <div className="mt-4 grid justify-items-start gap-3">
          <button type="button" className="text-button" aria-expanded={showResolved} onClick={() => setShowResolved(!showResolved)}>{showResolved ? 'Ocultar resolvidos' : `Ver ${count(resolved.length, 'resolvido', 'resolvidos')}`}</button>
          {showResolved && (
            <ul className="patient-rows w-full" aria-label="Resolvidos">
              {resolved.map((problem) => (
                <li key={problem.id}>
                  <div className="patient-row-main">
                    <p className="patient-clinical-text text-foreground-quiet">{problem.content}</p>
                    <small>{kinds[problem.kind].one}, de {shortDate(problem.createdAt)}. Resolvido em {shortDate(problem.resolvedAt!)}{problem.resolvedBy ? ` por ${authorName(problem.resolvedBy)}` : ''}.</small>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {adding && <ProblemDialog patientId={patientId} onClose={() => setAdding(false)} />}
      {resolving && <ResolveDialog patientId={patientId} problem={resolving} onClose={() => setResolving(null)} />}
    </section>
  );
}

function ProblemDialog({ patientId, onClose }: { patientId: string; onClose: () => void }) {
  const create = useCreatePatientProblem(patientId);
  const [kind, setKind] = useState<ProblemKind | ''>(''), [content, setContent] = useState(''), [error, setError] = useState<string | null>(null);

  function submit(event: FormEvent) {
    event.preventDefault();
    // Sem tipo escolhido de antemão: uma alergia salva como outra coisa não viraria alerta.
    const invalid = kind ? clinicalTextError(content, 'Escreva a descrição.') : 'Escolha o tipo.';
    setError(invalid);
    if (!invalid && kind) create.mutateAsync({ kind, content: content.trim() }).then(onClose, () => undefined);
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !create.isPending && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto" onInteractOutside={(event) => { if (content.trim()) event.preventDefault(); }}>
        <form noValidate className="grid gap-5" onSubmit={submit}>
          <DialogHeader className="text-left">
            <DialogTitle className="font-[Manrope] text-xl font-bold tracking-tight">Adicionar ao prontuário</DialogTitle>
            <DialogDescription>O texto não pode ser editado depois. Quando deixar de valer, marque como resolvido.</DialogDescription>
          </DialogHeader>
          <Label className="flex-col items-stretch gap-1.5">
            Tipo
            <NativeSelect className="w-full" value={kind} onChange={(event) => setKind(event.target.value as ProblemKind | '')}>
              <NativeSelectOption value="">Escolha o tipo</NativeSelectOption>
              {PROBLEM_KINDS.map((value) => <NativeSelectOption key={value} value={value}>{kinds[value].one}</NativeSelectOption>)}
            </NativeSelect>
          </Label>
          <Label className="flex-col items-stretch gap-1.5">
            Descrição
            <Textarea className="max-h-[40vh]" rows={3} value={content} onChange={(event) => setContent(event.target.value)} />
          </Label>
          {error && <p role="alert" className="m-0 text-sm text-destructive">{error}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={create.isPending} onClick={onClose}>Cancelar</Button>
            <Button type="submit" disabled={create.isPending}>{create.isPending ? 'Salvando…' : 'Adicionar'}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ResolveDialog({ patientId, problem, onClose }: { patientId: string; problem: PatientProblem; onClose: () => void }) {
  const resolve = useResolvePatientProblem(patientId), returnFocus = useReturnFocus(HEADING);
  const text = problem.content.length > 160 ? `${problem.content.slice(0, 160)}…` : problem.content;
  return (
    <ConfirmDialog
      title={problem.kind === 'allergy' ? 'Tirar esta alergia do alerta?' : 'Marcar como resolvido?'} confirmLabel="Marcar como resolvido" pendingLabel="Salvando…" pending={resolve.isPending}
      onClose={() => !resolve.isPending && onClose()} onConfirm={() => { resolve.mutateAsync(problem.id).then(onClose, () => undefined); }} onCloseAutoFocus={returnFocus}
    >
      “{text}” {problem.kind === 'allergy' ? 'deixa de aparecer no topo da ficha e nos atendimentos. O registro continua em “resolvidos”' : 'sai da lista e continua em “resolvidos”'}. Para voltar atrás, só registrando de novo.
    </ConfirmDialog>
  );
}

/**
 * As alergias ativas. Quem não vê dado clínico não consulta nada. Falha de carga aparece: sem aviso, pareceria que não há
 * alergia. `compact` corta o texto em duas linhas (o topo da ficha é fixo), e por isso diz quantas são e leva à lista.
 */
export function AllergyAlert({ patientId, compact = false }: { patientId: string; compact?: boolean }) {
  const canSee = usePermissions().can('clinical');
  const query = useQuery({ ...patientProblemsQuery(patientId), enabled: canSee });
  const allergies = (query.data ?? []).filter(({ kind, resolvedAt }) => kind === 'allergy' && !resolvedAt);
  if (!canSee) return null;
  if (query.isError && !query.data) return <p role="alert" className="patient-allergies"><TriangleAlert aria-hidden="true" /><span>Não foi possível conferir as alergias. <button type="button" onClick={() => void query.refetch()}>Tentar novamente</button></span></p>;
  if (allergies.length === 0) return null;
  return (
    <div role="note" aria-label="Alergias" className="patient-allergies" data-compact={compact || undefined}>
      <TriangleAlert aria-hidden="true" />
      <span><strong>{count(allergies.length, 'alergia', 'alergias')}:</strong> {allergies.map(({ content }) => content).join('; ')}</span>
      {compact && <Link to="/pacientes/$patientId" params={{ patientId }} search={{ aba: 'prontuario' }}>Ver<span className="sr-only"> alergias no prontuário</span></Link>}
    </div>
  );
}
