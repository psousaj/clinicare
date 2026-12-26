// Respostas de `GET /api/saas/subscription` para os testes, com as funcionalidades coerentes com a matriz
// dos planos da migration 0037 mais `contracts.editor`, `team.members`, `finance.pix_charge` e `appointments.patient_confirmation`
// (Standard e Pró, migrations 0043, 0044, 0047 e 0048) e `finance.reports`, `crm.pipeline` e `clinical.application_map` (Pró, migrations 0049, 0050 e 0053), `crm.recovery` (Pró, migration 0051) e `clinic.website` (Pró, migration 0052).
// A 0054 acrescenta `finance.installments`, `patient.attachments` e `patient.clinical_notes` (Standard e Pró) e `sales.quotes` (Pró). `whatsapp.automation` (Pró) veio depois.
const free = [
  'dashboard.upcoming_sessions', 'dashboard.recent_patients', 'patients.crud', 'attendances.single_sessions', 'appointments.single_sessions',
  'catalog.single_procedures', 'anamnesis.in_clinic', 'finance.single_session_payments', 'contracts.docx_import', 'documents.historical_read',
  'settings.clinic_account',
];
const standard = [
  ...free, 'dashboard.document_tasks', 'patient.session_photos', 'patient.custom_fields', 'followups', 'appointments.followup_sessions',
  'catalog.combos', 'catalog.clinical_plans', 'anamnesis.public_links', 'contracts.generation', 'contracts.patient_signatures', 'finance.followups',
  'contracts.editor', 'team.members', 'finance.pix_charge', 'appointments.patient_confirmation',
  'finance.installments', 'patient.attachments', 'patient.clinical_notes',
];
const pro = [...standard, 'events', 'patient.relationship_indicators', 'signatures.govbr', 'finance.reports', 'crm.pipeline', 'clinical.application_map', 'crm.recovery', 'clinic.website', 'sales.quotes', 'whatsapp.automation'];

export const planEntitlements = { free, standard, pro } as const;

// `entitlements` são as funcionalidades efetivas (plano + exceções); `planFeatures` são sempre as do plano efetivo.
export function subscriptionFor(plan: keyof typeof planEntitlements, entitlements: readonly string[] = planEntitlements[plan]) {
  return {
    effectivePlan: plan,
    entitlements: [...entitlements].sort(),
    planFeatures: [...planEntitlements[plan]].sort(),
    subscription: plan === 'free' ? null : { planId: plan, status: 'active', startedAt: '2026-01-01T00:00:00Z', endedAt: null },
  };
}
