export function anamnesisValidUntil(submittedAt: Date, validityMonths: unknown): Date {
  const months = typeof validityMonths === 'number' && Number.isInteger(validityMonths) && validityMonths > 0
    ? validityMonths
    : 12;
  const date = new Date(submittedAt);
  const day = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + months);
  const endOfMonth = new Date(date);
  endOfMonth.setUTCMonth(endOfMonth.getUTCMonth() + 1, 0);
  date.setUTCDate(Math.min(day, endOfMonth.getUTCDate()));
  return date;
}
