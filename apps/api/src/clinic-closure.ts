/**
 * Encerramento de uma clínica (ADR 0027): `ativa → encerrada → exportada → entregue → apagando → apagada`, o estado
 * derivado das datas em `clinic_closures`. Só a CLI `manage` chama estas funções: não há rota.
 */
import { and, eq, isNull, sql } from 'drizzle-orm';
import { clinicClosures, crmOpportunities, getDatabase, patients, platformAdmins, tenants } from '@clinicare/db';
import { deactivateTenant, reactivateTenant } from './admin-commands';
import { disconnectClinicWhatsapp, lockWhatsapp } from './whatsapp';

/** A data de apagar é gravada no encerramento: mudar este número não muda o que já foi combinado. */
export const CLOSURE_GRACE_DAYS = 60;

type Database = ReturnType<typeof getDatabase>;
type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];
export type Closure = typeof clinicClosures.$inferSelect;
export type ClosureState = 'ativa' | 'encerrada' | 'exportada' | 'entregue' | 'apagando' | 'apagada';
export type ClosureBlocker = 'GRACE_PERIOD' | 'EXPORT_REQUIRED' | 'DELIVERY_REQUIRED' | 'EXPORT_HAS_GAPS';

export class ClosureError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const notFound = () => new ClosureError('TENANT_NOT_FOUND', 'Clínica não encontrada.');
export const notClosed = () => new ClosureError('CLOSURE_REQUIRED', 'A clínica não está encerrada. Use `manage tenant close` antes.');
const erasing = () => new ClosureError('ERASE_STARTED', 'O apagamento desta clínica já começou e não pode ser desfeito.');

const required = (value: string, option: string) => {
  const text = value.trim();
  if (!text) throw new Error(`Informe --${option}.`);
  return text;
};
export const assertTenantId = (tenantId: string) => {
  if (!UUID.test(tenantId)) throw notFound();
};

/** Identifica quem fez, para o registro; a autorização é o acesso ao servidor. */
export async function operatorId(executor: Pick<Database, 'select'>, email: string): Promise<string> {
  const [admin] = await executor.select({ id: platformAdmins.id }).from(platformAdmins)
    .where(and(sql`lower(${platformAdmins.email}) = ${required(email, 'operator').toLowerCase()}`, eq(platformAdmins.active, true)));
  if (!admin) throw new ClosureError('OPERATOR_INVALID', 'O e-mail de --operator não é de um administrador da plataforma ativo.');
  return admin.id;
}

/** O encerramento em aberto da clínica (inclusive o já apagado). */
export async function openClosure(executor: Pick<Database, 'select'>, tenantId: string): Promise<Closure | undefined> {
  const [closure] = await executor.select().from(clinicClosures).where(and(eq(clinicClosures.tenantId, tenantId), isNull(clinicClosures.reopenedAt)));
  return closure;
}

export function closureState(closure: Closure | undefined): ClosureState {
  if (!closure || closure.reopenedAt) return 'ativa';
  if (closure.erasedAt) return 'apagada';
  if (closure.eraseStartedAt) return 'apagando';
  if (closure.deliveredAt) return 'entregue';
  return closure.exportedAt ? 'exportada' : 'encerrada';
}

/** O que a clínica tem de pessoas: pacientes (inclusive arquivados) e oportunidades (inclusive excluídas). */
export async function clinicPeople(executor: Pick<Database, 'select'>, tenantId: string) {
  const [patient] = await executor.select({ total: sql<number>`count(*)::int` }).from(patients).where(eq(patients.tenantId, tenantId));
  const [opportunity] = await executor.select({ total: sql<number>`count(*)::int` }).from(crmOpportunities).where(eq(crmOpportunities.tenantId, tenantId));
  return { patients: patient!.total, opportunities: opportunity!.total };
}

/**
 * O que ainda impede apagar. Sem paciente nem oportunidade no funil, não há cópia a entregar; a carência vale do mesmo
 * jeito.
 */
export function closureBlockers(closure: Closure, people: { patients: number; opportunities: number }, now = new Date()): ClosureBlocker[] {
  const blockers: ClosureBlocker[] = [];
  if (now < closure.eraseAfter) blockers.push('GRACE_PERIOD');
  if (people.patients > 0 || people.opportunities > 0) {
    if (!closure.exportedAt) blockers.push('EXPORT_REQUIRED');
    if (!closure.deliveredAt) blockers.push('DELIVERY_REQUIRED');
  }
  if (closure.exportMissingFiles?.length) blockers.push('EXPORT_HAS_GAPS');
  return blockers;
}

/**
 * Trava a clínica e o encerramento em aberto: toda mudança de estado passa por aqui, uma de cada vez. A linha do
 * encerramento também é travada porque a exportação a grava sem travar a clínica.
 */
export async function lockClosure(tx: Transaction, tenantId: string) {
  const [clinic] = await tx.select({ name: tenants.name, active: tenants.active }).from(tenants).where(eq(tenants.id, tenantId)).for('update');
  const [closure] = await tx.select().from(clinicClosures).where(and(eq(clinicClosures.tenantId, tenantId), isNull(clinicClosures.reopenedAt))).for('update');
  return { clinic, closure: closure as Closure | undefined };
}

/** Clínica encerrada ou apagada não fica com sessão viva no WhatsApp (ADR 0028). Sem linha, não faz nada. */
export async function disconnectWhatsappOrStop(tx: Transaction, tenantId: string, unchanged: string) {
  try {
    await disconnectClinicWhatsapp(tx, tenantId);
  } catch (error) {
    if ((error as { code?: unknown }).code !== 'WHATSAPP_UNAVAILABLE') throw error;
    throw new ClosureError('WHATSAPP_UNAVAILABLE', `O WhatsApp da clínica não pôde ser desconectado: o WuzAPI não respondeu ou não está configurado (WHATSAPP_API_URL e WHATSAPP_ADMIN_TOKEN). ${unchanged}`);
  }
}

export async function closeClinic(input: { tenantId: string; request: string; operator: string }, now = new Date()) {
  assertTenantId(input.tenantId);
  const requestReference = required(input.request, 'request');
  return getDatabase().transaction(async (tx) => {
    const adminId = await operatorId(tx, input.operator);
    // Antes da trava da clínica: é a ordem de quem está conectando.
    await lockWhatsapp(tx, input.tenantId);
    const { clinic, closure } = await lockClosure(tx, input.tenantId);
    if (!clinic) throw notFound();
    if (closure) throw new ClosureError('CLOSURE_EXISTS', 'A clínica já está em encerramento.');
    await disconnectWhatsappOrStop(tx, input.tenantId, 'A clínica não foi encerrada.');
    await deactivateTenant(input.tenantId, tx);
    const eraseAfter = new Date(now.getTime() + CLOSURE_GRACE_DAYS * 86_400_000);
    await tx.insert(clinicClosures).values({ tenantId: input.tenantId, clinicName: clinic.name, requestReference, closedAt: now, closedByAdminId: adminId, eraseAfter });
    return { tenantId: input.tenantId, clinicName: clinic.name, state: 'encerrada' as const, closedAt: now, eraseAfter };
  });
}

export async function reopenClinic(input: { tenantId: string; operator: string }) {
  assertTenantId(input.tenantId);
  return getDatabase().transaction(async (tx) => {
    const adminId = await operatorId(tx, input.operator);
    const { clinic, closure } = await lockClosure(tx, input.tenantId);
    if (closure?.eraseStartedAt) throw erasing();
    if (!clinic) throw notFound();
    if (!closure) throw notClosed();
    await tx.update(clinicClosures).set({ reopenedAt: new Date(), reopenedByAdminId: adminId }).where(eq(clinicClosures.id, closure.id));
    await reactivateTenant(input.tenantId, tx);
    return { tenantId: input.tenantId, clinicName: clinic.name, state: 'ativa' as const };
  });
}

/** A clínica confirmou que recebeu o pacote. Sem isso nada é apagado, salvo em clínica sem paciente nem oportunidade no funil. */
export async function recordDelivery(input: { tenantId: string; reference: string; operator: string }) {
  assertTenantId(input.tenantId);
  const deliveryReference = required(input.reference, 'reference');
  return getDatabase().transaction(async (tx) => {
    const adminId = await operatorId(tx, input.operator);
    const { clinic, closure } = await lockClosure(tx, input.tenantId);
    if (closure?.eraseStartedAt) throw erasing();
    if (!clinic) throw notFound();
    if (!closure) throw notClosed();
    if (!closure.exportedAt) throw new ClosureError('EXPORT_REQUIRED', 'Exporte os dados antes de registrar a entrega.');
    const deliveredAt = new Date();
    await tx.update(clinicClosures).set({ deliveredAt, deliveryReference, deliveredByAdminId: adminId }).where(eq(clinicClosures.id, closure.id));
    return { tenantId: input.tenantId, clinicName: clinic.name, state: 'entregue' as const, deliveredAt, deliveryReference };
  });
}

/** Estado, datas, contagens e o que falta. Responde também depois de a clínica ter sido apagada. */
export async function closureStatus(tenantId: string, now = new Date()) {
  assertTenantId(tenantId);
  return getDatabase().transaction(async (tx) => {
    const [clinic] = await tx.select({ name: tenants.name, active: tenants.active }).from(tenants).where(eq(tenants.id, tenantId));
    const closure = await openClosure(tx, tenantId);
    if (!clinic && !closure) throw notFound();
    const people = await clinicPeople(tx, tenantId);
    const state = closureState(closure);
    const base = { tenantId, clinicName: clinic?.name ?? closure!.clinicName, state, active: clinic?.active ?? false, ...people };
    if (!closure) return base;
    return {
      ...base,
      requestReference: closure.requestReference,
      closedAt: closure.closedAt, eraseAfter: closure.eraseAfter,
      exportedAt: closure.exportedAt, exportManifestHash: closure.exportManifestHash, exportCounts: closure.exportCounts, missingFiles: closure.exportMissingFiles,
      deliveredAt: closure.deliveredAt, deliveryReference: closure.deliveryReference,
      eraseStartedAt: closure.eraseStartedAt, erasedAt: closure.erasedAt, erasedCounts: closure.erasedCounts,
      pending: state === 'apagada' ? [] : closureBlockers(closure, people, now),
    };
  }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
}
