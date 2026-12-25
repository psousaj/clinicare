// Datas civis (AAAA-MM-DD) que a API já calculou no fuso da clínica. São formatadas em UTC para o fuso do aparelho não
// empurrar o dia para a véspera.
const format = (date: string, options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('pt-BR', { ...options, timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`));

/** `segunda, 28 de dezembro`, como se fala. */
export const spokenDate = (date: string) => `${format(date, { weekday: 'long' }).replace('-feira', '')}, ${format(date, { day: 'numeric', month: 'long' })}`;
/** `segunda-feira, 28 de dezembro`. */
export const fullDate = (date: string) => format(date, { weekday: 'long', day: 'numeric', month: 'long' });
/** Hora (HH:mm) de um instante no fuso informado pela API. */
export const timeIn = (instant: string, timeZone: string) => new Intl.DateTimeFormat('pt-BR', { timeZone, hour: '2-digit', minute: '2-digit' }).format(new Date(instant));
