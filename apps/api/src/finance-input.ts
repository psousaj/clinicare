// Entradas das rotas do financeiro: mês e data civil, no calendário da clínica.

export const invalidInput = (message: string, code?: string) => Object.assign(new Error(message), { status: 400, ...(code ? { code } : {}) });

const MONTH = /^20\d{2}-(0[1-9]|1[0-2])$/;
const DATE = /^20\d{2}-\d{2}-\d{2}$/;

export function requireMonth(value: unknown): string {
  if (typeof value !== 'string' || !MONTH.test(value)) throw invalidInput('Mês inválido: use AAAA-MM.', 'MONTH_INVALID');
  return value;
}

/** Data civil AAAA-MM-DD que existe no calendário. */
export function requireCivilDate(value: unknown, label: string): string {
  if (typeof value === 'string' && DATE.test(value)) {
    const instant = new Date(`${value}T00:00:00Z`);
    if (Number.isFinite(instant.getTime()) && instant.toISOString().slice(0, 10) === value) return value;
  }
  throw invalidInput(`${label} inválida: use AAAA-MM-DD.`, 'DATE_INVALID');
}
