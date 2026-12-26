-- WhatsApp automático por clínica (ADR 0028). Aditiva.
-- A instância da clínica no WuzAPI. O token é o segredo da sessão e fica cifrado. `connected_at` é a primeira vez
-- que a sessão foi vista logada; `dropped_at`, desde quando foi vista fora depois disso.
CREATE TABLE clinic_whatsapp (
  tenant_id uuid PRIMARY KEY,
  instance_id text NOT NULL,
  token_ciphertext text NOT NULL,
  token_nonce text NOT NULL,
  token_key_version integer NOT NULL,
  auto_confirm boolean NOT NULL DEFAULT true,
  connected_at timestamptz,
  dropped_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT clinic_whatsapp_tenant_fk FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
);

-- Um envio automático por agendamento e horário: a linha é gravada antes do envio, para nunca enviar duas vezes.
-- Sem telefone, nome nem texto. Cai junto com o agendamento, para a 2.2 ainda apagar pacientes depois de um rollback.
CREATE TABLE whatsapp_deliveries (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  appointment_id uuid NOT NULL,
  starts_at timestamptz NOT NULL,
  status text NOT NULL,
  error_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT whatsapp_deliveries_appointment_start_unique UNIQUE (tenant_id, appointment_id, starts_at),
  CONSTRAINT whatsapp_deliveries_appointment_fk FOREIGN KEY (tenant_id, appointment_id) REFERENCES appointments (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT whatsapp_deliveries_status_valid CHECK (status IN ('sending', 'sent', 'failed')),
  CONSTRAINT whatsapp_deliveries_error_code_valid CHECK (error_code IS NULL OR error_code ~ '^[a-z_]{1,40}$')
);

INSERT INTO saas_features (id, name, description) VALUES
  ('whatsapp.automation', 'WhatsApp automático', 'A clínica conecta o número dela e os pacientes recebem a confirmação automaticamente.')
ON CONFLICT (id) DO NOTHING;
INSERT INTO saas_plan_features (plan_id, feature_id) VALUES ('pro', 'whatsapp.automation')
ON CONFLICT DO NOTHING;
