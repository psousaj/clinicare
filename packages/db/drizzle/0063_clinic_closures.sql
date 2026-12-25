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
-- Endereço já publicado continua reservado depois que a clínica é apagada, sem dono (ADR 0016).
ALTER TABLE clinic_site_slugs
  ALTER COLUMN tenant_id DROP NOT NULL,
  ADD CONSTRAINT clinic_site_slugs_ownerless_published CHECK (tenant_id IS NOT NULL OR published_at IS NOT NULL);
