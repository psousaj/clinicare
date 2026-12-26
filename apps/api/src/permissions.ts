import type { MiddlewareHandler } from 'hono';
import { matchedRoutes } from 'hono/route';
import { clinicSession, requireClinicSession } from './auth-routes';

/**
 * Equipe e acessos (ADR 0011): os papéis e o que cada um pode fazer são fixos em código.
 * O servidor nega por padrão: rota `/api/*` que não está em `ROUTE_PERMISSIONS` nem em `PUBLIC_API_ROUTES` responde 403.
 */
export const CLINIC_ROLES = ['admin', 'professional', 'reception'] as const;
export type ClinicRole = (typeof CLINIC_ROLES)[number];

export const PERMISSION_MATRIX = {
  'patients.read': ['admin', 'professional', 'reception'],
  'patients.write': ['admin', 'professional', 'reception'],
  clinical: ['admin', 'professional'],
  documents: ['admin', 'professional'],
  'catalog.read': ['admin', 'professional', 'reception'],
  'catalog.write': ['admin'],
  // Só o formulário. Quais procedimentos o exigem é `catalog.write` (ADR 0011).
  'anamnesis.write': ['admin', 'professional'],
  schedule: ['admin', 'professional', 'reception'],
  payments: ['admin', 'reception'],
  finance: ['admin'],
  crm: ['admin', 'reception'],
  'patients.export': ['admin'],
  // Arquivar, reativar, apagar e ver os arquivados (ADR 0025).
  'patients.remove': ['admin'],
  'clinic.manage': ['admin'],
} as const satisfies Record<string, readonly ClinicRole[]>;
export type Permission = keyof typeof PERMISSION_MATRIX;

/**
 * Além das permissões, há dois requisitos sobre a própria conta:
 * `member` é qualquer vínculo ativo; `professional.self` é o perfil profissional e a assinatura padrão
 * da própria pessoa, que só fazem sentido para quem atende (admin e profissional).
 */
const SELF_REQUIREMENTS = {
  member: CLINIC_ROLES,
  'professional.self': ['admin', 'professional'],
} as const satisfies Record<string, readonly ClinicRole[]>;
export type RouteRequirement = Permission | keyof typeof SELF_REQUIREMENTS;

export const isClinicRole = (value: unknown): value is ClinicRole => (CLINIC_ROLES as readonly unknown[]).includes(value);

export function permissionsFor(role: ClinicRole): Permission[] {
  return (Object.keys(PERMISSION_MATRIX) as Permission[]).filter((permission) => (PERMISSION_MATRIX[permission] as readonly ClinicRole[]).includes(role));
}

export function roleAllows(role: ClinicRole, requirement: RouteRequirement): boolean {
  const roles: readonly ClinicRole[] = requirement === 'member' || requirement === 'professional.self' ? SELF_REQUIREMENTS[requirement] : PERMISSION_MATRIX[requirement];
  return roles.includes(role);
}

export const permissionError = () => Object.assign(new Error('Seu perfil de acesso não permite esta operação.'), { status: 403, code: 'CLINIC_PERMISSION_REQUIRED' });

/** Exige sessão de clínica e o requisito informado. */
export function requirePermission(requirement: RouteRequirement): MiddlewareHandler {
  return async (c, next) => requireClinicSession(c, async () => {
    if (!roleAllows(clinicSession(c).role, requirement)) {
      c.res = c.json({ error: permissionError().message, code: permissionError().code }, 403);
      return;
    }
    await next();
  });
}

/** Rotas públicas ou que tratam da própria conta: decidem o acesso sozinhas. Lista fechada. */
export const PUBLIC_API_ROUTES: readonly string[] = [
  'GET /api/auth/*',
  'POST /api/auth/*',
  'GET /api/account/state',
  'POST /api/clinics/onboarding',
  'GET /api/saas/plans',
  'GET /api/health',
];

export const ROUTE_PERMISSIONS: Readonly<Record<string, RouteRequirement>> = {
  // Própria conta
  'POST /api/auth/initial-password-choice': 'member',
  'POST /api/auth/change-password': 'member',
  'POST /api/auth/change-email': 'member',
  'GET /api/auth/me': 'member',
  'PATCH /api/auth/me': 'member', // `clinicName` exige ainda `clinic.manage`, conferido no handler.
  'GET /api/auth/professional-profile': 'professional.self',
  'PUT /api/auth/professional-profile': 'professional.self',
  'GET /api/auth/default-signature': 'professional.self',
  'PUT /api/auth/default-signature': 'professional.self',
  'PUT /api/auth/me/photo': 'member',
  'DELETE /api/auth/me/photo': 'member',

  // Imagens: a logo é da gestão; todos da clínica veem a logo e as fotos.
  'GET /api/users/:userId/photo': 'member',
  'GET /api/clinic/logo': 'member',
  'PUT /api/clinic/logo': 'clinic.manage',
  'DELETE /api/clinic/logo': 'clinic.manage',

  // Assinatura do SaaS. A leitura das funcionalidades é de todos; os dados comerciais são cortados no handler.
  'GET /api/saas/subscription': 'member',
  'POST /api/saas/plan-requests': 'clinic.manage',
  'DELETE /api/saas/plan-requests/current': 'clinic.manage',

  // Equipe
  'GET /api/team': 'clinic.manage',
  'POST /api/team/invitations': 'clinic.manage',
  'POST /api/team/invitations/:id/resend': 'clinic.manage',
  'DELETE /api/team/invitations/:id': 'clinic.manage',
  'PATCH /api/team/members/:userId': 'clinic.manage',
  'DELETE /api/team/members/:userId': 'clinic.manage',
  'GET /api/professionals': 'schedule',

  // Pacientes
  'GET /api/patients': 'patients.read',
  'GET /api/patients/:id': 'patients.read',
  'GET /api/patients/:id/export': 'patients.export',
  'POST /api/patients': 'patients.write',
  'PUT /api/patients/:id': 'patients.write',
  'GET /api/patients/:id/removal': 'patients.remove',
  'POST /api/patients/:id/archive': 'patients.remove',
  'POST /api/patients/:id/unarchive': 'patients.remove',
  'POST /api/patients/:id/erase': 'patients.remove',
  'GET /api/patients/:id/relationship': 'clinical',
  'GET /api/patients/:id/history': 'clinical',

  // Evolução e problemas (ADR 0022). Escrever exige também `patient.clinical_notes` no plano.
  'GET /api/patients/:id/clinical-notes': 'clinical',
  'POST /api/patients/:id/clinical-notes': 'clinical',
  'POST /api/clinical-notes/:id/void': 'clinical',
  'GET /api/patients/:id/problems': 'clinical',
  'POST /api/patients/:id/problems': 'clinical',
  'POST /api/patient-problems/:id/resolve': 'clinical',

  // Anexos e exames. Só enviar exige também `patient.attachments` no plano.
  'GET /api/patients/:id/attachments': 'clinical',
  'POST /api/patients/:id/attachments/presign': 'clinical',
  'POST /api/patients/:id/attachments': 'clinical',
  'GET /api/patient-attachments/:id/file': 'clinical',
  'DELETE /api/patient-attachments/:id': 'clinical',

  // Catálogo
  'GET /api/procedures': 'catalog.read',
  'POST /api/procedures': 'catalog.write',
  'PUT /api/procedures/:id': 'catalog.write',
  'PUT /api/procedures/:id/anamneses': 'catalog.write',
  'GET /api/anamneses': 'catalog.read',
  'POST /api/anamneses': 'anamnesis.write',
  'PATCH /api/anamneses/:id': 'anamnesis.write',
  'POST /api/anamneses/:id/versions': 'anamnesis.write',
  'GET /api/anamneses/:id/history': 'anamnesis.write',
  'GET /api/combos': 'catalog.read',
  'POST /api/combos': 'catalog.write',
  'PUT /api/combos/:id': 'catalog.write',
  'GET /api/plans': 'catalog.read',
  'POST /api/plans': 'catalog.write',
  'PUT /api/plans/:id': 'catalog.write',
  'GET /api/events': 'catalog.read',
  'POST /api/events': 'catalog.write',
  'PUT /api/events/:id': 'catalog.write',
  'GET /api/contracts': 'catalog.read',
  'POST /api/contracts': 'catalog.write',
  'PATCH /api/contracts/:id': 'catalog.write',
  'POST /api/contracts/:id/versions': 'catalog.write',
  'POST /api/contracts/:id/versions/rendered-pdf/presign': 'catalog.write',
  'POST /api/contracts/:id/versions/rendered-pdf': 'catalog.write',
  'POST /api/contracts/:id/draft/presign': 'catalog.write',
  'GET /api/contracts/:id/draft/editor': 'catalog.write',
  'PUT /api/contracts/:id/draft': 'catalog.write',
  'POST /api/contracts/:id/publish': 'catalog.write',

  // Acompanhamentos: a leitura serve à agenda e à cobrança (dado clínico e documentos são cortados);
  // criar e encerrar aplica contratos e anamneses, então é de quem atende.
  'GET /api/followups': 'schedule',
  'GET /api/followups/:id': 'schedule',
  'POST /api/followups': 'clinical',
  'PATCH /api/followups/:id/state': 'clinical',
  'POST /api/followups/:id/cancel': 'clinical',
  'POST /api/followups/:id/items/:itemId/cancel': 'clinical',

  // Pagamentos
  'GET /api/followups/:id/payments': 'payments',
  'POST /api/payments': 'payments',
  'DELETE /api/payments/:id': 'payments',

  // Vencimentos (ADR 0021). Gravar parcelas exige também `finance.installments`; ler e remover, não.
  'PUT /api/followups/:id/installments': 'payments',
  'GET /api/receivables': 'payments',

  // Orçamento (ADR 0024): administrador e recepção. Escrever exige `sales.quotes`; a lista continua legível sem ele.
  'GET /api/quotes': 'crm',
  'POST /api/quotes': 'crm',
  'PUT /api/quotes/:id': 'crm',
  'POST /api/quotes/:id/send': 'crm',
  'POST /api/quotes/:id/cancel': 'crm',
  'POST /api/quotes/:id/open': 'crm',

  // Pix: a chave é da gestão; quem cobra só descobre se está configurada (a resposta é cortada no handler).
  'GET /api/clinic/pix-settings': 'payments',
  'PUT /api/clinic/pix-settings': 'clinic.manage',
  'DELETE /api/clinic/pix-settings': 'clinic.manage',
  'POST /api/payments/pix-charge': 'payments',
  'GET /api/payments/:id/receipt': 'payments',

  // WhatsApp automático (ADR 0028). Conectar e ligar exigem também `whatsapp.automation`; ler e desconectar, não.
  'GET /api/whatsapp': 'clinic.manage',
  'POST /api/whatsapp/connect': 'clinic.manage',
  'PATCH /api/whatsapp': 'clinic.manage',
  'DELETE /api/whatsapp': 'clinic.manage',

  // Financeiro da clínica: despesas, relatório e repasse. Todos exigem também `finance.reports` no plano.
  'GET /api/finance/expenses': 'finance',
  'POST /api/finance/expenses': 'finance',
  'PUT /api/finance/expenses/:id': 'finance',
  'PATCH /api/finance/expenses/:id/payment': 'finance',
  'DELETE /api/finance/expenses/:id': 'finance',
  'GET /api/finance/report': 'finance',
  'GET /api/finance/management-report': 'finance',
  'GET /api/finance/commissions': 'finance',
  'GET /api/finance/commissions/:userId': 'finance',
  'GET /api/finance/commission-rates': 'finance',
  'PUT /api/finance/commission-rates/:userId/:startsOn': 'finance',
  'DELETE /api/finance/commission-rates/:userId/:startsOn': 'finance',

  // CRM. Todas exigem também `crm.pipeline` no plano.
  'GET /api/crm/opportunities': 'crm',
  'POST /api/crm/opportunities': 'crm',
  'GET /api/crm/opportunities/:id': 'crm',
  'PATCH /api/crm/opportunities/:id': 'crm',
  'POST /api/crm/opportunities/:id/move': 'crm',
  'POST /api/crm/opportunities/:id/convert': 'crm',
  'DELETE /api/crm/opportunities/:id': 'crm',

  // Painel do dia: todos os papéis têm agenda; o restante a rota omite conforme a permissão de cada um.
  'GET /api/dashboard/today': 'schedule',

  // Radar de recuperação. Exige também `crm.recovery` no plano.
  'GET /api/crm/recovery': 'crm',
  'POST /api/crm/recovery/actions': 'crm',
  'DELETE /api/crm/recovery/actions/:id': 'crm',

  // Site da clínica: editor. Todas exigem também `clinic.website` no plano.
  'GET /api/clinic/site': 'clinic.manage',
  'PUT /api/clinic/site': 'clinic.manage',
  'POST /api/clinic/site/publish': 'clinic.manage',
  'POST /api/clinic/site/unpublish': 'clinic.manage',
  'GET /api/clinic/site/slug': 'clinic.manage',
  'POST /api/clinic/site/preview': 'clinic.manage',
  'POST /api/clinic/site/photos': 'clinic.manage',
  'PUT /api/clinic/site/photos/order': 'clinic.manage',
  'GET /api/clinic/site/photos/:id': 'clinic.manage',
  'PATCH /api/clinic/site/photos/:id': 'clinic.manage',
  'DELETE /api/clinic/site/photos/:id': 'clinic.manage',

  // Dados da clínica (saem no recibo)
  'GET /api/clinic/profile': 'clinic.manage',
  'PUT /api/clinic/profile': 'clinic.manage',

  // Mensagens prontas: lê quem usa a agenda ou cobra (todos têm a agenda).
  'GET /api/message-templates': 'schedule',
  'PUT /api/message-templates/:kind': 'clinic.manage',
  'DELETE /api/message-templates/:kind': 'clinic.manage',

  // Recepção e caixa do dia (ADR 0019). No caixa, quem não tem `finance` recebe só o que registrou.
  'GET /api/reception/today': 'schedule',
  'POST /api/appointments/:id/arrival': 'schedule',
  'DELETE /api/appointments/:id/arrival': 'schedule',
  'GET /api/reception/cash': 'payments',
  // Bloqueios da agenda (ADR 0020).
  'GET /api/schedule-blocks': 'schedule',
  'POST /api/schedule-blocks': 'schedule',
  'PUT /api/schedule-blocks/:id': 'schedule',
  'DELETE /api/schedule-blocks/:id': 'schedule',

  // Agenda
  'GET /api/appointments/tomorrow-confirmations': 'schedule',
  'POST /api/appointments/:id/confirmation-link': 'schedule',
  'GET /api/appointments': 'schedule',
  'POST /api/appointments': 'schedule',
  'PATCH /api/appointments/:id': 'schedule',
  'DELETE /api/appointments/:id': 'schedule',
  'POST /api/appointments/:id/no-show': 'schedule',
  'POST /api/appointments/:id/cancel': 'schedule',
  'POST /api/appointments/:id/confirm': 'clinical',
  'POST /api/appointments/:id/attendance': 'clinical',

  // Atendimentos, fotos e anamneses
  'GET /api/attendances': 'clinical',
  'GET /api/attendances/:id': 'clinical',
  'POST /api/attendances': 'clinical',
  'PATCH /api/attendances/:id': 'clinical',
  'PATCH /api/attendances/:id/cancel': 'clinical',
  'POST /api/uploads/presign': 'clinical',
  'POST /api/attendances/:id/photos': 'clinical',
  'DELETE /api/attendances/:id/photos/:photoId': 'clinical',
  'POST /api/patient-anamneses': 'clinical',
  'GET /api/patient-anamneses/:id': 'clinical',
  'POST /api/patient-anamneses/:id/answers': 'clinical',
  'POST /api/anamnesis-requests': 'clinical',
  'PUT /api/anamnesis-requests/:id/refresh': 'clinical',
  'POST /api/anamnesis-responses/:id/notes': 'clinical',
  'GET /api/anamnesis-responses/:id/notes': 'clinical',
  'GET /api/patients/:id/anamnesis-alerts': 'clinical',

  // Mapa de aplicações. Gravar exige também `clinical.application_map` no plano; ler o que já existe, não.
  'GET /api/attendances/:id/applications': 'clinical',
  'PUT /api/attendances/:id/applications': 'clinical',
  'GET /api/attendances/:id/applications/previous': 'clinical',
  'GET /api/application-products': 'clinical',
  'POST /api/application-products': 'clinical',
  'PATCH /api/application-products/:id': 'clinical',

  // Contratos aplicados e assinaturas
  'POST /api/followup-contracts/:id/documents/presign': 'documents',
  'POST /api/followup-contracts/:id/documents': 'documents',
  'GET /api/followup-contracts/:id/documents': 'documents',
  'POST /api/followup-contracts/:id/generate': 'documents',
  'POST /api/followup-contracts/:id/retry': 'documents',
  'POST /api/followup-contracts/:id/reprocess': 'documents',
  // Manda o link de assinatura pelo WhatsApp da clínica (ADR 0029). Exige também `whatsapp.automation`.
  'POST /api/followup-contracts/:id/whatsapp': 'documents',
  'GET /api/applied-documents/:id': 'documents',
  'DELETE /api/applied-documents/:id': 'documents',
  'POST /api/applied-documents/cleanup': 'documents',
  'GET /api/signature-pending': 'documents',
  'GET /api/signature-history': 'documents',
  'GET /api/signature-participants/:id/pdf': 'documents',
  'GET /api/signature-participants/:id/revisions/:revisionId/pdf': 'documents',
  'POST /api/signature-participants/:id/refresh': 'documents',
  // Assinar em nome da clínica continua sendo só do administrador, como antes da equipe.
  'POST /api/signature-participants/:id/preview': 'clinic.manage',
  'POST /api/signature-participants/:id/confirm': 'clinic.manage',
  'POST /api/signature-participants/:id/external/export': 'clinic.manage',
  'GET /api/signature-participants/:id/external/:attemptId/file': 'clinic.manage',
  'POST /api/signature-participants/:id/external/import': 'clinic.manage',
  'POST /api/signature-participants/:id/external/confirm': 'clinic.manage',
  'POST /api/signature-participants/:id/external/cancel': 'clinic.manage',
};

/**
 * Guarda única de `/api/*`, montada antes de todas as rotas. A rota que vai responder é a primeira casada com
 * método próprio; sem ela (caminho desconhecido ou rota registrada com `.all`) a requisição é negada.
 */
export const authorizeApiRoutes: MiddlewareHandler = async (c, next) => {
  const target = matchedRoutes(c).find((route) => route.method !== 'ALL');
  const key = target ? `${target.method} ${target.path}` : null;
  if (key && PUBLIC_API_ROUTES.includes(key)) return next();
  const requirement = key ? ROUTE_PERMISSIONS[key] : undefined;
  if (requirement) return requirePermission(requirement)(c, next);
  return requireClinicSession(c, async () => {
    c.res = c.json({ error: permissionError().message, code: permissionError().code }, 403);
  });
};
