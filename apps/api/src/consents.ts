/**
 * Consentimento dos formulários públicos (ADR 0023). A rota confere o que veio (`requireConsent`) antes de qualquer
 * gravação, e o registro entra na mesma transação do dado que ele autoriza. O formulário respondido dentro da clínica
 * não passa por aqui.
 */
import { isLegalVersion, LEGAL_VERSION } from '@clinicare/config/legal';
import { getDatabase, publicConsents } from '@clinicare/db';

type Transaction = Parameters<Parameters<ReturnType<typeof getDatabase>['transaction']>[0]>[0];

const refused = (message: string, code: string) => Object.assign(new Error(message), { status: 400, code });

/**
 * Exige `consent: true` e uma `consentVersion` publicada no corpo. Devolve a versão. Com `current`, só a vigente serve:
 * é para quem grava o texto aceito, e o texto que a API tem é o de agora.
 */
export function requireConsent(body: unknown, { current = false } = {}): string {
  const { consent, consentVersion } = (body ?? {}) as { consent?: unknown; consentVersion?: unknown };
  if (consent !== true) throw refused('Marque o consentimento para continuar.', 'CONSENT_REQUIRED');
  if (!isLegalVersion(consentVersion) || (current && consentVersion !== LEGAL_VERSION)) throw refused('A Política de Privacidade mudou. Recarregue a página e marque novamente.', 'CONSENT_VERSION_UNKNOWN');
  return consentVersion;
}

/** O que o consentimento autorizou: define o contexto. O aceite de orçamento fica no próprio orçamento. */
type ConsentReference = { opportunityId: string } | { appliedAnamnesisId: string } | { appointmentId: string };

export async function recordConsent(tx: Transaction, tenantId: string, version: string, reference: ConsentReference) {
  const context = 'opportunityId' in reference ? 'site' : 'appliedAnamnesisId' in reference ? 'anamnesis' : 'appointment_confirmation';
  // Só a anamnese tem índice único: os rascunhos seguintes não repetem o aceite da mesma versão.
  await tx.insert(publicConsents).values({ tenantId, context, documentVersion: version, ...reference }).onConflictDoNothing();
}
