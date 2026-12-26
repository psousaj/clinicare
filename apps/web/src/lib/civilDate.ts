// Datas civis (AAAA-MM-DD) que a API já calculou no fuso da clínica. São formatadas em UTC para o fuso do aparelho não
// empurrar o dia para a véspera.
const format = (date: string, options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('pt-BR', { ...options, timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`));

/** `segunda, 28 de dezembro`, como se fala. */
export const spokenDate = (date: string) => `${format(date, { weekday: 'long' }).replace('-feira', '')}, ${format(date, { day: 'numeric', month: 'long' })}`;
/** `segunda-feira, 28 de dezembro`. */
export const fullDate = (date: string) => format(date, { weekday: 'long', day: 'numeric', month: 'long' });
/** `28 de dezembro de 2026`. */
export const longDate = (date: string) => format(date, { day: 'numeric', month: 'long', year: 'numeric' });
/** Hora (HH:mm) de um instante no fuso informado pela API. */
export const timeIn = (instant: string, timeZone: string) => new Intl.DateTimeFormat('pt-BR', { timeZone, hour: '2-digit', minute: '2-digit' }).format(new Date(instant));
/** Idade em um dia civil: `36 anos`, ou em meses antes do primeiro aniversário. `null` sem data de nascimento que sirva. */
export function ageOn(birthDate: string | null | undefined, today: string): string | null {
  const born = /^(\d{4})-(\d{2})-(\d{2})/.exec(birthDate ?? '');
  if (!born || born[0] > today) return null;
  const [year, month, day] = today.split('-').map(Number) as [number, number, number];
  const months = (year - Number(born[1])) * 12 + month - Number(born[2]) - (day < Number(born[3]) ? 1 : 0);
  const years = Math.floor(months / 12);
  if (years > 0) return `${years} ${years === 1 ? 'ano' : 'anos'}`;
  return months > 0 ? `${months} ${months === 1 ? 'mês' : 'meses'}` : 'menos de 1 mês';
}
