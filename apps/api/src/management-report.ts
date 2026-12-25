/**
 * Relatório mensal gerencial (spec 2.1 E). Só leitura, por mês civil no fuso da clínica, numa única fotografia do
 * banco. Nenhuma conta nova: a produção são as sessões do repasse (`sessionValues`, por `readCommissionMonth`) e o
 * "a receber" e "em atraso" são os dos vencimentos (`settle`, por `readDebts`).
 *
 * Arquivado: o que aconteceu continua contando; o saldo dele não entra no "a receber". Apagado: só se apaga quem não
 * tem atendimento nem pagamento, mas as faltas e os cancelamentos dele somem junto com os agendamentos.
 */
import { and, count, eq, gte, inArray, isNull, lt, sql } from 'drizzle-orm';
import { appointments, attendances, getDatabase, payments } from '@clinicare/db';
import { civilDateOf } from './civil-date';
import { readCommissionMonth } from './commissions';
import { requireMonth } from './finance-input';
import { monthBoundsUtc } from './finance-report';
import { memberNames } from './professionals';
import { readDebts } from './receivables';

type Production = { attendances: number; valueCents: number };

function add<K>(groups: Map<K, Production>, key: K, valueCents: number) {
  const group = groups.get(key) ?? { attendances: 0, valueCents: 0 };
  group.attendances += 1;
  group.valueCents += valueCents;
  groups.set(key, group);
}

const byName = <T extends { name: string }>(rows: T[], id: (row: T) => string) =>
  rows.sort((one, other) => one.name.localeCompare(other.name, 'pt-BR') || id(one).localeCompare(id(other)));

export async function getManagementReport(tenantId: string, monthInput: unknown, now = new Date()) {
  const month = requireMonth(monthInput);
  const { start, end } = monthBoundsUtc(month);
  // Como no repasse, o que é datado depois de agora ainda não conta.
  const until = new Date(Math.min(end.getTime(), now.getTime() + 1));
  const today = civilDateOf(now);
  return getDatabase().transaction(async (tx) => {
    const { report, attendances: sessions } = await readCommissionMonth(tx, tenantId, month, now);
    // O repasse também lista sessões de meses anteriores liberadas neste; produção são só as realizadas nele.
    const performed = report.lines.filter((line) => line.performedAt >= start);

    const professionals = new Map<string, Production>();
    const services = new Map<string, Production>();
    const serviceNames = new Map<string, string>();
    const withoutProfessional: Production = { attendances: 0, valueCents: 0 };
    let withoutValue = 0;
    let totalCents = 0;
    const byId = new Map(sessions.map((session) => [session.id, session]));
    for (const { attendanceId, performedByUserId, valueCents } of performed) {
      // Sem valor tem linha própria: cada atendimento aparece uma vez em cada quadro.
      if (valueCents === null) {
        withoutValue += 1;
        continue;
      }
      totalCents += valueCents;
      if (performedByUserId === null) {
        withoutProfessional.attendances += 1;
        withoutProfessional.valueCents += valueCents;
      } else add(professionals, performedByUserId, valueCents);
      const { procedureId, procedureName } = byId.get(attendanceId)!;
      add(services, procedureId, valueCents);
      // As linhas vêm em ordem de realização: fica o nome mais recente.
      serviceNames.set(procedureId, procedureName);
    }

    const missed = await tx.select({ status: appointments.status, total: count() }).from(appointments).where(and(
      eq(appointments.tenantId, tenantId), isNull(appointments.deletedAt), inArray(appointments.status, ['no_show', 'cancelled']),
      gte(appointments.startsAt, start), lt(appointments.startsAt, end),
    )).groupBy(appointments.status);
    const missedOf = (status: string) => missed.find((row) => row.status === status)?.total ?? 0;

    // Novo é quem teve o primeiro atendimento realizado no mês; atendimento cancelado não conta.
    const firstVisits = tx.select({ patientId: attendances.patientId }).from(attendances)
      .where(and(eq(attendances.tenantId, tenantId), eq(attendances.status, 'performed')))
      .groupBy(attendances.patientId)
      .having(sql`min(${attendances.performedAt}) >= ${start.toISOString()}::timestamptz and min(${attendances.performedAt}) < ${until.toISOString()}::timestamptz`)
      .as('first_visits');
    const [newPatients] = await tx.select({ total: count() }).from(firstVisits);

    const [received] = await tx.select({ cents: sql<string>`coalesce(sum(${payments.amountCents}), 0)` }).from(payments)
      .where(and(eq(payments.tenantId, tenantId), isNull(payments.deletedAt), gte(payments.receivedAt, start), lt(payments.receivedAt, end)));

    // Posição de hoje, qualquer que seja o mês pedido.
    const debts = await readDebts(tx, tenantId, today);
    const names = await memberNames(tx, [...professionals.keys()]);

    return {
      month,
      attendances: performed.length,
      noShows: missedOf('no_show'),
      cancellations: missedOf('cancelled'),
      newPatients: newPatients!.total,
      production: {
        totalCents,
        byProfessional: byName([...professionals].map(([userId, group]) => ({ userId, name: names.get(userId) ?? '', ...group })), (row) => row.userId),
        withoutProfessional,
        byService: byName([...services].map(([procedureId, group]) => ({ procedureId, name: serviceNames.get(procedureId)!, ...group })), (row) => row.procedureId),
        withoutValue: { attendances: withoutValue },
      },
      receivedCents: Number(received!.cents),
      position: {
        date: today,
        receivableCents: debts.reduce((sum, debt) => sum + debt.outstandingCents, 0),
        overdueCents: debts.reduce((sum, debt) => sum + debt.overdueCents, 0),
      },
    };
  }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
}
