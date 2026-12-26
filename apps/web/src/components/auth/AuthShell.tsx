import type { CSSProperties, ReactNode } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { useState } from 'react';
import { Brand } from '@/components/Brand';
import { LegalLinks } from '@/components/LegalPage';
import { ProductPreview } from '@/components/marketing/ProductPreview';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

type AuthShellProps = {
  /** Identidade da clínica acima do título; a marca Clínicare continua no topo. */
  identity?: ReactNode;
  step?: string;
  title: string;
  description?: string;
  headline: string;
  children: ReactNode;
  footer?: ReactNode;
};

export function AuthShell({ identity, step, title, description, headline, children, footer }: AuthShellProps) {
  return (
    <div className="grid min-h-screen bg-background lg:grid-cols-2">
      <main className="flex flex-col px-6 py-6 sm:px-10 lg:px-16">
        <Brand />
        <div className="mx-auto flex w-full max-w-[400px] flex-1 flex-col justify-center py-10">
          {identity && <div className="rise mb-5" style={{ '--i': 0 } as CSSProperties}>{identity}</div>}
          {step && <p className="rise m-0 mb-3 text-sm text-foreground-quiet" style={{ '--i': 0 } as CSSProperties}>{step}</p>}
          <h1 className="rise m-0 font-display text-[28px] leading-[1.15] font-semibold tracking-[-0.02em] text-foreground" style={{ '--i': 1 } as CSSProperties}>{title}</h1>
          {description && <p className="rise m-0 mt-2 text-[15px] leading-relaxed text-foreground-quiet" style={{ '--i': 2 } as CSSProperties}>{description}</p>}
          <div className="rise mt-8" style={{ '--i': 3 } as CSSProperties}>{children}</div>
          {footer && <p className="rise m-0 mt-6 text-sm text-foreground-quiet" style={{ '--i': 4 } as CSSProperties}>{footer}</p>}
        </div>
        <footer className="mx-auto w-full max-w-[400px] text-sm"><LegalLinks newTab /></footer>
      </main>
      <aside aria-hidden="true" className="relative hidden flex-col justify-center gap-10 overflow-hidden bg-brand px-16 py-12 lg:flex">
        <p className="m-0 max-w-[420px] font-display text-[30px] leading-[1.2] font-semibold tracking-[-0.02em] text-brand-foreground">{headline}</p>
        <ProductPreview className="mx-0" />
      </aside>
    </div>
  );
}

export function AuthField({ label, id, hint, className, ...props }: { label: string; id: string; hint?: string } & React.ComponentProps<typeof Input>) {
  return (
    <div className="grid gap-2">
      <Label htmlFor={id}>{label}</Label>
      <Input id={id} className={`h-11 ${className ?? ''}`} aria-describedby={hint ? `${id}-hint` : undefined} {...props} />
      {hint && <p id={`${id}-hint`} className="m-0 text-[13px] text-foreground-quiet">{hint}</p>}
    </div>
  );
}

export function PasswordField({ id, hint, label = 'Senha', ...props }: { id: string; hint?: string; label?: string } & Omit<React.ComponentProps<typeof Input>, 'type' | 'id'>) {
  const [shown, setShown] = useState(false);
  return (
    <div className="grid gap-2">
      <Label htmlFor={id}>{label}</Label>
      <div className="relative">
        <Input id={id} type={shown ? 'text' : 'password'} className="h-11 pr-11" aria-describedby={hint ? `${id}-hint` : undefined} {...props} />
        <button
          type="button"
          aria-label={`${shown ? 'Ocultar' : 'Mostrar'} ${label.toLowerCase()}`}
          aria-pressed={shown}
          onClick={() => setShown((value) => !value)}
          className="absolute inset-y-0 right-0 grid w-11 cursor-pointer place-items-center rounded-r-lg border-0 bg-transparent text-foreground-quiet transition-colors duration-150 ease-out hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
        >
          {shown ? <EyeOff size={18} /> : <Eye size={18} />}
        </button>
      </div>
      {hint && <p id={`${id}-hint`} className="m-0 text-[13px] text-foreground-quiet">{hint}</p>}
    </div>
  );
}
