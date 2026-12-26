import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { FormField, useFieldErrors } from '@/components/FormField';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { combosQuery, proceduresQuery } from '@/lib/queries';
import type { Contract } from '@/lib/schemas';

const KINDS = [
  ['standard', 'Padrão', 'Em todos os acompanhamentos'],
  ['procedure', 'Procedimento', 'Quando um procedimento for contratado'],
  ['combo', 'Combo', 'Quando um combo for contratado'],
] as const;
const FIELDS = ['title', 'procedureId', 'comboId'] as const;

/** Nome e uso do contrato: os mesmos dados ao criar e em "Editar dados". */
export function useContractDetails(initial?: Contract) {
  const [values, setValues] = useState({ title: initial?.title ?? '', kind: initial?.kind ?? 'standard' as Contract['kind'], procedureId: initial?.procedureId ?? '', comboId: initial?.comboId ?? '' });
  const { form, errors, clear, show } = useFieldErrors(FIELDS);
  return {
    form, errors, values,
    change(next: Partial<typeof values>) {
      setValues((current) => ({ ...current, ...next }));
      for (const field of FIELDS) if (field in next) clear(field);
    },
    /** O que enviar à API, ou `null` depois de mostrar o que falta. */
    validate() {
      const title = values.title.trim(), { kind, procedureId, comboId } = values;
      if (show({
        title: title.length < 2 ? 'Escreva o nome do contrato.' : undefined,
        procedureId: kind === 'procedure' && !procedureId ? 'Escolha o procedimento.' : undefined,
        comboId: kind === 'combo' && !comboId ? 'Escolha o combo.' : undefined,
      })) return null;
      return { title, kind, procedureId: kind === 'procedure' ? procedureId : null, comboId: kind === 'combo' ? comboId : null };
    },
  };
}

export function ContractDetailsFields({ details: { values, errors, change }, autoFocus }: { details: ReturnType<typeof useContractDetails>; autoFocus?: boolean }) {
  const procedures = useQuery(proceduresQuery), combos = useQuery(combosQuery);
  const placeholder = (list: { isPending: boolean; isError: boolean; data?: unknown[] }) => list.isPending ? 'Carregando…' : list.isError ? 'Não foi possível carregar a lista' : list.data?.length ? 'Selecione…' : 'Nenhum cadastrado';
  return (
    <>
      <FormField label="Nome do contrato" name="title" error={errors.title}>
        {(control) => <Input {...control} autoFocus={autoFocus} autoComplete="off" className="pointer-coarse:h-11" placeholder="Ex.: Termo de prestação de serviços" value={values.title} onChange={(event) => change({ title: event.target.value })} />}
      </FormField>
      <fieldset className="contract-kinds">
        <legend>Onde este contrato é usado</legend>
        {KINDS.map(([kind, label, description]) => (
          <label key={kind}>
            <input type="radio" name="kind" value={kind} checked={values.kind === kind} onChange={() => change({ kind })} />
            <span><strong>{label}</strong><small>{description}</small></span>
          </label>
        ))}
      </fieldset>
      {values.kind === 'procedure' && (
        <FormField label="Qual procedimento" name="procedureId" error={errors.procedureId}>
          {(control) => (
            <NativeSelect {...control} className="font-[family-name:inherit] pointer-coarse:h-11" value={values.procedureId} onChange={(event) => change({ procedureId: event.target.value })}>
              <NativeSelectOption value="">{placeholder(procedures)}</NativeSelectOption>
              {procedures.data?.map(({ id, name }) => <NativeSelectOption key={id} value={id}>{name}</NativeSelectOption>)}
            </NativeSelect>
          )}
        </FormField>
      )}
      {values.kind === 'combo' && (
        <FormField label="Qual combo" name="comboId" error={errors.comboId}>
          {(control) => (
            <NativeSelect {...control} className="font-[family-name:inherit] pointer-coarse:h-11" value={values.comboId} onChange={(event) => change({ comboId: event.target.value })}>
              <NativeSelectOption value="">{placeholder(combos)}</NativeSelectOption>
              {combos.data?.map(({ id, name }) => <NativeSelectOption key={id} value={id}>{name}</NativeSelectOption>)}
            </NativeSelect>
          )}
        </FormField>
      )}
    </>
  );
}
