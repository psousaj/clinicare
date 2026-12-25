-- Encerramento de clínica (ADR 0027). O registro sobrevive à clínica apagada: por isso `tenant_id` não tem FK para
-- `tenants`, e o nome é guardado aqui.
CREATE TABLE clinic_closures (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  clinic_name text NOT NULL,
  request_reference text NOT NULL,
  closed_at timestamptz NOT NULL DEFAULT now(),
  closed_by_admin_id uuid NOT NULL REFERENCES platform_admins(id),
  erase_after timestamptz NOT NULL,
  exported_at timestamptz,
  exported_by_admin_id uuid REFERENCES platform_admins(id),
  export_manifest_hash text,
  export_counts jsonb,
  export_missing_files jsonb,
  delivered_at timestamptz,
  delivery_reference text,
  delivered_by_admin_id uuid REFERENCES platform_admins(id),
  reopened_at timestamptz,
  reopened_by_admin_id uuid REFERENCES platform_admins(id),
  erase_started_at timestamptz,
  erased_by_admin_id uuid REFERENCES platform_admins(id),
  erased_at timestamptz,
  erased_counts jsonb,
  CONSTRAINT clinic_closures_delivery_after_export CHECK (delivered_at IS NULL OR exported_at IS NOT NULL),
  CONSTRAINT clinic_closures_erased_after_start CHECK (erased_at IS NULL OR erase_started_at IS NOT NULL),
  CONSTRAINT clinic_closures_erasing_not_reopened CHECK (erase_started_at IS NULL OR reopened_at IS NULL)
);
--> statement-breakpoint
-- Um encerramento em aberto por clínica; os reabertos ficam como histórico.
CREATE UNIQUE INDEX clinic_closures_open_unique ON clinic_closures (tenant_id) WHERE reopened_at IS NULL;
--> statement-breakpoint
-- As observações da anamnese só podem ser removidas junto com a clínica inteira, na transação que a nomeia.
CREATE OR REPLACE FUNCTION prevent_applied_anamnesis_note_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('app.purging_clinic', true) = OLD.tenant_id::text THEN RETURN OLD; END IF;
  RAISE EXCEPTION 'Clinical notes are append-only' USING ERRCODE = '55000';
END;
$$;
--> statement-breakpoint
-- Chaves estrangeiras sem índice: sem eles, apagar uma clínica de 5 mil pacientes varre a tabela filha a cada linha
-- apagada da mãe (medido: de 453 s para poucos segundos).
CREATE INDEX applied_anamneses_patient_followup_fk_idx ON applied_anamneses (tenant_id, patient_id, followup_id);
--> statement-breakpoint
CREATE INDEX appointments_patient_fk_idx ON appointments (tenant_id, patient_id);
--> statement-breakpoint
CREATE INDEX appointment_items_appointment_fk_idx ON appointment_items (tenant_id, appointment_id);
--> statement-breakpoint
CREATE INDEX appointment_items_followup_fk_idx ON appointment_items (tenant_id, followup_id) WHERE followup_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX appointment_confirmations_appointment_fk_idx ON appointment_confirmations (tenant_id, appointment_id);
--> statement-breakpoint
CREATE INDEX attendances_appointment_fk_idx ON attendances (tenant_id, appointment_id) WHERE appointment_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX clinical_notes_attendance_fk_idx ON clinical_notes (tenant_id, attendance_id) WHERE attendance_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX patient_attachments_attendance_fk_idx ON patient_attachments (tenant_id, attendance_id) WHERE attendance_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX followup_contracts_followup_fk_idx ON followup_contracts (tenant_id, followup_id);
--> statement-breakpoint
CREATE INDEX applied_documents_followup_contract_fk_idx ON applied_documents (tenant_id, followup_contract_id);
--> statement-breakpoint
CREATE INDEX pdf_upload_intents_followup_contract_fk_idx ON pdf_upload_intents (tenant_id, followup_contract_id);
--> statement-breakpoint
CREATE INDEX recovery_actions_appointment_fk_idx ON recovery_actions (tenant_id, appointment_id) WHERE appointment_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX recovery_actions_followup_fk_idx ON recovery_actions (tenant_id, followup_id) WHERE followup_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX recovery_actions_opportunity_fk_idx ON recovery_actions (tenant_id, opportunity_id) WHERE opportunity_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX signature_events_revision_fk_idx ON signature_events (tenant_id, revision_id) WHERE revision_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX signature_evidence_document_fk_idx ON signature_evidence (tenant_id, document_id);
--> statement-breakpoint
CREATE INDEX signature_evidence_document_revision_fk_idx ON signature_evidence (tenant_id, document_revision_id) WHERE document_revision_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX signature_evidence_operation_fk_idx ON signature_evidence (tenant_id, operation_id) WHERE operation_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX signature_evidence_external_attempt_fk_idx ON signature_evidence (tenant_id, external_attempt_id) WHERE external_attempt_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX signature_external_attempts_document_base_revision_fk_idx ON signature_external_attempts (tenant_id, document_id, base_revision_id);
--> statement-breakpoint
CREATE INDEX signature_external_receipts_promoted_revision_fk_idx ON signature_external_receipts (tenant_id, promoted_revision_id) WHERE promoted_revision_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX signature_preview_candidates_document_base_revision_fk_idx ON signature_preview_candidates (tenant_id, document_id, base_revision_id);
--> statement-breakpoint
CREATE INDEX signature_revisions_document_revision_fk_idx ON signature_revisions (tenant_id, document_revision_id) WHERE document_revision_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX signature_revisions_operation_fk_idx ON signature_revisions (tenant_id, operation_id) WHERE operation_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX signature_revisions_external_receipt_fk_idx ON signature_revisions (tenant_id, external_receipt_id) WHERE external_receipt_id IS NOT NULL;
--> statement-breakpoint
-- Endereço já publicado continua reservado depois que a clínica é apagada, sem dono (ADR 0016).
ALTER TABLE clinic_site_slugs
  ALTER COLUMN tenant_id DROP NOT NULL,
  ADD CONSTRAINT clinic_site_slugs_ownerless_published CHECK (tenant_id IS NOT NULL OR published_at IS NOT NULL);
