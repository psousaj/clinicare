import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { capitalize, clinicMonth, monthName, shiftMonth } from '@/lib/finance';

/** Mês em consulta. Com `until`, não passa dele. O nome do mês é o título da tela. */
export function MonthNavigator({ month, until, onChange }: { month: string; until?: string; onChange: (month: string) => void }) {
  const previous = shiftMonth(month, -1), next = shiftMonth(month, 1), current = clinicMonth();
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <div role="group" aria-label="Escolher o mês" className="flex min-w-0 items-center gap-1">
        <Button type="button" variant="outline" size="icon" aria-label={`Mês anterior: ${monthName(previous)}`} disabled={previous < '2000-01'} onClick={() => onChange(previous)}><ChevronLeft aria-hidden="true" /></Button>
        <h2 aria-live="polite" className="m-0 min-w-[11.5rem] px-1 text-center font-display text-[17px] font-bold tracking-tight">{capitalize(monthName(month))}</h2>
        <Button type="button" variant="outline" size="icon" aria-label={`Próximo mês: ${monthName(next)}`} disabled={until !== undefined && next > until} onClick={() => onChange(next)}><ChevronRight aria-hidden="true" /></Button>
      </div>
      {month !== current && <Button type="button" variant="ghost" size="sm" className="bg-transparent" onClick={() => onChange(current)}>Ir para o mês atual</Button>}
    </div>
  );
}
