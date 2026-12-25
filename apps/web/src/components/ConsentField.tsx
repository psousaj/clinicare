import { consentText, PRIVACY_NOTICE, type ConsentContext } from '@clinicare/config/legal';
import type { Ref } from 'react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { ApiError, CONSENT_REQUIRED, CONSENT_VERSION_UNKNOWN } from '@/lib/api';

type ConsentFailure = { message: string; reload?: boolean };

/** A recusa da API que é sobre o consentimento, para mostrar na caixa. O resto devolve `null`. */
export function consentFailure(error: Error | null): ConsentFailure | null {
  if (!(error instanceof ApiError)) return null;
  if (error.code === CONSENT_REQUIRED) return { message: error.message };
  // Quem conhece a versão é o código da página: só recarregando.
  return error.code === CONSENT_VERSION_UNKNOWN ? { message: error.message, reload: true } : null;
}

type Props = {
  context: ConsentContext;
  clinicName: string;
  privacyPath: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  failure?: ConsentFailure | null;
  /** A caixa, para receber o foco quando há erro. */
  ref?: Ref<HTMLButtonElement>;
};

/** Caixa de consentimento dos formulários públicos (ADR 0023). Quem usa começa com ela desmarcada. */
export function ConsentField({ context, clinicName, privacyPath, checked, onCheckedChange, failure, ref }: Props) {
  return (
    <div className="grid gap-2">
      <label htmlFor="consent" className="flex cursor-pointer items-start gap-3 text-[15px] leading-relaxed text-foreground">
        <Checkbox
          ref={ref}
          id="consent"
          className="mt-0.5 size-5 border-[#7c8a83] bg-white p-0"
          checked={checked}
          onCheckedChange={(value) => onCheckedChange(value === true)}
          aria-required="true"
          aria-invalid={failure ? true : undefined}
          aria-describedby={failure ? 'consent-error' : undefined}
        />
        <span className="min-w-0 break-words">
          {consentText(context, clinicName)}{' '}
          {PRIVACY_NOTICE.before}
          <a href={privacyPath} target="_blank" rel="noopener noreferrer" className="font-medium text-primary underline underline-offset-4">{PRIVACY_NOTICE.label}<span className="sr-only"> (abre em outra aba)</span></a>
          {PRIVACY_NOTICE.after}
        </span>
      </label>
      {failure && <p id="consent-error" className="m-0 pl-8 text-sm leading-relaxed text-destructive">{failure.message}</p>}
      {failure?.reload && <Button type="button" variant="outline" className="ml-8 justify-self-start" onClick={() => window.location.reload()}>Recarregar a página</Button>}
    </div>
  );
}
