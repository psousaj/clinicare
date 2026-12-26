-- Orçamento online (ADR 0024). Aditiva: tabela nova, e as regras existentes só ganham o tipo `quote`.
-- A funcionalidade `sales.quotes` é da 0054.
CREATE TABLE quotes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  number integer NOT NULL,
  opportunity_id uuid NOT NULL,
  professional_user_id text NOT NULL,
  offer_kind text NOT NULL,
  offer_id uuid,
  plan_version_id uuid,
  offer_snapshot jsonb NOT NULL,
  subtotal_cents integer NOT NULL,
  discount_cents integer NOT NULL,
  total_cents integer NOT NULL,
  deposit_cents integer NOT NULL,
  payment_plan jsonb NOT NULL,
  valid_until date NOT NULL,
  status text NOT NULL DEFAULT 'draft',
  token_hash text,
  sent_at timestamptz,
  accepted_at timestamptz,
  cancelled_at timestamptz,
  followup_id uuid,
  message_ciphertext text,
  message_nonce text,
  message_key_version integer,
  consent_version text,
  acceptance_ciphertext text,
  acceptance_nonce text,
  acceptance_key_version integer,
  created_by_user_id text NOT NULL,
  discount_by_user_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT quotes_number_unique UNIQUE (tenant_id, number),
  CONSTRAINT quotes_token_unique UNIQUE (token_hash),
  CONSTRAINT quotes_followup_unique UNIQUE (tenant_id, followup_id),
  CONSTRAINT quotes_opportunity_fk FOREIGN KEY (tenant_id, opportunity_id) REFERENCES crm_opportunities (tenant_id, id),
  CONSTRAINT quotes_followup_fk FOREIGN KEY (tenant_id, followup_id) REFERENCES followups (tenant_id, id),
  CONSTRAINT quotes_professional_fk FOREIGN KEY (professional_user_id, tenant_id) REFERENCES user_tenant_memberships (user_id, tenant_id),
  CONSTRAINT quotes_creator_fk FOREIGN KEY (created_by_user_id, tenant_id) REFERENCES user_tenant_memberships (user_id, tenant_id),
  CONSTRAINT quotes_discount_author_fk FOREIGN KEY (discount_by_user_id, tenant_id) REFERENCES user_tenant_memberships (user_id, tenant_id),
  CONSTRAINT quotes_number_positive CHECK (number > 0),
  CONSTRAINT quotes_offer_valid CHECK (
    (offer_kind = 'combo' AND offer_id IS NOT NULL AND plan_version_id IS NULL)
    OR (offer_kind = 'plan' AND offer_id IS NOT NULL AND plan_version_id IS NOT NULL)
    OR (offer_kind = 'procedures' AND offer_id IS NULL AND plan_version_id IS NULL)
  ),
  CONSTRAINT quotes_amounts_valid CHECK (
    discount_cents >= 0 AND total_cents > 0 AND total_cents = subtotal_cents - discount_cents AND deposit_cents BETWEEN 0 AND total_cents
  ),
  CONSTRAINT quotes_status_valid CHECK (status IN ('draft', 'sent', 'accepted', 'opened', 'cancelled')),
  CONSTRAINT quotes_sent_has_link CHECK (status NOT IN ('sent', 'accepted', 'opened') OR (token_hash IS NOT NULL AND sent_at IS NOT NULL)),
  CONSTRAINT quotes_acceptance_valid CHECK (
    status NOT IN ('accepted', 'opened') OR (accepted_at IS NOT NULL AND consent_version IS NOT NULL AND acceptance_ciphertext IS NOT NULL)
  ),
  CONSTRAINT quotes_opened_has_followup CHECK ((status = 'opened') = (followup_id IS NOT NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX quotes_one_sent_per_opportunity ON quotes (tenant_id, opportunity_id) WHERE status = 'sent';
--> statement-breakpoint
CREATE INDEX quotes_opportunity_idx ON quotes (tenant_id, opportunity_id);
--> statement-breakpoint
ALTER TABLE followups DROP CONSTRAINT followups_offer_type_valid;
--> statement-breakpoint
ALTER TABLE followups ADD CONSTRAINT followups_offer_type_valid CHECK (offer_type IN ('procedure', 'combo', 'plan', 'event', 'quote'));
--> statement-breakpoint
ALTER TABLE followups DROP CONSTRAINT followups_offer_target_valid;
--> statement-breakpoint
ALTER TABLE followups ADD CONSTRAINT followups_offer_target_valid CHECK (
  (offer_type IN ('procedure', 'quote') AND combo_id IS NULL AND plan_id IS NULL AND plan_version_id IS NULL AND event_id IS NULL)
  OR (offer_type = 'combo' AND combo_id = offer_id AND plan_id IS NULL AND plan_version_id IS NULL AND event_id IS NULL)
  OR (offer_type = 'plan' AND plan_id = offer_id AND combo_id IS NULL AND plan_version_id IS NOT NULL AND event_id IS NULL)
  OR (offer_type = 'event' AND event_id = offer_id AND event_date IS NOT NULL AND combo_id IS NULL AND plan_id IS NULL AND plan_version_id IS NULL)
);
--> statement-breakpoint
ALTER TABLE followup_snapshots DROP CONSTRAINT followup_snapshots_kind_valid;
--> statement-breakpoint
ALTER TABLE followup_snapshots ADD CONSTRAINT followup_snapshots_kind_valid CHECK (kind IN ('combo', 'plan', 'event', 'quote'));
--> statement-breakpoint
ALTER TABLE clinic_message_templates DROP CONSTRAINT clinic_message_templates_kind_valid;
--> statement-breakpoint
ALTER TABLE clinic_message_templates ADD CONSTRAINT clinic_message_templates_kind_valid CHECK (kind IN ('confirmation', 'charge', 'return', 'recovery', 'quote'));
