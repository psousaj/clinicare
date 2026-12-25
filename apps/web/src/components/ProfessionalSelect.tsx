import { useId } from 'react';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { UserAvatar } from '@/components/UserAvatar';
import { NO_PROFESSIONAL, useProfessionals } from '@/lib/professionals';

// O Radix não aceita opção com valor vazio.
const NONE = 'none';

/** Nome de quem atende com a foto ao lado; quem saiu da equipe, ou ninguém, fica só com o texto. */
export function ProfessionalName({ userId, recorded }: { userId: string | null | undefined; recorded?: string | null }) {
  const { list, nameOf } = useProfessionals();
  const professional = list.find(({ id }) => id === userId);
  return (
    <span className="flex min-w-0 items-center gap-2">
      {professional && <UserAvatar name={professional.name} src={professional.photoUrl} className="[--avatar-size:24px]" />}
      <span className="truncate">{nameOf(userId, recorded)}</span>
    </span>
  );
}

/** Escolha opcional de quem atende. Mantém na lista quem já está gravado (`recorded`), mesmo que tenha saído da equipe. */
export function ProfessionalSelect({ value, onChange, hint, recorded }: { value: string; onChange: (value: string) => void; hint?: string; recorded?: string | null }) {
  const { query, list } = useProfessionals();
  const id = useId();
  const missing = value !== '' && !list.some((professional) => professional.id === value);
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>Quem atende (opcional)</Label>
      <Select value={value || NONE} onValueChange={(next) => onChange(next === NONE ? '' : next)}>
        <SelectTrigger id={id} aria-describedby={hint ? `${id}-hint` : undefined}><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value={NONE} textValue={NO_PROFESSIONAL}>{NO_PROFESSIONAL}</SelectItem>
          {missing && <SelectItem value={value}><ProfessionalName userId={value} recorded={recorded} /></SelectItem>}
          {list.map((professional) => <SelectItem key={professional.id} value={professional.id} textValue={professional.name}><ProfessionalName userId={professional.id} /></SelectItem>)}
        </SelectContent>
      </Select>
      {hint && <p id={`${id}-hint`} className="m-0 text-xs text-muted-foreground">{hint}</p>}
      {query.isError && (
        <p role="alert" className="m-0 text-xs text-destructive">
          Não foi possível carregar quem atende. <button type="button" className="text-button inline-flex" onClick={() => { void query.refetch(); }}>Tentar novamente</button>
        </p>
      )}
    </div>
  );
}
