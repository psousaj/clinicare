-- A receber com vencimento (ADR 0021). Aditiva: nenhum saldo existente ganha data, então nada vira atraso.
-- A funcionalidade `finance.installments` é da 0054.
CREATE TABLE followup_installments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  followup_id uuid NOT NULL,
  position integer NOT NULL,
  due_on date NOT NULL,
  amount_cents integer NOT NULL,
  created_by_user_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT followup_installments_position_unique UNIQUE (tenant_id, followup_id, position),
  CONSTRAINT followup_installments_followup_fk FOREIGN KEY (tenant_id, followup_id) REFERENCES followups (tenant_id, id),
  CONSTRAINT followup_installments_creator_fk FOREIGN KEY (created_by_user_id, tenant_id)
    REFERENCES user_tenant_memberships (user_id, tenant_id),
  CONSTRAINT followup_installments_position_valid CHECK (position BETWEEN 1 AND 24),
  CONSTRAINT followup_installments_amount_positive CHECK (amount_cents > 0)
);
--> statement-breakpoint
CREATE INDEX followup_installments_due_idx ON followup_installments (tenant_id, due_on);
--> statement-breakpoint
-- O radar ganha "Parcela atrasada". Só amplia a regra: as linhas existentes continuam válidas.
ALTER TABLE recovery_actions DROP CONSTRAINT recovery_actions_reference_valid;
--> statement-breakpoint
ALTER TABLE recovery_actions ADD CONSTRAINT recovery_actions_reference_valid CHECK (
  (type = 'no_show_risk' AND appointment_id IS NOT NULL AND patient_id IS NOT NULL)
  OR (type = 'stale_quote' AND opportunity_id IS NOT NULL)
  OR (type = 'overdue_return' AND patient_id IS NOT NULL AND procedure_id IS NOT NULL)
  OR (type IN ('open_balance', 'overdue_installment') AND followup_id IS NOT NULL AND patient_id IS NOT NULL)
);
