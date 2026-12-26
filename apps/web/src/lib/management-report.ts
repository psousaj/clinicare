// Relatório gerencial do mês (`apps/api/src/management-report.ts`). A tela, a folha e o CSV saem do mesmo JSON, sem refazer conta.
import { queryOptions } from '@tanstack/react-query';
import { z } from 'zod';
import { api } from '@/lib/api';
import { toCsv, type CsvCell } from '@/lib/csv';
import { civil, monthName } from '@/lib/finance';
import { keys } from '@/lib/queries';

const production = z.looseObject({ attendances: z.number(), valueCents: z.number() });
const managementReportSchema = z.looseObject({
  month: z.string(), attendances: z.number(), noShows: z.number(), cancellations: z.number(), newPatients: z.number(),
  production: z.looseObject({
    totalCents: z.number(),
    byProfessional: z.array(production.extend({ userId: z.string(), name: z.string() })), withoutProfessional: production,
    byService: z.array(production.extend({ procedureId: z.string(), name: z.string() })),
    withoutValue: z.looseObject({ attendances: z.number() }),
  }),
  receivedCents: z.number(),
  /** Situação de hoje, qualquer que seja o mês. O em atraso já está dentro do a receber. */
  position: z.looseObject({ date: z.string(), receivableCents: z.number(), overdueCents: z.number() }),
});
export type ManagementReport = z.output<typeof managementReportSchema>;

/** Sob `finance`: o que mexe em dinheiro ou em atendimento já relê. */
export const managementReportQuery = (month: string) => queryOptions({
  queryKey: [...keys.finance, 'management-report', month] as const,
  queryFn: () => api(`/api/finance/management-report?month=${month}`, { schema: managementReportSchema, fallbackError: 'Não foi possível montar o relatório.' }),
  staleTime: 0,
});

/** `valueCents` nulo: a sessão conta como atendimento, mas não tem valor para somar. */
export type ProductionRow = { key: string; name: string; attendances: number; valueCents: number | null };

const withoutValueRow = ({ production: { withoutValue } }: ManagementReport): ProductionRow[] =>
  withoutValue.attendances ? [{ key: 'without-value', name: 'Sem valor registrado', attendances: withoutValue.attendances, valueCents: null }] : [];

export function professionalRows(report: ManagementReport): ProductionRow[] {
  const { byProfessional, withoutProfessional } = report.production;
  return [
    ...byProfessional.map(({ userId, name, attendances, valueCents }) => ({ key: userId, name: name || 'Profissional sem nome', attendances, valueCents })),
    ...(withoutProfessional.attendances ? [{ key: 'without-professional', name: 'Sem profissional', attendances: withoutProfessional.attendances, valueCents: withoutProfessional.valueCents }] : []),
    ...withoutValueRow(report),
  ];
}

export const serviceRows = (report: ManagementReport): ProductionRow[] => [
  ...report.production.byService.map(({ procedureId, name, attendances, valueCents }) => ({ key: procedureId, name, attendances, valueCents })),
  ...withoutValueRow(report),
];

/** `dezembro de 2026, até 23/12/2026` enquanto o mês não termina. */
export const reportPeriod = ({ month, position: { date } }: ManagementReport) => `${monthName(month)}${date.startsWith(month) ? `, até ${civil(date)}` : ''}`;

/** Uma linha por número, para filtrar e somar na planilha. Por isso não há linha de total: ele é a produção do resumo. */
export function managementReportCsv(report: ManagementReport) {
  const period = reportPeriod(report), today = `hoje, ${civil(report.position.date)}`;
  const rows = (group: string, list: ProductionRow[]): CsvCell[][] => list.map(({ name, attendances, valueCents }) => [group, name, attendances, valueCents === null ? null : { cents: valueCents }, period]);
  return toCsv([
    ['Quadro', 'Item', 'Quantidade', 'Valor (R$)', 'Período'],
    ['Resumo', 'Produção', null, { cents: report.production.totalCents }, period],
    ['Resumo', 'Recebido', null, { cents: report.receivedCents }, period],
    ['Resumo', 'Atendimentos realizados', report.attendances, null, period],
    ['Resumo', 'Pacientes novos', report.newPatients, null, period],
    ['Resumo', 'Faltas', report.noShows, null, period],
    ['Resumo', 'Cancelados', report.cancellations, null, period],
    ...rows('Produção por profissional', professionalRows(report)),
    ...rows('Produção por serviço', serviceRows(report)),
    ['Posição de hoje', 'A receber', null, { cents: report.position.receivableCents }, today],
    ['Posição de hoje', 'Em atraso (parte do a receber)', null, { cents: report.position.overdueCents }, today],
  ]);
}
