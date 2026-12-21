-- Entitlements por funcionalidade: o plano define as funcionalidades (saas_plan_features) e cada
-- clínica pode receber exceções comerciais (clinic_entitlements). O catálogo de funcionalidades
-- é fixo e definido por migration; a matriz plano x funcionalidade passa a ser editável pelo painel.
CREATE TABLE saas_features (
  id text PRIMARY KEY,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT saas_features_id_not_empty CHECK (length(trim(id)) > 0),
  CONSTRAINT saas_features_name_not_empty CHECK (length(trim(name)) > 0)
);

CREATE TABLE saas_plan_features (
  plan_id text NOT NULL REFERENCES saas_plans(id),
  feature_id text NOT NULL REFERENCES saas_features(id),
  CONSTRAINT saas_plan_features_pk PRIMARY KEY (plan_id, feature_id)
);
CREATE INDEX saas_plan_features_feature_idx ON saas_plan_features (feature_id);

CREATE TABLE clinic_entitlements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  feature_id text NOT NULL REFERENCES saas_features(id),
  mode text NOT NULL,
  reason text NOT NULL,
  expires_at timestamptz,
  created_by_admin_id uuid NOT NULL REFERENCES platform_admins(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT clinic_entitlements_mode_valid CHECK (mode IN ('grant', 'revoke')),
  CONSTRAINT clinic_entitlements_reason_not_empty CHECK (length(trim(reason)) > 0),
  CONSTRAINT clinic_entitlements_tenant_feature_unique UNIQUE (tenant_id, feature_id)
);
CREATE INDEX clinic_entitlements_tenant_idx ON clinic_entitlements (tenant_id);

-- Catálogo: todos os ids que já existiam nas matrizes dos planos, mais a nova funcionalidade.
INSERT INTO saas_features (id, name, description) VALUES
  ('dashboard.upcoming_sessions', 'Próximas sessões no painel', 'Lista das próximas sessões agendadas na tela inicial.'),
  ('dashboard.recent_patients', 'Pacientes recentes no painel', 'Atalho para os pacientes atendidos recentemente na tela inicial.'),
  ('patients.crud', 'Cadastro de pacientes', 'Cadastrar, consultar e editar pacientes.'),
  ('attendances.single_sessions', 'Atendimentos avulsos', 'Registrar atendimentos de sessões avulsas.'),
  ('appointments.single_sessions', 'Agendamentos avulsos', 'Agendar sessões avulsas.'),
  ('catalog.single_procedures', 'Procedimentos avulsos', 'Cadastrar e usar procedimentos avulsos.'),
  ('anamnesis.in_clinic', 'Anamnese na clínica', 'Criar formulários de anamnese e preenchê-los dentro da clínica.'),
  ('finance.single_session_payments', 'Pagamentos de sessões avulsas', 'Registrar pagamentos de sessões avulsas.'),
  ('contracts.docx_import', 'Importação de contratos em DOCX', 'Importar e baixar o rascunho de contrato em DOCX.'),
  ('documents.historical_read', 'Consulta de documentos históricos', 'Consultar documentos já emitidos, mesmo sem o recurso que os gerou.'),
  ('settings.clinic_account', 'Configurações da clínica', 'Dados da clínica e da conta.'),
  ('dashboard.document_tasks', 'Pendências de documentos no painel', 'Pendências de assinatura e documentos na tela inicial.'),
  ('patient.session_photos', 'Fotos de sessão', 'Anexar fotos de antes e depois aos atendimentos.'),
  ('patient.custom_fields', 'Campos personalizados', 'Campos personalizados nos formulários de atendimento e procedimentos.'),
  ('followups', 'Acompanhamentos', 'Acompanhamentos de pacientes com sessões vinculadas.'),
  ('appointments.followup_sessions', 'Agendamentos de acompanhamento', 'Agendar sessões de um acompanhamento.'),
  ('catalog.combos', 'Combos', 'Criar e aplicar combos de procedimentos.'),
  ('catalog.clinical_plans', 'Planos clínicos', 'Criar e aplicar planos clínicos.'),
  ('anamnesis.public_links', 'Links públicos de anamnese', 'Enviar a anamnese ao paciente por link.'),
  ('contracts.generation', 'Geração de contratos', 'Configurar variáveis, publicar e gerar contratos.'),
  ('contracts.patient_signatures', 'Assinatura de contratos pelo paciente', 'Coletar assinaturas de contratos.'),
  ('finance.followups', 'Financeiro de acompanhamentos', 'Pagamentos e saldos de acompanhamentos.'),
  ('events', 'Eventos', 'Criar eventos e inscrever pacientes.'),
  ('patient.relationship_indicators', 'Indicadores de relacionamento', 'Indicadores de relacionamento por paciente.'),
  ('signatures.govbr', 'Assinatura Gov.br', 'Assinar documentos com a integração Gov.br.'),
  ('contracts.editor', 'Editor visual de contratos', 'Editar o contrato em DOCX diretamente no navegador, com painel de variáveis.')
ON CONFLICT (id) DO NOTHING;

-- Guarda: qualquer id usado nas matrizes e ausente do catálogo acima abortaria a migration em vez de se perder.
DO $$
DECLARE missing text;
BEGIN
  SELECT string_agg(DISTINCT capability, ', ') INTO missing
  FROM saas_plans, jsonb_array_elements_text(capabilities) AS capability
  WHERE capability NOT IN (SELECT id FROM saas_features);
  IF missing IS NOT NULL THEN
    RAISE EXCEPTION 'Funcionalidades sem catálogo em saas_plans.capabilities: %', missing;
  END IF;
END $$;

-- Preserva exatamente a matriz atual dos três planos.
INSERT INTO saas_plan_features (plan_id, feature_id)
SELECT DISTINCT p.id, capability
FROM saas_plans p, jsonb_array_elements_text(p.capabilities) AS capability;

-- Nova funcionalidade paga: editor visual de contratos em Standard e Pró.
INSERT INTO saas_plan_features (plan_id, feature_id) VALUES
  ('standard', 'contracts.editor'),
  ('pro', 'contracts.editor')
ON CONFLICT DO NOTHING;

-- Uma única fonte de verdade: a coluna jsonb deixa de existir.
ALTER TABLE saas_plans DROP COLUMN capabilities;

ALTER TABLE platform_admin_audit_log DROP CONSTRAINT platform_admin_audit_log_action_valid;
ALTER TABLE platform_admin_audit_log ADD CONSTRAINT platform_admin_audit_log_action_valid
  CHECK (action IN ('clinic.block', 'clinic.unblock', 'plan.catalog_update', 'clinic.create', 'clinic.password_reset', 'plan.features_update', 'clinic.entitlement_set', 'clinic.entitlement_remove'));
