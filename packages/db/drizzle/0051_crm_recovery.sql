-- Radar de recuperação (ADR 0015). Aditiva. As listas são calculadas na leitura; só o que a equipe fez é gravado.
ALTER TABLE procedures ADD COLUMN return_interval_days integer;
ALTER TABLE procedures ADD CONSTRAINT procedures_return_interval_valid
  CHECK (return_interval_days IS NULL OR return_interval_days BETWEEN 1 AND 1095);

CREATE TABLE recovery_actions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  type text NOT NULL,
  -- Chave do item na lista (tipo e ids) e a ocorrência da situação em que se agiu: o horário do agendamento, a
  -- movimentação do orçamento ou o último atendimento. Uma ocorrência nova traz de volta o item recuperado.
  item_key text NOT NULL,
  cycle text NOT NULL,
  patient_id uuid,
  appointment_id uuid,
  opportunity_id uuid,
  followup_id uuid,
  procedure_id uuid,
  action text NOT NULL,
  value_cents integer,
  actor_user_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  undone_at timestamptz,
  undone_by_user_id text,
  CONSTRAINT recovery_actions_action_valid CHECK (action IN ('contacted', 'recovered', 'dismissed')),
  CONSTRAINT recovery_actions_value_valid CHECK (
    (action = 'recovered' AND value_cents IS NOT NULL AND value_cents > 0) OR (action <> 'recovered' AND value_cents IS NULL)
  ),
  CONSTRAINT recovery_actions_reference_valid CHECK (
    (type = 'no_show_risk' AND appointment_id IS NOT NULL AND patient_id IS NOT NULL)
    OR (type = 'stale_quote' AND opportunity_id IS NOT NULL)
    OR (type = 'overdue_return' AND patient_id IS NOT NULL AND procedure_id IS NOT NULL)
    OR (type = 'open_balance' AND followup_id IS NOT NULL AND patient_id IS NOT NULL)
  ),
  CONSTRAINT recovery_actions_undo_valid CHECK ((undone_at IS NULL) = (undone_by_user_id IS NULL)),
  CONSTRAINT recovery_actions_patient_fk FOREIGN KEY (tenant_id, patient_id) REFERENCES patients (tenant_id, id),
  CONSTRAINT recovery_actions_appointment_fk FOREIGN KEY (tenant_id, appointment_id) REFERENCES appointments (tenant_id, id),
  CONSTRAINT recovery_actions_opportunity_fk FOREIGN KEY (tenant_id, opportunity_id) REFERENCES crm_opportunities (tenant_id, id),
  CONSTRAINT recovery_actions_followup_fk FOREIGN KEY (tenant_id, followup_id) REFERENCES followups (tenant_id, id),
  CONSTRAINT recovery_actions_procedure_fk FOREIGN KEY (tenant_id, procedure_id) REFERENCES procedures (tenant_id, id),
  CONSTRAINT recovery_actions_actor_fk FOREIGN KEY (actor_user_id, tenant_id)
    REFERENCES user_tenant_memberships (user_id, tenant_id),
  CONSTRAINT recovery_actions_undoer_fk FOREIGN KEY (undone_by_user_id, tenant_id)
    REFERENCES user_tenant_memberships (user_id, tenant_id)
);
-- A mesma ocorrência não é recuperada duas vezes.
CREATE UNIQUE INDEX recovery_actions_recovered_once ON recovery_actions (tenant_id, item_key, cycle)
  WHERE action = 'recovered' AND undone_at IS NULL;
CREATE INDEX recovery_actions_item_idx ON recovery_actions (tenant_id, item_key, created_at) WHERE undone_at IS NULL;
CREATE INDEX recovery_actions_month_idx ON recovery_actions (tenant_id, created_at) WHERE action = 'recovered' AND undone_at IS NULL;
CREATE INDEX recovery_actions_patient_idx ON recovery_actions (tenant_id, patient_id) WHERE patient_id IS NOT NULL;

INSERT INTO saas_features (id, name, description) VALUES
  ('crm.recovery', 'Radar de recuperação', 'Listas de risco de falta, orçamento parado, retorno vencido e saldo em aberto.')
ON CONFLICT (id) DO NOTHING;
INSERT INTO saas_plan_features (plan_id, feature_id) VALUES ('pro', 'crm.recovery')
ON CONFLICT DO NOTHING;
