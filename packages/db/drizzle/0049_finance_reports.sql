-- Financeiro e repasse por profissional (ADR 0013). Aditiva.
-- Despesa da clínica. A descrição e o motivo da exclusão são texto livre, que costuma citar pessoas
-- (salário, reembolso, prestador), então ficam cifrados. A categoria vem de uma lista fechada.
CREATE TABLE clinic_expenses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  description_ciphertext text NOT NULL,
  description_nonce text NOT NULL,
  description_key_version integer NOT NULL,
  category text NOT NULL,
  amount_cents integer NOT NULL,
  due_on date NOT NULL,
  paid_on date,
  created_by_user_id text NOT NULL,
  deleted_at timestamptz,
  deletion_reason_ciphertext text,
  deletion_reason_nonce text,
  deletion_reason_key_version integer,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT clinic_expenses_category_valid
    CHECK (category IN ('rent', 'supplies', 'staff', 'equipment', 'marketing', 'taxes', 'services', 'other')),
  CONSTRAINT clinic_expenses_amount_positive CHECK (amount_cents > 0),
  CONSTRAINT clinic_expenses_deletion_valid CHECK (
    (deleted_at IS NULL AND deletion_reason_ciphertext IS NULL AND deletion_reason_nonce IS NULL AND deletion_reason_key_version IS NULL)
    OR (deleted_at IS NOT NULL AND deletion_reason_ciphertext IS NOT NULL AND deletion_reason_nonce IS NOT NULL AND deletion_reason_key_version IS NOT NULL)
  ),
  CONSTRAINT clinic_expenses_creator_fk FOREIGN KEY (created_by_user_id, tenant_id)
    REFERENCES user_tenant_memberships (user_id, tenant_id)
);
CREATE INDEX clinic_expenses_due_idx ON clinic_expenses (tenant_id, due_on) WHERE deleted_at IS NULL;
CREATE INDEX clinic_expenses_open_idx ON clinic_expenses (tenant_id, due_on) WHERE deleted_at IS NULL AND paid_on IS NULL;
CREATE INDEX clinic_expenses_paid_idx ON clinic_expenses (tenant_id, paid_on) WHERE deleted_at IS NULL AND paid_on IS NOT NULL;

-- Percentual de repasse da pessoa, em pontos-base, a partir de uma data.
CREATE TABLE professional_commissions (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  user_id text NOT NULL,
  basis_points integer NOT NULL,
  starts_on date NOT NULL,
  created_by_user_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT professional_commissions_pk PRIMARY KEY (tenant_id, user_id, starts_on),
  CONSTRAINT professional_commissions_basis_points_valid CHECK (basis_points BETWEEN 0 AND 10000),
  CONSTRAINT professional_commissions_member_fk FOREIGN KEY (user_id, tenant_id)
    REFERENCES user_tenant_memberships (user_id, tenant_id),
  CONSTRAINT professional_commissions_creator_fk FOREIGN KEY (created_by_user_id, tenant_id)
    REFERENCES user_tenant_memberships (user_id, tenant_id)
);

-- Leituras por período do relatório e do repasse.
CREATE INDEX payments_tenant_received_idx ON payments (tenant_id, received_at) WHERE deleted_at IS NULL;
CREATE INDEX attendances_tenant_performed_idx ON attendances (tenant_id, performed_at) WHERE status = 'performed';
CREATE INDEX attendances_tenant_followup_idx ON attendances (tenant_id, followup_id) WHERE followup_id IS NOT NULL;

INSERT INTO saas_features (id, name, description) VALUES
  ('finance.reports', 'Financeiro completo e repasse', 'Despesas, relatório mensal e repasse por profissional.')
ON CONFLICT (id) DO NOTHING;
INSERT INTO saas_plan_features (plan_id, feature_id) VALUES ('pro', 'finance.reports')
ON CONFLICT DO NOTHING;
