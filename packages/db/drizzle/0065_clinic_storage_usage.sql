-- Arquivos e espaço de cada clínica no bucket, medidos pela API e lidos pelo painel (ADR 0009). Número derivado, sem
-- nome nem chave: some junto com a clínica.
CREATE TABLE clinic_storage_usage (
  tenant_id uuid PRIMARY KEY,
  files integer NOT NULL,
  bytes bigint NOT NULL,
  measured_at timestamptz NOT NULL,
  CONSTRAINT clinic_storage_usage_tenant_fk FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
  CONSTRAINT clinic_storage_usage_files_valid CHECK (files >= 0),
  CONSTRAINT clinic_storage_usage_bytes_valid CHECK (bytes >= 0)
);
