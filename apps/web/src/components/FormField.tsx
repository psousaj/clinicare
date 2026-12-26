import { useId, useRef, useState, type ReactNode } from 'react';
import { Label } from '@/components/ui/label';
import { cn } from '@/lib/utils';

export type FieldControl = { id: string; name: string; 'aria-invalid'?: true; 'aria-describedby'?: string };

/** Campo com ajuda e erro ligados ao controle. `children` recebe os atributos que ele precisa ter. */
export function FormField({ label, name, error, hint, className, children }: { label: string; name: string; error?: string; hint?: ReactNode; className?: string; children: (control: FieldControl) => ReactNode }) {
  const id = useId();
  const describedBy = [hint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(' ') || undefined;
  return (
    <div className={cn('grid min-w-0 content-start gap-1.5', className)}>
      <Label htmlFor={id}>{label}</Label>
      {children({ id, name, 'aria-invalid': error ? true : undefined, 'aria-describedby': describedBy })}
      {hint && <p id={`${id}-hint`} className="m-0 text-xs text-foreground-quiet">{hint}</p>}
      {error && <p id={`${id}-error`} className="m-0 text-sm text-destructive">{error}</p>}
    </div>
  );
}

/** Erros por campo, na ordem da tela: ao mostrar, o foco vai para o primeiro. Ligue `form` ao formulário. */
export function useFieldErrors<F extends string>(fields: readonly F[]) {
  const form = useRef<HTMLFormElement>(null);
  const [errors, setErrors] = useState<Partial<Record<F, string>>>({});
  return {
    form,
    errors,
    clear: (field: F) => setErrors((current) => ({ ...current, [field]: undefined })),
    /** Mostra os erros e diz se há algum. */
    show(next: Partial<Record<F, string | undefined>>) {
      setErrors(next as Partial<Record<F, string>>);
      const first = fields.find((field) => next[field]);
      if (first) requestAnimationFrame(() => (form.current?.elements.namedItem(first) as HTMLElement | null)?.focus());
      return first !== undefined;
    },
  };
}
