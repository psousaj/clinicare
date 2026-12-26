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
/**
 * Primeiro instante de um dia civil da clínica. Busca pelo dia em vez de somar um deslocamento fixo, porque o
 * horário de verão muda o deslocamento e pode até pular a meia-noite.
 */
export function civilDayStart(date: string) {
  const utcMidnight = Date.parse(`${date}T00:00:00Z`);
  let before = utcMidnight - 36 * 3_600_000;
  let after = utcMidnight + 36 * 3_600_000;
  while (after - before > 1) {
    const middle = Math.floor((before + after) / 2);
    if (civilDateOf(new Date(middle)) < date) before = middle;
    else after = middle;
  }
  return new Date(after);
}
/** Hora (HH:mm) de um instante no fuso da clínica. */
export const civilTimeOf = (instant: Date) => new Intl.DateTimeFormat('en-GB', { timeZone: clinicTimeZone(), hour: '2-digit', minute: '2-digit' }).format(instant);

const clockFormats = new Map<string, Intl.DateTimeFormat>();
/** A hora de parede de um instante no fuso da clínica, escrita como se fosse UTC, até os minutos. */
function wallClock(instant: number) {
  const timeZone = clinicTimeZone();
  let format = clockFormats.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    clockFormats.set(timeZone, format);
  }
  const part = Object.fromEntries(format.formatToParts(instant).map(({ type, value }) => [type, value]));
  return Date.UTC(Number(part.year), Number(part.month) - 1, Number(part.day), Number(part.hour), Number(part.minute));
}
/**
 * O instante de um minuto de parede (0 a 1440) num dia civil da clínica; 1440 é o começo do dia seguinte. Calcula o
 * deslocamento do próprio instante, porque o horário de verão o muda.
 */
export function civilInstant(date: string, minute: number) {
  const wanted = Date.parse(`${date}T00:00:00Z`) + minute * 60_000;
  const offset = (instant: number) => wallClock(instant) - instant;
  return new Date(wanted - offset(wanted - offset(wanted)));
}
