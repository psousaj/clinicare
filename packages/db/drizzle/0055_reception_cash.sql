-- Recepção e caixa do dia (ADR 0019). Aditiva: nada é reescrito; o que já existe fica sem autor.
ALTER TABLE appointments
  ADD COLUMN arrived_at timestamptz,
  ADD COLUMN arrived_by_user_id text,
  ADD CONSTRAINT appointments_arrived_by_membership_fk FOREIGN KEY (arrived_by_user_id, tenant_id)
    REFERENCES user_tenant_memberships (user_id, tenant_id);
--> statement-breakpoint
ALTER TABLE payments
  ADD COLUMN recorded_by_user_id text,
  ADD COLUMN deleted_by_user_id text,
  ADD CONSTRAINT payments_recorded_by_membership_fk FOREIGN KEY (recorded_by_user_id, tenant_id)
    REFERENCES user_tenant_memberships (user_id, tenant_id),
  ADD CONSTRAINT payments_deleted_by_membership_fk FOREIGN KEY (deleted_by_user_id, tenant_id)
    REFERENCES user_tenant_memberships (user_id, tenant_id);
--> statement-breakpoint
ALTER TABLE payments DROP CONSTRAINT payments_method_valid;
--> statement-breakpoint
ALTER TABLE payments
  ADD CONSTRAINT payments_method_valid CHECK (method IN ('cash', 'pix', 'credit_card', 'debit_card')),
  ADD CONSTRAINT payments_debit_single_installment CHECK (method <> 'debit_card' OR installments = 1);
--> statement-breakpoint
-- Quem recebeu é fato do lançamento, como o valor: entra no que não muda (0008). `deleted_by_user_id` acompanha a
-- exclusão. O índice do caixa do dia, por instante de recebimento, já existe desde a 0049.
CREATE OR REPLACE FUNCTION prevent_payment_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.id IS DISTINCT FROM NEW.id
    OR OLD.tenant_id IS DISTINCT FROM NEW.tenant_id
    OR OLD.followup_id IS DISTINCT FROM NEW.followup_id
    OR OLD.amount_cents IS DISTINCT FROM NEW.amount_cents
    OR OLD.method IS DISTINCT FROM NEW.method
    OR OLD.installments IS DISTINCT FROM NEW.installments
    OR OLD.received_at IS DISTINCT FROM NEW.received_at
    OR OLD.notes_ciphertext IS DISTINCT FROM NEW.notes_ciphertext
    OR OLD.notes_nonce IS DISTINCT FROM NEW.notes_nonce
    OR OLD.notes_key_version IS DISTINCT FROM NEW.notes_key_version
    OR OLD.idempotency_key IS DISTINCT FROM NEW.idempotency_key
    OR OLD.created_at IS DISTINCT FROM NEW.created_at
    OR OLD.recorded_by_user_id IS DISTINCT FROM NEW.recorded_by_user_id
  THEN
    RAISE EXCEPTION 'Payment records are immutable; only deleted_at and deletion_reason may change.'
      USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;
