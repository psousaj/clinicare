/**
 * Respostas de alerta do paciente (ADR 0030): de cada formulário, o último envio dele. Nada é gravado: as respostas
 * são abertas em memória a cada leitura.
 */
import { and, desc, eq, isNotNull } from 'drizzle-orm';
import { anamneses, anamnesisVersions, appliedAnamneses, buildProtectedAad, decryptValue, getDatabase, patients } from '@clinicare/db';
import { anamnesisAlerts, anamnesisAnswerOffered, type AnamnesisAlertRule, type AnamnesisField, type AnamnesisSchema, type PatientAnamnesisAlert } from '@clinicare/config/anamnesis-alerts';
import { isUuid } from './patients';

/**
 * O alerta de uma resposta: o atual para o que a pergunta ainda oferece, e o da versão respondida para o que já não
 * está entre as opções (texto corrigido, por exemplo), que o atual não teria como reconhecer.
 */
function alertFor(answered: AnamnesisField, now: AnamnesisField, answer: unknown): AnamnesisAlertRule | undefined {
  const given = Array.isArray(answer) ? answer : answer === undefined ? [] : [answer];
  const gone = given.filter((value) => !anamnesisAnswerOffered(now, value));
  if (!gone.length) return now['x-alert'];
  if (gone.length === given.length) return answered['x-alert'];
  // Só a múltipla escolha mistura as duas.
  const kept = (now['x-alert']?.when ?? []).filter((value) => given.includes(value));
  const old = (answered['x-alert']?.when ?? []).filter((value) => gone.includes(value));
  return old.length ? { ...(kept.length ? now : answered)['x-alert'], when: [...kept, ...old] } : now['x-alert'];
}

/**
 * O formulário que o paciente respondeu, com o alerta de cada pergunta que continua na versão atual (mesma chave)
 * trocado pelo atual: marcar um alerta hoje sinaliza quem já respondeu, e desmarcar tira o sinal.
 */
export function withCurrentAlerts(snapshot: unknown, current: unknown, answers: Record<string, unknown>): unknown {
  const answered = snapshot as Partial<AnamnesisSchema> | null;
  const now = (current as Partial<AnamnesisSchema> | null)?.properties;
  if (!answered?.properties || !now) return snapshot;
  const properties = Object.fromEntries(Object.entries(answered.properties).map(([key, field]) => {
    if (!Object.hasOwn(now, key)) return [key, field];
    return [key, { ...field, 'x-alert': alertFor(field, now[key]!, answers[key]) }];
  }));
  return { ...answered, properties };
}

/** Null quando o paciente não é da clínica. */
export async function listPatientAnamnesisAlerts(tenantId: string, patientId: string): Promise<PatientAnamnesisAlert[] | null> {
  if (!isUuid(patientId)) return null;
  const db = getDatabase();
  const [patient] = await db.select({ id: patients.id }).from(patients).where(and(eq(patients.tenantId, tenantId), eq(patients.id, patientId)));
  if (!patient) return null;
  const rows = await db.selectDistinctOn([appliedAnamneses.anamnesisId], {
    id: appliedAnamneses.id, title: appliedAnamneses.titleSnapshot, schema: appliedAnamneses.schemaSnapshot, submittedAt: appliedAnamneses.submittedAt,
    ciphertext: appliedAnamneses.answersCiphertext, nonce: appliedAnamneses.answersNonce, keyVersion: appliedAnamneses.answersKeyVersion,
    currentSchema: anamnesisVersions.schema,
  }).from(appliedAnamneses)
    .innerJoin(anamneses, and(eq(anamneses.tenantId, appliedAnamneses.tenantId), eq(anamneses.id, appliedAnamneses.anamnesisId)))
    .leftJoin(anamnesisVersions, and(eq(anamnesisVersions.tenantId, anamneses.tenantId), eq(anamnesisVersions.anamnesisId, anamneses.id), eq(anamnesisVersions.version, anamneses.currentVersion)))
    .where(and(eq(appliedAnamneses.tenantId, tenantId), eq(appliedAnamneses.patientId, patientId), isNotNull(appliedAnamneses.submittedAt), isNotNull(appliedAnamneses.answersCiphertext)))
    .orderBy(appliedAnamneses.anamnesisId, desc(appliedAnamneses.submittedAt), desc(appliedAnamneses.createdAt));
  return rows
    .sort((a, b) => b.submittedAt!.getTime() - a.submittedAt!.getTime())
    .flatMap((row) => {
      // O que não abre interrompe a leitura: um alerta nunca some em silêncio.
      const answers = JSON.parse(decryptValue({ ciphertext: row.ciphertext!, nonce: row.nonce!, keyVersion: row.keyVersion! }, buildProtectedAad(tenantId, 'applied_anamneses', row.id, 'answers', row.keyVersion!)));
      return anamnesisAlerts(withCurrentAlerts(row.schema, row.currentSchema, answers), answers)
        .map((alert) => ({ formId: row.id, formTitle: row.title, submittedAt: row.submittedAt!.toISOString(), ...alert }));
    });
}
