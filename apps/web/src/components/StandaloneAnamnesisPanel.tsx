import { Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useCreateAppliedAnamnesis, anamnesesQuery, proceduresQuery } from '@/lib/queries';
import { Button } from '@/components/ui/button';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';

type Applied = {
  id: string;
  procedureId: string;
  title: string;
  submittedAt: string | null;
  validUntil: string | null;
};

export function StandaloneAnamnesisPanel({ patientId, applied }: { patientId: string; applied: Applied[] }) {
  const forms = useQuery(anamnesesQuery), procedures = useQuery(proceduresQuery);
  const create = useCreateAppliedAnamnesis(patientId);
  const [procedureId, setProcedureId] = useState('');
  const [anamnesisId, setAnamnesisId] = useState('');
  const linkedForms = forms.data?.filter((form) => form.active !== false && form.procedureIds?.includes(procedureId)) ?? [];

  return (
    <section className="panel grid gap-3" aria-label="Anamneses de atendimentos avulsos">
      <div className="panel-header mb-0"><h2>Anamneses de atendimentos avulsos</h2></div>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <label className="grid min-w-0 gap-1 text-sm">Procedimento
          <NativeSelect className="w-full" value={procedureId} onChange={(event) => { setProcedureId(event.target.value); setAnamnesisId(''); }}>
            <NativeSelectOption value="">Escolha um procedimento</NativeSelectOption>
            {(procedures.data ?? []).map((procedure) => <NativeSelectOption key={procedure.id} value={procedure.id}>{procedure.name}</NativeSelectOption>)}
          </NativeSelect>
        </label>
        <label className="grid min-w-0 gap-1 text-sm">Formulário
          <NativeSelect className="w-full" value={anamnesisId} onChange={(event) => setAnamnesisId(event.target.value)} disabled={!procedureId}>
            <NativeSelectOption value="">Escolha uma anamnese vinculada</NativeSelectOption>
            {linkedForms.map((form) => <NativeSelectOption key={form.id} value={form.id}>{form.title}</NativeSelectOption>)}
          </NativeSelect>
        </label>
        <Button className="sm:col-span-2 sm:justify-self-start" disabled={!procedureId || !anamnesisId || create.isPending} onClick={() => create.mutate({ patientId, procedureId, anamnesisId })}>Aplicar anamnese</Button>
      </div>
      {applied.length > 0 && <ul className="patient-rows">{applied.map((form) => (
        <li key={form.id}>
          <div className="patient-row-main"><strong>{form.title}</strong><small>{procedures.data?.find((procedure) => procedure.id === form.procedureId)?.name ?? 'Procedimento avulso'} · {form.submittedAt ? 'respondida' : 'pendente'}</small></div>
          <Button size="sm" variant="outline" asChild>
            <Link to={form.submittedAt ? '/pacientes/$patientId/anamneses/$formId/respostas' : '/pacientes/$patientId/anamneses/$formId'} params={{ patientId, formId: form.id }}>
              {form.submittedAt ? 'Ver respostas' : 'Preencher na clínica'}
            </Link>
          </Button>
        </li>
      ))}</ul>}
    </section>
  );
}
