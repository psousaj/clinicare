import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Field } from '@/components/Field';
import { NO_PROFESSIONAL, useProfessionals } from '@/lib/professionals';

/** Escolha opcional de quem atende. Mantém na lista quem já está gravado, mesmo fora da equipe atual. */
export function ProfessionalSelect({ value, onChange, hint }: { value: string; onChange: (value: string) => void; hint?: string }) {
  const { query, list, nameOf } = useProfessionals();
  const missing = value !== '' && !list.some((professional) => professional.id === value);
  return (
    <div className="grid gap-1.5">
      <Field label="Quem atende (opcional)">
        <NativeSelect value={value} aria-describedby={hint ? 'professional-hint' : undefined} onChange={(event) => onChange(event.target.value)}>
          <NativeSelectOption value="">{NO_PROFESSIONAL}</NativeSelectOption>
          {missing && <NativeSelectOption value={value}>{nameOf(value)}</NativeSelectOption>}
          {list.map((professional) => <NativeSelectOption key={professional.id} value={professional.id}>{professional.name}</NativeSelectOption>)}
        </NativeSelect>
      </Field>
      {hint && <p id="professional-hint" className="m-0 text-xs text-muted-foreground">{hint}</p>}
      {query.isError && (
        <p role="alert" className="m-0 text-xs text-destructive">
          Não foi possível carregar quem atende. <button type="button" className="text-button inline-flex" onClick={() => { void query.refetch(); }}>Tentar novamente</button>
        </p>
      )}
    </div>
  );
}
