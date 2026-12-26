import { ChevronDown } from 'lucide-react';
import { Field } from '@/components/Field';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import type { Patient } from '@/lib/schemas';

export const MARITAL_STATUS_LABELS: Record<NonNullable<Patient['maritalStatus']>, string> = {
  single: 'Solteiro(a)', married: 'Casado(a)', stable_union: 'União estável', separated: 'Separado(a)', divorced: 'Divorciado(a)', widowed: 'Viúvo(a)',
};

/** Dados do paciente que só o contrato usa. Ficam recolhidos para não alongar o cadastro; fechados, são enviados do mesmo jeito. */
export function PatientContractFields({ patient }: { patient?: Patient }) {
  return (
    <details className="group min-w-0 rounded-lg border border-solid border-border col-span-full">
      <summary className="flex min-h-12 cursor-pointer list-none items-center gap-3 rounded-lg px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
        <span className="grid min-w-0 flex-1 gap-0.5">
          <span className="font-medium">Dados para contratos (opcional)</span>
          <span className="text-xs text-foreground/75">RG, endereço, estado civil e profissão</span>
        </span>
        <ChevronDown aria-hidden="true" className="size-4 flex-none text-foreground/75 transition-transform group-open:rotate-180 motion-reduce:transition-none" />
      </summary>
      <div className="grid gap-4 px-3 pt-2 pb-4 sm:grid-cols-2">
        <Field label="RG" name="rg" maxLength={30} autoComplete="off" defaultValue={patient?.rg ?? ''} />
        <Field label="Estado civil">
          <NativeSelect name="maritalStatus" className="[font-family:inherit]" defaultValue={patient?.maritalStatus ?? ''}>
            <NativeSelectOption value="">Não informado</NativeSelectOption>
            {Object.entries(MARITAL_STATUS_LABELS).map(([value, label]) => <NativeSelectOption key={value} value={value}>{label}</NativeSelectOption>)}
          </NativeSelect>
        </Field>
        <Field label="Endereço" name="address" maxLength={200} autoComplete="off" placeholder="Rua, número, bairro, cidade/UF" defaultValue={patient?.address ?? ''} className="sm:col-span-2" />
        <Field label="Profissão" name="profession" maxLength={80} autoComplete="off" defaultValue={patient?.profession ?? ''} className="sm:col-span-2" />
      </div>
    </details>
  );
}
