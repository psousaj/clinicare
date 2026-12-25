import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { FormField, useFieldErrors } from '@/components/FormField';
import { CrmDialog } from '@/components/crm/CrmDialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Textarea } from '@/components/ui/textarea';
import { ApiError } from '@/lib/api';
import { parseReais, reaisInput } from '@/lib/money';
import { matchesName, originLabels } from '@/lib/opportunities';
import { OPPORTUNITY_FIELD_ERRORS, patientsQuery, proceduresQuery, useSaveOpportunity } from '@/lib/queries';
import { OPPORTUNITY_ORIGINS, type Opportunity, type Patient } from '@/lib/schemas';

const MAX_CENTS = 2_147_483_647;
const MAX_SUGGESTIONS = 4;
const phoneProblem = (phone: string) => { const { length } = phone.replace(/\D/g, ''); return phone && (length < 8 || length > 15) ? 'Confira o telefone: DDD e número.' : undefined; };
function valueProblem(value: string) {
  if (!value.trim()) return undefined;
  const cents = parseReais(value);
  return cents === null || cents > MAX_CENTS ? 'Escreva o valor em reais, como 350,00.' : undefined;
}

/** Cria ou edita. Quem já é paciente é vinculado na criação; depois, o vínculo só muda em "Tornar paciente". */
export function OpportunityFormDialog({ opportunity, onClose }: { opportunity?: Opportunity; onClose: () => void }) {
  const save = useSaveOpportunity();
  const procedures = useQuery(proceduresQuery);
  const patients = useQuery({ ...patientsQuery, enabled: !opportunity });
  const [patient, setPatient] = useState<Patient | null>(null);
  const [values, setValues] = useState(() => ({
    name: opportunity?.name ?? '', phone: opportunity?.phone ?? '', interest: opportunity?.interest ?? '', procedureId: opportunity?.procedureId ?? '',
    value: opportunity?.valueCents == null ? '' : reaisInput(opportunity.valueCents), origin: opportunity?.origin as string ?? 'manual', notes: opportunity?.notes ?? '',
  }));
  const { form, errors, clear, show } = useFieldErrors(['name', 'phone', 'procedureId', 'value'] as const);
  const set = (field: keyof typeof values) => (event: { target: { value: string } }) => {
    setValues((current) => ({ ...current, [field]: event.target.value }));
    if (field === 'name' || field === 'phone' || field === 'procedureId' || field === 'value') clear(field);
  };
  const suggestions = !opportunity && !patient && values.name.trim().length >= 2
    ? (patients.data ?? []).filter((item) => matchesName(item.fullName, values.name)).slice(0, MAX_SUGGESTIONS) : [];
  const active = (procedures.data ?? []).filter((procedure) => procedure.active !== false);
  // O procedimento gravado continua valendo mesmo desativado depois.
  const retired = opportunity?.procedureId && !active.some((procedure) => procedure.id === opportunity.procedureId) ? opportunity : null;

  function choose(chosen: Patient) {
    setPatient(chosen);
    setValues((current) => ({ ...current, name: chosen.fullName.slice(0, 120), phone: chosen.phone ?? current.phone }));
    clear('name'); clear('phone');
  }
  async function submit() {
    const name = values.name.trim();
    if (show({ name: name.length < 2 ? 'Escreva o nome.' : undefined, phone: phoneProblem(values.phone), value: valueProblem(values.value) })) return;
    try {
      await save.mutateAsync({
        id: opportunity?.id, ...(patient && { patientId: patient.id }), name, phone: values.phone.trim() || null, interest: values.interest.trim() || null,
        procedureId: values.procedureId || null, valueCents: values.value.trim() ? parseReais(values.value) : null, origin: values.origin, notes: values.notes.trim() || null,
      });
      onClose();
    } catch (error) {
      const field = error instanceof ApiError ? OPPORTUNITY_FIELD_ERRORS[error.code as keyof typeof OPPORTUNITY_FIELD_ERRORS] : undefined;
      if (field) show({ [field]: (error as ApiError).message });
    }
  }

  return (
    <CrmDialog title={opportunity ? 'Editar oportunidade' : 'Nova oportunidade'} submitLabel={opportunity ? 'Salvar' : 'Criar oportunidade'} pending={save.isPending} form={form} onSubmit={() => void submit()} onClose={onClose}>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="grid content-start gap-2 sm:col-span-2">
          <FormField label="Nome" name="name" error={errors.name} hint={opportunity || patient ? undefined : 'Se a pessoa já for paciente, escolha o nome dela na lista que aparece.'}>
            {(control) => <Input {...control} autoComplete="off" maxLength={120} readOnly={!!patient} value={values.name} onChange={set('name')} />}
          </FormField>
          {suggestions.length > 0 && (
            <div className="crm-suggestions" role="group" aria-label="Pacientes com este nome">
              <p>Já é paciente?</p>
              {suggestions.map((item) => (
                <button key={item.id} type="button" onClick={() => choose(item)}>{item.fullName}<small>{item.phone || item.email || 'Sem contato'}</small></button>
              ))}
            </div>
          )}
          {patient && (
            <p className="m-0 flex flex-wrap items-center gap-x-3 text-sm" role="status">
              Vinculada ao cadastro de {patient.fullName}.
              <Button type="button" variant="link" size="sm" className="h-auto p-0" onClick={() => { setPatient(null); setValues((current) => ({ ...current, name: '', phone: '' })); }}>Não é esta pessoa</Button>
            </p>
          )}
        </div>
        <FormField label="Telefone" name="phone" error={errors.phone}>{(control) => <Input {...control} type="tel" autoComplete="off" value={values.phone} onChange={set('phone')} />}</FormField>
        <FormField label="Origem" name="origin">
          {(control) => <NativeSelect {...control} className="font-[family-name:inherit]" value={values.origin} onChange={set('origin')}>{OPPORTUNITY_ORIGINS.map((origin) => <NativeSelectOption key={origin} value={origin}>{originLabels[origin]}</NativeSelectOption>)}</NativeSelect>}
        </FormField>
        <FormField label="Interesse" name="interest" className="sm:col-span-2">{(control) => <Input {...control} maxLength={200} placeholder="O que a pessoa quer resolver" value={values.interest} onChange={set('interest')} />}</FormField>
        <FormField label="Procedimento" name="procedureId" error={errors.procedureId}>
          {(control) => (
            <NativeSelect {...control} className="font-[family-name:inherit]" value={values.procedureId} onChange={set('procedureId')}>
              <NativeSelectOption value="">{procedures.isPending ? 'Carregando…' : procedures.isError ? 'Catálogo indisponível' : 'Ainda não sabe'}</NativeSelectOption>
              {retired && <NativeSelectOption value={retired.procedureId!}>{retired.procedureName}{procedures.isSuccess ? ' (desativado)' : ''}</NativeSelectOption>}
              {active.map((procedure) => <NativeSelectOption key={procedure.id} value={procedure.id}>{procedure.name}</NativeSelectOption>)}
            </NativeSelect>
          )}
        </FormField>
        <FormField label="Valor estimado (R$)" name="value" error={errors.value}>{(control) => <Input {...control} inputMode="decimal" autoComplete="off" placeholder="0,00" value={values.value} onChange={set('value')} />}</FormField>
        <FormField label="Observação" name="notes" className="sm:col-span-2" hint="Não escreva dados de saúde: a recepção também lê.">{(control) => <Textarea {...control} rows={3} maxLength={2000} value={values.notes} onChange={set('notes')} />}</FormField>
      </div>
    </CrmDialog>
  );
}
