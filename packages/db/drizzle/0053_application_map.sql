-- Mapa de aplicações em 2D (ADR 0017). Aditiva.
-- Versão do mapa do atendimento: sobe a cada gravação, inclusive a que esvazia o mapa, para uma aba antiga não
-- sobrescrever a outra.
ALTER TABLE attendances ADD COLUMN application_map_version integer NOT NULL DEFAULT 0;

-- Um ponto por linha. Vista, posição, produto, quantidade, unidade, lote e observação são dado clínico e ficam
-- juntos num único valor cifrado. O id vem do navegador e é único em todo o banco.
CREATE TABLE attendance_applications (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  attendance_id uuid NOT NULL,
  position integer NOT NULL,
  content_ciphertext text NOT NULL,
  content_nonce text NOT NULL,
  content_key_version integer NOT NULL,
  created_by_user_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT attendance_applications_position_valid CHECK (position BETWEEN 0 AND 199),
  -- Só conferida no fim da transação, para reordenar.
  CONSTRAINT attendance_applications_position_unique UNIQUE (tenant_id, attendance_id, position) DEFERRABLE INITIALLY DEFERRED,
  CONSTRAINT attendance_applications_attendance_fk FOREIGN KEY (tenant_id, attendance_id) REFERENCES attendances (tenant_id, id),
  CONSTRAINT attendance_applications_author_fk FOREIGN KEY (created_by_user_id, tenant_id)
    REFERENCES user_tenant_memberships (user_id, tenant_id)
);

-- Lista de produtos da clínica, para escolher rápido. Não é estoque, e o ponto congela o nome.
-- `name_key` é o nome sem acento, caixa e espaços, calculado pela aplicação.
CREATE TABLE application_products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  name text NOT NULL,
  name_key text NOT NULL,
  unit text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT application_products_name_unique UNIQUE (tenant_id, name_key),
  CONSTRAINT application_products_name_not_empty CHECK (length(trim(name)) >= 1 AND length(name_key) >= 1),
  CONSTRAINT application_products_unit_valid CHECK (unit IN ('U', 'ml', 'mg', 'ampoule'))
);

INSERT INTO saas_features (id, name, description) VALUES
  ('clinical.application_map', 'Mapa de aplicações', 'Onde foi aplicado, qual produto e quanto, em desenhos do rosto e do corpo no atendimento.')
ON CONFLICT (id) DO NOTHING;
INSERT INTO saas_plan_features (plan_id, feature_id) VALUES ('pro', 'clinical.application_map')
ON CONFLICT DO NOTHING;
