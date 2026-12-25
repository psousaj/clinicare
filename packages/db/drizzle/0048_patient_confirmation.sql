-- Mensagens prontas e confirmação pelo paciente (ADR 0012). Aditiva.
-- Só o texto que a clínica mudou é guardado; o padrão fica no código.
CREATE TABLE clinic_message_templates (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  kind text NOT NULL,
  body text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT clinic_message_templates_pk PRIMARY KEY (tenant_id, kind),
  CONSTRAINT clinic_message_templates_kind_valid CHECK (kind IN ('confirmation', 'charge', 'return', 'recovery')),
  CONSTRAINT clinic_message_templates_body_valid CHECK (length(trim(body)) > 0 AND char_length(body) <= 1000)
);

-- Link de confirmação de um horário. Só o hash do token é guardado. `expires_at` é o início do atendimento para o
-- qual o link foi gerado: se o horário mudar, a linha deixa de valer. Remarcar, cancelar ou faltar a revoga.
CREATE TABLE appointment_confirmations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  appointment_id uuid NOT NULL,
  token_hash text NOT NULL,
  expires_at timestamptz NOT NULL,
  confirmed_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT appointment_confirmations_token_unique UNIQUE (token_hash),
  CONSTRAINT appointment_confirmations_appointment_fk FOREIGN KEY (tenant_id, appointment_id)
    REFERENCES appointments (tenant_id, id)
);
CREATE UNIQUE INDEX appointment_confirmations_active_unique ON appointment_confirmations (tenant_id, appointment_id)
  WHERE revoked_at IS NULL;

INSERT INTO saas_features (id, name, description) VALUES
  ('appointments.patient_confirmation', 'Confirmação pelo paciente', 'Link para o paciente confirmar a presença na véspera e mensagens de WhatsApp personalizadas.')
ON CONFLICT (id) DO NOTHING;
INSERT INTO saas_plan_features (plan_id, feature_id) VALUES ('standard', 'appointments.patient_confirmation'), ('pro', 'appointments.patient_confirmation')
ON CONFLICT DO NOTHING;
