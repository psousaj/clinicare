-- CRM em Kanban (ADR 0014). Aditiva.
-- O nome fica aberto, como o do paciente. Telefone e texto livre sobre a pessoa (interesse, observação e observação
-- da perda) ficam cifrados. A posição só ordena os cartões de uma etapa: pode ter buracos.
CREATE TABLE crm_opportunities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  patient_id uuid,
  name text NOT NULL,
  phone_ciphertext text,
  phone_nonce text,
  phone_key_version integer,
  origin text NOT NULL,
  interest_ciphertext text,
  interest_nonce text,
  interest_key_version integer,
  procedure_id uuid,
  value_cents integer,
  notes_ciphertext text,
  notes_nonce text,
  notes_key_version integer,
  stage text NOT NULL DEFAULT 'new',
  position integer NOT NULL,
  lost_reason text,
  lost_note_ciphertext text,
  lost_note_nonce text,
  lost_note_key_version integer,
  -- Criação ou última mudança de etapa. Reordenar e editar não contam.
  last_moved_at timestamptz NOT NULL DEFAULT now(),
  -- Nulo quando a oportunidade vem do site.
  created_by_user_id text,
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT crm_opportunities_tenant_id_unique UNIQUE (tenant_id, id),
  CONSTRAINT crm_opportunities_name_not_empty CHECK (length(trim(name)) >= 2),
  CONSTRAINT crm_opportunities_origin_valid CHECK (origin IN ('manual', 'site', 'whatsapp', 'instagram', 'referral', 'other')),
  CONSTRAINT crm_opportunities_stage_valid CHECK (stage IN ('new', 'contacted', 'evaluation_scheduled', 'quote', 'won', 'lost')),
  CONSTRAINT crm_opportunities_value_nonnegative CHECK (value_cents IS NULL OR value_cents >= 0),
  CONSTRAINT crm_opportunities_lost_reason_valid
    CHECK (lost_reason IN ('price', 'no_response', 'competitor', 'not_interested', 'timing', 'other')),
  CONSTRAINT crm_opportunities_lost_state_valid CHECK (
    (stage = 'lost' AND lost_reason IS NOT NULL) OR (stage <> 'lost' AND lost_reason IS NULL AND lost_note_ciphertext IS NULL)
  ),
  CONSTRAINT crm_opportunities_protected_values CHECK (
    (phone_ciphertext IS NULL) = (phone_nonce IS NULL) AND (phone_ciphertext IS NULL) = (phone_key_version IS NULL)
    AND (interest_ciphertext IS NULL) = (interest_nonce IS NULL) AND (interest_ciphertext IS NULL) = (interest_key_version IS NULL)
    AND (notes_ciphertext IS NULL) = (notes_nonce IS NULL) AND (notes_ciphertext IS NULL) = (notes_key_version IS NULL)
    AND (lost_note_ciphertext IS NULL) = (lost_note_nonce IS NULL) AND (lost_note_ciphertext IS NULL) = (lost_note_key_version IS NULL)
  ),
  CONSTRAINT crm_opportunities_patient_fk FOREIGN KEY (tenant_id, patient_id) REFERENCES patients (tenant_id, id),
  CONSTRAINT crm_opportunities_procedure_fk FOREIGN KEY (tenant_id, procedure_id) REFERENCES procedures (tenant_id, id),
  CONSTRAINT crm_opportunities_creator_fk FOREIGN KEY (created_by_user_id, tenant_id)
    REFERENCES user_tenant_memberships (user_id, tenant_id)
);
-- Colunas do quadro, na ordem.
CREATE INDEX crm_opportunities_board_idx ON crm_opportunities (tenant_id, stage, position) WHERE deleted_at IS NULL;
-- Janela das colunas encerradas e "orçamento sem movimento há 3 dias" do radar.
CREATE INDEX crm_opportunities_movement_idx ON crm_opportunities (tenant_id, stage, last_moved_at) WHERE deleted_at IS NULL;
CREATE INDEX crm_opportunities_patient_idx ON crm_opportunities (tenant_id, patient_id) WHERE patient_id IS NOT NULL;

CREATE TABLE crm_opportunity_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  opportunity_id uuid NOT NULL,
  type text NOT NULL,
  from_stage text,
  to_stage text,
  actor_user_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT crm_opportunity_events_shape_valid CHECK (
    (type = 'created' AND from_stage IS NULL AND to_stage IS NOT NULL)
    OR (type = 'stage_changed' AND from_stage IS NOT NULL AND to_stage IS NOT NULL)
    OR (type = 'converted' AND from_stage IS NULL AND to_stage IS NULL)
  ),
  CONSTRAINT crm_opportunity_events_opportunity_fk FOREIGN KEY (tenant_id, opportunity_id)
    REFERENCES crm_opportunities (tenant_id, id),
  CONSTRAINT crm_opportunity_events_actor_fk FOREIGN KEY (actor_user_id, tenant_id)
    REFERENCES user_tenant_memberships (user_id, tenant_id)
);
CREATE INDEX crm_opportunity_events_opportunity_idx ON crm_opportunity_events (tenant_id, opportunity_id, created_at);

INSERT INTO saas_features (id, name, description) VALUES
  ('crm.pipeline', 'CRM em Kanban', 'Funil de oportunidades com etapas, histórico e conversão em paciente.')
ON CONFLICT (id) DO NOTHING;
INSERT INTO saas_plan_features (plan_id, feature_id) VALUES ('pro', 'crm.pipeline')
ON CONFLICT DO NOTHING;
