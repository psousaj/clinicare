-- Link de assinatura do contrato pelo WhatsApp da clínica (ADR 0029). Aditiva: a versão anterior roda sobre ela.
-- `auto_contract_since` é quando o envio automático foi ligado: o que já esperava assinatura antes não é enviado.
-- `sending_until` é a vez de enviar da clínica: enquanto vale, só quem a pegou fala com o número.
ALTER TABLE clinic_whatsapp ADD COLUMN auto_contract boolean NOT NULL DEFAULT false;
ALTER TABLE clinic_whatsapp ADD COLUMN auto_contract_since timestamptz;
ALTER TABLE clinic_whatsapp ADD COLUMN sending_until timestamptz;

-- Uma linha por contrato aplicado (um documento gerado; o regerado é outro contrato), gravada antes do envio.
-- Sem telefone, nome, link nem texto. `sent_at` é o último envio que deu certo.
CREATE TABLE whatsapp_contract_deliveries (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  followup_contract_id uuid NOT NULL,
  status text NOT NULL,
  error_code text,
  sent_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT whatsapp_contract_deliveries_contract_unique UNIQUE (tenant_id, followup_contract_id),
  CONSTRAINT whatsapp_contract_deliveries_contract_fk FOREIGN KEY (tenant_id, followup_contract_id) REFERENCES followup_contracts (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT whatsapp_contract_deliveries_status_valid CHECK (status IN ('sending', 'sent', 'failed')),
  CONSTRAINT whatsapp_contract_deliveries_error_code_valid CHECK (error_code IS NULL OR error_code ~ '^[a-z_]{1,40}$')
);

ALTER TABLE clinic_message_templates DROP CONSTRAINT clinic_message_templates_kind_valid;
ALTER TABLE clinic_message_templates ADD CONSTRAINT clinic_message_templates_kind_valid CHECK (kind IN ('confirmation', 'charge', 'return', 'recovery', 'quote', 'contract'));
