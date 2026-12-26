-- Anexos e exames do paciente. Aditiva. A funcionalidade `patient.attachments` é da 0054.
-- O arquivo fica no storage; título, nome original e motivo da exclusão são cifrados pela aplicação.
CREATE TABLE patient_attachments (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  patient_id uuid NOT NULL,
  attendance_id uuid,
  category text NOT NULL,
  document_date date,
  object_key text NOT NULL,
  content_type text NOT NULL,
  content_size integer NOT NULL,
  content_hash text NOT NULL,
  title_ciphertext text NOT NULL,
  title_nonce text NOT NULL,
  title_key_version integer NOT NULL,
  original_name_ciphertext text,
  original_name_nonce text,
  original_name_key_version integer,
  uploaded_by_user_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  deleted_by_user_id text,
  delete_reason_ciphertext text,
  delete_reason_nonce text,
  delete_reason_key_version integer,
  CONSTRAINT patient_attachments_object_key_unique UNIQUE (object_key),
  CONSTRAINT patient_attachments_patient_fk FOREIGN KEY (tenant_id, patient_id) REFERENCES patients (tenant_id, id),
  CONSTRAINT patient_attachments_attendance_fk FOREIGN KEY (tenant_id, attendance_id) REFERENCES attendances (tenant_id, id),
  CONSTRAINT patient_attachments_uploader_fk FOREIGN KEY (uploaded_by_user_id, tenant_id)
    REFERENCES user_tenant_memberships (user_id, tenant_id),
  CONSTRAINT patient_attachments_deleter_fk FOREIGN KEY (deleted_by_user_id, tenant_id)
    REFERENCES user_tenant_memberships (user_id, tenant_id),
  CONSTRAINT patient_attachments_category_valid CHECK (category IN ('exam', 'document', 'prescription', 'other')),
  CONSTRAINT patient_attachments_content_type_valid CHECK (content_type IN ('application/pdf', 'image/jpeg', 'image/png', 'image/webp')),
  CONSTRAINT patient_attachments_size_valid CHECK (content_size BETWEEN 1 AND 20000000),
  CONSTRAINT patient_attachments_object_key_opaque CHECK (object_key !~ '[/:]'),
  CONSTRAINT patient_attachments_original_name_protected CHECK (
    (original_name_ciphertext IS NULL AND original_name_nonce IS NULL AND original_name_key_version IS NULL)
    OR (original_name_ciphertext IS NOT NULL AND original_name_nonce IS NOT NULL AND original_name_key_version IS NOT NULL)
  ),
  CONSTRAINT patient_attachments_deletion_valid CHECK (
    (deleted_at IS NULL AND deleted_by_user_id IS NULL AND delete_reason_ciphertext IS NULL AND delete_reason_nonce IS NULL AND delete_reason_key_version IS NULL)
    OR (deleted_at IS NOT NULL AND deleted_by_user_id IS NOT NULL AND delete_reason_ciphertext IS NOT NULL AND delete_reason_nonce IS NOT NULL AND delete_reason_key_version IS NOT NULL)
  )
);
CREATE INDEX patient_attachments_patient_idx ON patient_attachments (tenant_id, patient_id, created_at);
