import { clinicAuditLog, getDatabase } from '@clinicare/db';

type AuditExecutor = Pick<ReturnType<typeof getDatabase>, 'insert'>;

export type ClinicAuditEntry = {
  tenantId: string;
  /** Vínculo de quem agiu; nulo quando a ação não parte de uma pessoa da equipe. */
  actorUserId: string | null;
  action: string;
  targetType: string;
  targetId?: string | null;
  /** Nunca dado pessoal (nome, e-mail, telefone, texto livre): só ids, papéis, estados e valores. */
  detail?: Record<string, unknown>;
};

/** Grava na auditoria da clínica. Passe a transação da própria ação, para os dois valerem juntos. */
export async function recordClinicAudit(executor: AuditExecutor, entry: ClinicAuditEntry) {
  await executor.insert(clinicAuditLog).values({ ...entry, targetId: entry.targetId ?? null, detail: entry.detail ?? {} });
}
