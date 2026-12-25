/**
 * Textos prontos de WhatsApp. O padrão fica no código; o banco guarda só o que a clínica mudou. Sem a
 * confirmação pelo paciente no plano vale o padrão, e o texto gravado é preservado até o recurso voltar.
 */
import { and, eq } from 'drizzle-orm';
import {
  DEFAULT_MESSAGE_TEMPLATES, MESSAGE_TEMPLATE_KINDS, MESSAGE_TEMPLATE_MAX_LENGTH, MESSAGE_TEMPLATE_REQUIRED_VARIABLES,
  MESSAGE_TEMPLATE_VARIABLES, MessageTemplateError, parseMessageTemplate, type MessageTemplateKind,
} from '@clinicare/config/whatsapp';
import { clinicMessageTemplates, getDatabase } from '@clinicare/db';
import { hasEntitlement, requireEntitlement } from './entitlements';

const FEATURE = 'appointments.patient_confirmation' as const;

function templateKind(value: string): MessageTemplateKind {
  const kind = MESSAGE_TEMPLATE_KINDS.find((candidate) => candidate === value);
  if (!kind) throw Object.assign(new Error('Modelo de mensagem não encontrado.'), { status: 404, code: 'MESSAGE_TEMPLATE_KIND_INVALID' });
  return kind;
}

const templateResponse = (kind: MessageTemplateKind, stored?: string) => ({
  kind,
  body: stored ?? DEFAULT_MESSAGE_TEMPLATES[kind],
  defaultBody: DEFAULT_MESSAGE_TEMPLATES[kind],
  custom: stored !== undefined,
  variables: MESSAGE_TEMPLATE_VARIABLES[kind],
  requiredVariables: MESSAGE_TEMPLATE_REQUIRED_VARIABLES[kind],
});

export async function listMessageTemplates(tenantId: string) {
  const customizable = await hasEntitlement(tenantId, FEATURE);
  const rows = customizable ? await getDatabase().select().from(clinicMessageTemplates).where(eq(clinicMessageTemplates.tenantId, tenantId)) : [];
  return {
    customizable,
    maxLength: MESSAGE_TEMPLATE_MAX_LENGTH,
    templates: MESSAGE_TEMPLATE_KINDS.map((kind) => templateResponse(kind, rows.find((row) => row.kind === kind)?.body)),
  };
}

export async function saveMessageTemplate(tenantId: string, kindValue: string, input: unknown) {
  const kind = templateKind(kindValue);
  await requireEntitlement(tenantId, FEATURE);
  let body: string;
  try {
    body = parseMessageTemplate(kind, (input as { body?: unknown } | null)?.body);
  } catch (error) {
    if (error instanceof MessageTemplateError) throw Object.assign(new Error(error.message), { status: 400, code: error.code });
    throw error;
  }
  await getDatabase().insert(clinicMessageTemplates).values({ tenantId, kind, body })
    .onConflictDoUpdate({ target: [clinicMessageTemplates.tenantId, clinicMessageTemplates.kind], set: { body, updatedAt: new Date() } });
  return templateResponse(kind, body);
}

/** Volta ao padrão. */
export async function resetMessageTemplate(tenantId: string, kindValue: string) {
  const kind = templateKind(kindValue);
  await getDatabase().delete(clinicMessageTemplates).where(and(eq(clinicMessageTemplates.tenantId, tenantId), eq(clinicMessageTemplates.kind, kind)));
  return templateResponse(kind);
}
