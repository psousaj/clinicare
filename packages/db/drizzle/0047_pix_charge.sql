-- Cobrança por Pix (ADR 0012): a chave da clínica, cifrada, com o nome e a cidade que vão no BR Code. Aditiva.
CREATE TABLE clinic_pix_settings (
  tenant_id uuid PRIMARY KEY REFERENCES tenants(id),
  key_type text NOT NULL,
  key_ciphertext text NOT NULL,
  key_nonce text NOT NULL,
  key_key_version integer NOT NULL,
  merchant_name text NOT NULL,
  merchant_city text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT clinic_pix_settings_key_type_valid CHECK (key_type IN ('cpf', 'cnpj', 'email', 'phone', 'random')),
  CONSTRAINT clinic_pix_settings_merchant_name_not_empty CHECK (length(trim(merchant_name)) > 0),
  CONSTRAINT clinic_pix_settings_merchant_city_not_empty CHECK (length(trim(merchant_city)) > 0)
);

INSERT INTO saas_features (id, name, description) VALUES
  ('finance.pix_charge', 'Cobrança por Pix', 'Gerar o Pix copia e cola e o QR do saldo de um acompanhamento.')
ON CONFLICT (id) DO NOTHING;
INSERT INTO saas_plan_features (plan_id, feature_id) VALUES ('standard', 'finance.pix_charge'), ('pro', 'finance.pix_charge')
ON CONFLICT DO NOTHING;
