-- Pagamento feito ao confirmar o atendimento fica ligado ao agendamento. Aditiva: o que já existe fica sem vínculo.
ALTER TABLE payments
  ADD COLUMN appointment_id uuid,
  ADD CONSTRAINT payments_tenant_appointment_fk FOREIGN KEY (tenant_id, appointment_id)
    REFERENCES appointments (tenant_id, id);
--> statement-breakpoint
CREATE INDEX payments_appointment_idx ON payments (tenant_id, appointment_id) WHERE appointment_id IS NOT NULL;
--> statement-breakpoint
-- O vínculo é fato do lançamento, como o valor: entra no que não muda (0055).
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
    OR OLD.appointment_id IS DISTINCT FROM NEW.appointment_id
  THEN
    RAISE EXCEPTION 'Payment records are immutable; only deleted_at and deletion_reason may change.'
      USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;
