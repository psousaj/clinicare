/**
 * Confirmação de presença pelo paciente na véspera ou no último dia aberto antes dela (ADR 0012). É um dado próprio: o status `confirmed` do
 * agendamento continua significando atendimento realizado.
 *
 * Gerar o link, confirmar e mudar o agendamento travam primeiro a linha do agendamento, nessa ordem: uma
 * confirmação simultânea a uma remarcação nunca vale para o horário novo.
 */
import { createHash, randomBytes } from 'node:crypto';
import { and, asc, eq, gte, inArray, isNull, lt, sql } from 'drizzle-orm';
import {
  appointmentConfirmations, appointments, authUsers, buildPatientAad, decryptValue, getDatabase, patients, tenants,
} from '@clinicare/db';
import { civilDateOf, civilDayStart, civilTimeOf, clinicTimeZone, nextCivilDate } from './civil-date';
import { privacyPath } from '@clinicare/config/legal';
import { recordConsent } from './consents';
import { appUrl } from './email-delivery';
import { hasEntitlement, requireEntitlement } from './entitlements';
import { logoUrl } from './identity-images';
import { autoDeliveries, whatsappAutoStatus } from './whatsapp';

const FEATURE = 'appointments.patient_confirmation' as const;
/** Só o que ainda vai acontecer e não foi encerrado pode ser confirmado. */
const CONFIRMABLE = ['planned', 'rescheduled'];
/** Até quantos dias civis à frente se procura o dia a confirmar. */
const DAYS_AHEAD = 7;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type Database = ReturnType<typeof getDatabase>;
type Executor = Pick<Database, 'select'>;
type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];

const failure = (message: string, status: 404 | 409, code: string) => Object.assign(new Error(message), { status, code });
const appointmentNotFound = () => failure('Agendamento não encontrado.', 404, 'APPOINTMENT_NOT_FOUND');
// Inexistente, vencido, revogado, clínica inativa ou sem o recurso: a mesma resposta.
const invalidLink = () => failure('Link inválido ou expirado.', 404, 'CONFIRMATION_LINK_INVALID');
const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');
/** A linha vale para o horário em que foi gerada; horário diferente a ignora, mesmo sem revogação. */
const sameSchedule = (confirmation: { expiresAt: Date }, appointment: { startsAt: Date }) => confirmation.expiresAt.getTime() === appointment.startsAt.getTime();

const activeFor = (tenantId: string, appointmentId: string) => and(
  eq(appointmentConfirmations.tenantId, tenantId), eq(appointmentConfirmations.appointmentId, appointmentId), isNull(appointmentConfirmations.revokedAt),
);

/** Invalida o link e a confirmação. Chame na transação que remarca, cancela ou marca falta, com o agendamento travado. */
export async function revokeAppointmentConfirmation(tx: Transaction, tenantId: string, appointmentId: string) {
  const now = new Date();
  await tx.update(appointmentConfirmations).set({ revokedAt: now, updatedAt: now }).where(activeFor(tenantId, appointmentId));
}

async function activeConfirmations(executor: Executor, tenantId: string, appointmentIds: string[]) {
  return appointmentIds.length
    ? executor.select().from(appointmentConfirmations).where(and(
        eq(appointmentConfirmations.tenantId, tenantId), inArray(appointmentConfirmations.appointmentId, appointmentIds), isNull(appointmentConfirmations.revokedAt),
      ))
    : [];
}

/** Quando o paciente confirmou cada agendamento, para o horário que ele tem hoje. */
export async function patientConfirmations(executor: Executor, tenantId: string, rows: Array<{ id: string; startsAt: Date }>) {
  const confirmations = await activeConfirmations(executor, tenantId, rows.map((row) => row.id));
  const byId = new Map(rows.map((row) => [row.id, row]));
  return new Map(confirmations
    .filter((row) => row.confirmedAt && sameSchedule(row, byId.get(row.appointmentId)!))
    .map((row) => [row.appointmentId, row.confirmedAt!]));
}

/** Confirmáveis da clínica daqui em diante, numa janela de instantes folgada: o dia civil é conferido por quem chama. */
const upcomingConfirmable = (tenantId: string, now: Date) => and(
  eq(appointments.tenantId, tenantId), isNull(appointments.deletedAt), inArray(appointments.status, CONFIRMABLE),
  gte(appointments.startsAt, now), lt(appointments.startsAt, new Date(now.getTime() + (DAYS_AHEAD + 2) * 86400000)),
);
const activePatientOf = () => and(eq(patients.tenantId, appointments.tenantId), eq(patients.id, appointments.patientId), isNull(patients.deletedAt));

/**
 * O dia a confirmar, no fuso da clínica: o primeiro dia civil depois de hoje com agendamento confirmável, até
 * `DAYS_AHEAD` dias à frente, para a clínica fechada no domingo confirmar a segunda antes. Sem nenhum, é amanhã.
 * É a única regra: lista, link e quem mais precisar do dia passam por aqui.
 */
export async function confirmationDay(tenantId: string, now = new Date(), executor: Executor = getDatabase()) {
  const tomorrow = nextCivilDate(civilDateOf(now));
  let last = tomorrow;
  for (let day = 1; day < DAYS_AHEAD; day++) last = nextCivilDate(last);
  const rows = await executor.select({ startsAt: appointments.startsAt }).from(appointments)
    .innerJoin(patients, activePatientOf())
    .where(upcomingConfirmable(tenantId, now))
    .orderBy(asc(appointments.startsAt));
  const date = rows.map((row) => civilDateOf(row.startsAt)).find((candidate) => candidate >= tomorrow && candidate <= last) ?? tomorrow;
  return { date, isTomorrow: date === tomorrow };
}

/** Quantos do dia a confirmar ainda estão sem a confirmação do paciente: os mesmos do risco de falta do radar. */
export async function countPendingConfirmations(tenantId: string, now = new Date()) {
  const { date, isTomorrow } = await confirmationDay(tenantId, now);
  const [row] = await getDatabase().select({ count: sql<string>`count(*)` }).from(appointments)
    .innerJoin(patients, activePatientOf())
    .where(and(
      upcomingConfirmable(tenantId, now),
      gte(appointments.startsAt, civilDayStart(date)), lt(appointments.startsAt, civilDayStart(nextCivilDate(date))),
      sql`not exists (select 1 from appointment_confirmations c where c.tenant_id = appointments.tenant_id and c.appointment_id = appointments.id
        and c.revoked_at is null and c.confirmed_at is not null and c.expires_at = appointments.starts_at)`,
    ));
  return { date, isTomorrow, count: Number(row!.count) };
}

const phoneOf = (tenantId: string, patient: typeof patients.$inferSelect) => patient.phoneCiphertext
  ? decryptValue({ ciphertext: patient.phoneCiphertext, nonce: patient.phoneNonce!, keyVersion: patient.phoneKeyVersion! }, buildPatientAad(tenantId, patient.id, 'phone', patient.phoneKeyVersion!))
  : null;

/** Agendamentos do dia a confirmar, com o telefone para a mensagem. */
export async function listTomorrowConfirmations(tenantId: string, now = new Date()) {
  const { date, isTomorrow } = await confirmationDay(tenantId, now);
  const rows = (await getDatabase().select({ appointment: appointments, patient: patients, professionalName: authUsers.name }).from(appointments)
    .innerJoin(patients, activePatientOf())
    .leftJoin(authUsers, eq(authUsers.id, appointments.professionalUserId))
    .where(upcomingConfirmable(tenantId, now))
    .orderBy(asc(appointments.startsAt), asc(appointments.id)))
    .filter((row) => civilDateOf(row.appointment.startsAt) === date);
  const confirmations = await activeConfirmations(getDatabase(), tenantId, rows.map((row) => row.appointment.id));
  const autoDelivery = await autoDeliveries(tenantId, rows.map((row) => row.appointment));
  return {
    date,
    isTomorrow,
    timeZone: clinicTimeZone(),
    whatsappAuto: await whatsappAutoStatus(tenantId),
    appointments: rows.map(({ appointment, patient, professionalName }) => {
      const confirmation = confirmations.find((row) => row.appointmentId === appointment.id && sameSchedule(row, appointment));
      return {
        id: appointment.id,
        patientId: patient.id,
        patientName: patient.fullName,
        patientPhone: phoneOf(tenantId, patient),
        professionalUserId: appointment.professionalUserId,
        professionalName,
        startsAt: appointment.startsAt,
        endsAt: appointment.endsAt,
        status: appointment.status,
        patientConfirmedAt: confirmation?.confirmedAt ?? null,
        autoDelivery: autoDelivery(appointment),
        confirmation: {
          status: confirmation?.confirmedAt ? 'confirmed' as const : confirmation ? 'pending' as const : 'not_requested' as const,
          linkCreatedAt: confirmation?.updatedAt ?? null,
        },
      };
    }),
  };
}

const newToken = () => randomBytes(32).toString('base64url');

/** O agendamento travado, se ainda aceita confirmação, com o paciente ativo dele. */
async function lockConfirmable(tx: Transaction, tenantId: string, appointmentId: string) {
  const [appointment] = await tx.select().from(appointments)
    .where(and(eq(appointments.tenantId, tenantId), eq(appointments.id, appointmentId), isNull(appointments.deletedAt))).for('update');
  if (!appointment) throw appointmentNotFound();
  const [patient] = await tx.select().from(patients)
    .where(and(eq(patients.tenantId, tenantId), eq(patients.id, appointment.patientId), isNull(patients.deletedAt)));
  return { appointment, patient: CONFIRMABLE.includes(appointment.status) ? patient : undefined };
}

/** Grava o token no link do horário atual do agendamento, que precisa estar travado. */
async function writeLink(tx: Transaction, tenantId: string, appointment: typeof appointments.$inferSelect, token: string, now: Date) {
  const [current] = await tx.select().from(appointmentConfirmations).where(activeFor(tenantId, appointment.id));
  const values = { tokenHash: hashToken(token), updatedAt: now };
  let confirmedAt: Date | null = null;
  if (current && sameSchedule(current, appointment)) {
    // Trocar o link não desfaz o que o paciente já confirmou para o mesmo horário.
    confirmedAt = current.confirmedAt;
    await tx.update(appointmentConfirmations).set(values).where(eq(appointmentConfirmations.id, current.id));
  } else {
    if (current) await revokeAppointmentConfirmation(tx, tenantId, appointment.id);
    await tx.insert(appointmentConfirmations).values({ tenantId, appointmentId: appointment.id, expiresAt: appointment.startsAt, createdAt: now, ...values });
  }
  return { url: appUrl(`/confirmar/${token}`).toString(), expiresAt: appointment.startsAt, confirmedAt };
}

/** Gera (ou troca) o link de um agendamento do dia a confirmar. O token só é devolvido aqui. */
export async function createConfirmationLink(tenantId: string, appointmentId: string, now = new Date()) {
  if (!UUID.test(appointmentId)) throw appointmentNotFound();
  await requireEntitlement(tenantId, FEATURE);
  const token = newToken();
  return getDatabase().transaction(async (tx) => {
    const { appointment, patient } = await lockConfirmable(tx, tenantId, appointmentId);
    if (!patient) throw failure('Este agendamento não aceita confirmação.', 409, 'APPOINTMENT_NOT_CONFIRMABLE');
    if (civilDateOf(appointment.startsAt) !== (await confirmationDay(tenantId, now, tx)).date) {
      throw failure(`O link só é gerado para o próximo dia com agendamento a confirmar, até ${DAYS_AHEAD} dias à frente. Este agendamento é de outro dia.`, 409, 'APPOINTMENT_NOT_IN_CONFIRMATION_DAY');
    }
    return writeLink(tx, tenantId, appointment, token, now);
  });
}

/** Sem link vivo para o horário atual: ninguém pediu a confirmação à mão. */
const withoutLiveLink = sql`not exists (select 1 from appointment_confirmations c where c.tenant_id = appointments.tenant_id
  and c.appointment_id = appointments.id and c.revoked_at is null and c.expires_at = appointments.starts_at)`;

/**
 * Para o envio automático (ADR 0028): os confirmáveis dos dias civis informados, com telefone, sem link vivo e sem
 * envio para o horário atual.
 */
export async function listUnsentConfirmations(tenantId: string, days: readonly string[], now: Date) {
  const rows = await getDatabase().select({ appointment: appointments, patient: patients }).from(appointments)
    .innerJoin(patients, activePatientOf())
    .where(and(
      upcomingConfirmable(tenantId, now), withoutLiveLink,
      sql`not exists (select 1 from whatsapp_deliveries d where d.tenant_id = appointments.tenant_id and d.appointment_id = appointments.id
        and d.starts_at = appointments.starts_at)`,
    ))
    .orderBy(asc(appointments.startsAt), asc(appointments.id));
  return rows.filter((row) => days.includes(civilDateOf(row.appointment.startsAt)) && row.patient.phoneCiphertext)
    .map(({ appointment, patient }) => ({ id: appointment.id, phone: phoneOf(tenantId, patient) }));
}

/**
 * Trava o agendamento e, se ele ainda pode receber o envio automático, devolve o que a mensagem precisa e como gerar o
 * link. A rota pública continua restrita ao dia a confirmar; aqui quem chama informa os dias da rodada.
 */
export async function lockForAutomaticLink(tx: Transaction, tenantId: string, appointmentId: string, days: readonly string[], now: Date) {
  const { appointment, patient } = await lockConfirmable(tx, tenantId, appointmentId);
  if (!patient || appointment.startsAt <= now || !days.includes(civilDateOf(appointment.startsAt))) return null;
  const [live] = await tx.select().from(appointmentConfirmations).where(activeFor(tenantId, appointmentId));
  if (live && sameSchedule(live, appointment)) return null;
  return {
    startsAt: appointment.startsAt,
    patientName: patient.fullName,
    patientPhone: phoneOf(tenantId, patient),
    async createLink() {
      const token = newToken();
      const { url } = await writeLink(tx, tenantId, appointment, token, now);
      return { url, tokenHash: hashToken(token) };
    },
  };
}

/** O envio falhou com certeza: o link não chegou a ninguém. Se já foi trocado ou confirmado, fica como está. */
export async function revokeUnsentLink(tenantId: string, tokenHash: string) {
  const now = new Date();
  await getDatabase().update(appointmentConfirmations).set({ revokedAt: now, updatedAt: now }).where(and(
    eq(appointmentConfirmations.tenantId, tenantId), eq(appointmentConfirmations.tokenHash, tokenHash),
    isNull(appointmentConfirmations.revokedAt), isNull(appointmentConfirmations.confirmedAt),
  ));
}

/** O que um token público alcança agora. */
async function usableLink(executor: Executor, token: string, now: Date) {
  const [found] = await executor.select({
    confirmation: appointmentConfirmations,
    appointment: appointments,
    patientName: patients.fullName,
    clinicName: tenants.name,
    logoObjectKey: tenants.logoObjectKey,
  }).from(appointmentConfirmations)
    .innerJoin(appointments, and(eq(appointments.tenantId, appointmentConfirmations.tenantId), eq(appointments.id, appointmentConfirmations.appointmentId)))
    .innerJoin(patients, and(eq(patients.tenantId, appointments.tenantId), eq(patients.id, appointments.patientId)))
    .innerJoin(tenants, eq(tenants.id, appointmentConfirmations.tenantId))
    .where(and(
      eq(appointmentConfirmations.tokenHash, hashToken(token)), isNull(appointmentConfirmations.revokedAt),
      isNull(appointments.deletedAt), inArray(appointments.status, CONFIRMABLE), isNull(patients.deletedAt), eq(tenants.active, true),
    ));
  if (!found || !sameSchedule(found.confirmation, found.appointment) || found.appointment.startsAt <= now) throw invalidLink();
  return found;
}

/** Confere token e plano. O plano é consultado fora de transação, como no resto da API. */
async function publicLink(token: string, now: Date) {
  if (!TOKEN.test(token)) throw invalidLink();
  const found = await usableLink(getDatabase(), token, now);
  if (!(await hasEntitlement(found.confirmation.tenantId, FEATURE))) throw invalidLink();
  return found;
}

export async function confirmationClinicId(token: string, now = new Date()) {
  return (await publicLink(token, now)).confirmation.tenantId;
}

/** Só o necessário para a pessoa reconhecer o horário: sem procedimento, telefone ou nome completo. Não confirma. */
export async function readConfirmation(token: string, now = new Date()) {
  const { confirmation, appointment, patientName, clinicName, logoObjectKey } = await publicLink(token, now);
  return {
    clinicName,
    logoUrl: logoUrl(logoObjectKey, `/public/appointment-confirmations/${token}/logo`),
    patientFirstName: patientName.trim().split(/\s+/)[0]!,
    startsAt: appointment.startsAt,
    date: civilDateOf(appointment.startsAt),
    time: civilTimeOf(appointment.startsAt),
    timeZone: clinicTimeZone(),
    confirmed: confirmation.confirmedAt !== null,
    privacyPath: privacyPath(confirmation.tenantId),
  };
}

/** Idempotente: repetir devolve o mesmo instante. */
export async function confirmPresence(token: string, consentVersion: string, now = new Date()) {
  const { confirmation } = await publicLink(token, now);
  return getDatabase().transaction(async (tx) => {
    // A trava espera quem estiver remarcando ou cancelando; a releitura decide com o que ficou gravado.
    await tx.execute(sql`select id from appointments where tenant_id = ${confirmation.tenantId} and id = ${confirmation.appointmentId} for update`);
    const current = (await usableLink(tx, token, now)).confirmation;
    const confirmedAt = current.confirmedAt ?? now;
    // `updatedAt` fica como está: é quando o link atual foi gerado.
    if (!current.confirmedAt) {
      await tx.update(appointmentConfirmations).set({ confirmedAt }).where(eq(appointmentConfirmations.id, current.id));
      await recordConsent(tx, current.tenantId, consentVersion, { appointmentId: current.appointmentId });
    }
    return { confirmed: true as const, confirmedAt };
  });
}
