// Checklist sempre visível ao lado do CTA: o usuário nunca precisa
// adivinhar o que falta. Item pendente recebe destaque âmbar + shake.
export type ChecklistItem = {
  id: string;
  label: string;
  done: boolean;
  hint?: string;
};

export function SignChecklist({ items, pendingId }: { items: ChecklistItem[]; pendingId: string | null }) {
  return (
    <ul className="m-0 grid list-none gap-1.5 p-0 text-sm" aria-label="O que falta">
      {items.map((item, index) => {
        const pending = item.id === pendingId;
        return (
          <li
            key={item.id}
            data-checklist-item={item.id}
            className={`flex items-center gap-2 rounded-lg px-2.5 py-2 ring-1 ring-inset transition-colors duration-200 ${
              pending
                ? 'bg-warning-soft font-semibold text-warning-ink ring-warning-border'
                : item.done
                  ? 'bg-accent font-medium text-accent-foreground ring-transparent'
                  : 'bg-card text-foreground-quiet ring-border'
            }`}
            style={pending ? { animation: 'sign-shake 300ms ease-out' } : undefined}
            aria-current={pending ? 'true' : undefined}
          >
            <span
              aria-hidden="true"
              className={`grid size-5 flex-none place-items-center rounded-full text-[11px] font-bold ${
                item.done ? 'bg-primary text-primary-foreground' : pending ? 'bg-warning-solid text-primary-foreground' : 'bg-muted text-muted-foreground'
              }`}
              style={{ animationDelay: `${index * 40}ms` }}
            >
              {item.done ? '✓' : index + 1}
            </span>
            <span>
              {item.label}
              {item.hint && !item.done && <span className="block text-xs font-normal opacity-80">{item.hint}</span>}
            </span>
          </li>
        );
      })}
      <style>{`@keyframes sign-shake { 0%,100% { transform: translateX(0); } 25% { transform: translateX(-3px); } 75% { transform: translateX(3px); } } @media (prefers-reduced-motion: reduce) { li[data-checklist-item] { animation: none !important; } }`}</style>
    </ul>
  );
}

export function SigningSteps({ stepIndex, steps, onBackStep }: { stepIndex: number; steps: Array<{ id: string; label: string }>; onBackStep?: (index: number) => void }) {
  return (
    <ol className="m-0 flex list-none items-center gap-2 p-0" aria-label="Progresso da assinatura">
      {steps.map((item, index) => {
        const done = index < stepIndex;
        const current = index === stepIndex;
        return (
          <li
            key={item.id}
            className="flex min-w-0 flex-1 items-center gap-2 last:flex-none"
            aria-current={current ? 'step' : undefined}
          >
            <span
              className={`grid size-7 flex-none place-items-center rounded-full text-[13px] font-bold transition-colors duration-200 ${
                done || current ? 'bg-primary text-primary-foreground' : 'bg-card text-muted-foreground ring-1 ring-inset ring-border-strong'
              }`}
              aria-hidden="true"
            >
              {done ? '✓' : index + 1}
            </span>
            {index < stepIndex && onBackStep ? (
              <button
                type="button"
                className="flex-none border-0 bg-transparent p-0 text-sm font-semibold text-primary underline decoration-primary/30 underline-offset-4 hover:decoration-primary"
                aria-label={`Voltar para ${item.label}`}
                onClick={() => onBackStep(index)}
              >
                {item.label}
              </button>
            ) : (
              <span
                className={`flex-none text-sm ${
                  current ? 'font-bold text-foreground' : done ? 'font-semibold text-primary' : 'text-muted-foreground'
                }`}
              >
                {item.label}
              </span>
            )}
            {index < steps.length - 1 && (
              <span className={`mx-1 h-0.5 min-w-3 flex-1 rounded-full ${done ? 'bg-primary' : 'bg-track'}`} aria-hidden="true" />
            )}
          </li>
        );
      })}
    </ol>
  );
}
