-- Evolução clínica e problemas do paciente (ADR 0022). Aditiva. A funcionalidade `patient.clinical_notes` é da 0054.
-- Texto e motivo da anulação são cifrados pela aplicação. A evolução não é editada: a retificação é outra linha.
CREATE TABLE clinical_notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  patient_id uuid NOT NULL,
  attendance_id uuid,
  replaces_id uuid,
  content_ciphertext text NOT NULL,
  content_nonce text NOT NULL,
  content_key_version integer NOT NULL,
  occurred_at timestamptz NOT NULL,
  author_user_id text NOT NULL,
  voided_at timestamptz,
  voided_by_user_id text,
  void_reason_ciphertext text,
  void_reason_nonce text,
  void_reason_key_version integer,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT clinical_notes_tenant_patient_id_unique UNIQUE (tenant_id, patient_id, id),
  CONSTRAINT clinical_notes_patient_fk FOREIGN KEY (tenant_id, patient_id) REFERENCES patients (tenant_id, id),
  CONSTRAINT clinical_notes_attendance_fk FOREIGN KEY (tenant_id, attendance_id) REFERENCES attendances (tenant_id, id),
  -- A retificada é sempre do mesmo paciente.
  CONSTRAINT clinical_notes_replaces_fk FOREIGN KEY (tenant_id, patient_id, replaces_id)
    REFERENCES clinical_notes (tenant_id, patient_id, id),
  CONSTRAINT clinical_notes_author_fk FOREIGN KEY (author_user_id, tenant_id)
    REFERENCES user_tenant_memberships (user_id, tenant_id),
  CONSTRAINT clinical_notes_voider_fk FOREIGN KEY (voided_by_user_id, tenant_id)
    REFERENCES user_tenant_memberships (user_id, tenant_id),
  CONSTRAINT clinical_notes_replaces_other CHECK (replaces_id IS NULL OR replaces_id <> id),
  CONSTRAINT clinical_notes_void_valid CHECK (
    (voided_at IS NULL AND voided_by_user_id IS NULL AND void_reason_ciphertext IS NULL AND void_reason_nonce IS NULL AND void_reason_key_version IS NULL)
    OR (voided_at IS NOT NULL AND voided_by_user_id IS NOT NULL AND void_reason_ciphertext IS NOT NULL AND void_reason_nonce IS NOT NULL AND void_reason_key_version IS NOT NULL)
  )
);
-- Uma evolução tem no máximo uma retificação.
CREATE UNIQUE INDEX clinical_notes_replaces_unique ON clinical_notes (tenant_id, replaces_id) WHERE replaces_id IS NOT NULL;
CREATE INDEX clinical_notes_patient_idx ON clinical_notes (tenant_id, patient_id, occurred_at);

-- Problemas, alergias, medicamentos e observações: criados e resolvidos, sem edição.
CREATE TABLE patient_problems (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  patient_id uuid NOT NULL,
  kind text NOT NULL,
  content_ciphertext text NOT NULL,
  content_nonce text NOT NULL,
  content_key_version integer NOT NULL,
  created_by_user_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  resolved_by_user_id text,
  CONSTRAINT patient_problems_patient_fk FOREIGN KEY (tenant_id, patient_id) REFERENCES patients (tenant_id, id),
  CONSTRAINT patient_problems_author_fk FOREIGN KEY (created_by_user_id, tenant_id)
    REFERENCES user_tenant_memberships (user_id, tenant_id),
  CONSTRAINT patient_problems_resolver_fk FOREIGN KEY (resolved_by_user_id, tenant_id)
    REFERENCES user_tenant_memberships (user_id, tenant_id),
  CONSTRAINT patient_problems_kind_valid CHECK (kind IN ('problem', 'allergy', 'medication', 'observation')),
  CONSTRAINT patient_problems_resolution_valid CHECK ((resolved_at IS NULL) = (resolved_by_user_id IS NULL))
);
CREATE INDEX patient_problems_patient_idx ON patient_problems (tenant_id, patient_id, created_at);
