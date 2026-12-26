import { Check } from 'lucide-react';

const sessions = [
  { time: '09:00', procedure: 'Limpeza de pele', patient: 'Marina A.', status: 'Confirmado', tone: 'bg-primary' },
  { time: '10:30', procedure: 'Peeling químico', patient: 'Camila R.', status: 'Planejado', tone: 'bg-chart-2' },
  { time: '14:00', procedure: 'Drenagem linfática', patient: 'Paula S.', status: 'Planejado', tone: 'bg-chart-2' },
];

/** Ilustração do produto (dados fictícios). Decorativa: o conteúdo equivalente está no texto da página. */
export function ProductPreview({ className = '' }: { className?: string }) {
  return (
    <div aria-hidden="true" className={`relative mx-auto w-full max-w-[460px] pb-12 ${className}`}>
      <div className="rounded-2xl border border-border bg-card p-5 shadow-[0_24px_60px_-28px_rgba(25,77,64,0.35)]">
        <div className="flex items-baseline justify-between">
          <p className="m-0 text-[15px] font-semibold text-foreground">Agenda de hoje</p>
          <p className="m-0 text-[13px] text-foreground-quiet">3 sessões</p>
        </div>
        <ul className="m-0 mt-4 grid list-none gap-1 p-0">
          {sessions.map((session) => (
            <li key={session.time} className="grid grid-cols-[48px_1fr_auto] items-center gap-3 rounded-lg px-2 py-2.5 odd:bg-background">
              <span className="text-[13px] tabular-nums text-foreground-quiet">{session.time}</span>
              <span className="min-w-0">
                <span className="block truncate text-[14px] font-medium text-foreground">{session.procedure}</span>
                <span className="block truncate text-[13px] text-foreground-quiet">{session.patient}</span>
              </span>
              <span className="flex items-center gap-1.5 text-[12px] text-foreground-quiet"><span className={`size-1.5 rounded-full ${session.tone}`} />{session.status}</span>
            </li>
          ))}
        </ul>
      </div>
      <div className="absolute right-0 bottom-0 flex w-[78%] items-center gap-3 rounded-xl border border-border bg-card px-4 py-3 shadow-[0_18px_40px_-22px_rgba(25,77,64,0.45)] sm:right-[-14px]">
        <span className="grid size-8 shrink-0 place-items-center rounded-full bg-accent text-primary"><Check size={16} strokeWidth={2.5} /></span>
        <span className="min-w-0">
          <span className="block truncate text-[14px] font-medium text-foreground">Contrato de peeling assinado</span>
          <span className="block text-[13px] text-foreground-quiet">Camila R. · pelo celular</span>
        </span>
      </div>
    </div>
  );
}
