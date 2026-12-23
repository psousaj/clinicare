// Data civil (AAAA-MM-DD) no fuso da clínica. O evento é um dia civil da clínica,
// então instantes (agendamento, atendimento) são comparados nesse fuso.
export const clinicTimeZone = () => process.env.CLINIC_TIME_ZONE?.trim() || 'America/Sao_Paulo';
// Criar um Intl.DateTimeFormat custa muito e o relatório mensal converte milhares de instantes: um por fuso.
const dateFormats = new Map<string, Intl.DateTimeFormat>();
function dateFormat(timeZone: string) {
  let format = dateFormats.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
    dateFormats.set(timeZone, format);
  }
  return format;
}
export const civilDateOf = (instant: Date) => dateFormat(clinicTimeZone()).format(instant);
/** O dia civil seguinte a uma data AAAA-MM-DD. */
export const nextCivilDate = (date: string) => new Date(Date.parse(`${date}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);
/** Hora (HH:mm) de um instante no fuso da clínica. */
export const civilTimeOf = (instant: Date) => new Intl.DateTimeFormat('en-GB', { timeZone: clinicTimeZone(), hour: '2-digit', minute: '2-digit' }).format(instant);
