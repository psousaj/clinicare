-- Equipe com acessos separados (ADR 0011). Só acrescenta: vínculos existentes continuam `admin` e ativos;
-- agendamentos e atendimentos antigos ficam sem profissional.
ALTER TABLE user_tenant_memberships ADD COLUMN active boolean NOT NULL DEFAULT true;
ALTER TABLE user_tenant_memberships DROP CONSTRAINT user_tenant_memberships_role_valid;
ALTER TABLE user_tenant_memberships ADD CONSTRAINT user_tenant_memberships_role_valid
  CHECK (role IN ('admin', 'professional', 'reception'));

-- Convite de equipe. O e-mail é contato de pessoa: cifrado, com HMAC para a unicidade.
-- Há dois tokens (só o hash é guardado): o enviado por e-mail prova a posse do endereço; o do link copiável não.
CREATE TABLE clinic_invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  email_ciphertext text NOT NULL,
  email_nonce text NOT NULL,
  email_key_version integer NOT NULL,
  email_search_hash text NOT NULL,
  email_search_key_version integer NOT NULL,
  role text NOT NULL,
  email_token_hash text NOT NULL,
  link_token_hash text NOT NULL,
  expires_at timestamptz NOT NULL,
  email_sent_at timestamptz,
  invited_by_user_id text NOT NULL,
  accepted_at timestamptz,
  accepted_by_user_id text,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT clinic_invitations_role_valid CHECK (role IN ('admin', 'professional', 'reception')),
  CONSTRAINT clinic_invitations_single_outcome CHECK (accepted_at IS NULL OR revoked_at IS NULL),
  CONSTRAINT clinic_invitations_accept_pair CHECK ((accepted_at IS NULL) = (accepted_by_user_id IS NULL)),
  CONSTRAINT clinic_invitations_email_token_unique UNIQUE (email_token_hash),
  CONSTRAINT clinic_invitations_link_token_unique UNIQUE (link_token_hash),
  CONSTRAINT clinic_invitations_inviter_fk FOREIGN KEY (invited_by_user_id, tenant_id)
    REFERENCES user_tenant_memberships (user_id, tenant_id),
  CONSTRAINT clinic_invitations_accepter_fk FOREIGN KEY (accepted_by_user_id, tenant_id)
    REFERENCES user_tenant_memberships (user_id, tenant_id)
);
CREATE UNIQUE INDEX clinic_invitations_pending_email_unique ON clinic_invitations (tenant_id, email_search_hash)
  WHERE accepted_at IS NULL AND revoked_at IS NULL;
CREATE INDEX clinic_invitations_tenant_idx ON clinic_invitations (tenant_id, created_at);

-- Trilha de auditoria da própria clínica, reutilizável por outras funcionalidades. `detail` nunca leva dado pessoal.
CREATE TABLE clinic_audit_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  actor_user_id text,
  action text NOT NULL,
  target_type text NOT NULL,
  target_id text,
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT clinic_audit_log_action_not_empty CHECK (length(trim(action)) > 0),
  CONSTRAINT clinic_audit_log_target_not_empty CHECK (length(trim(target_type)) > 0),
  CONSTRAINT clinic_audit_log_actor_fk FOREIGN KEY (actor_user_id, tenant_id)
    REFERENCES user_tenant_memberships (user_id, tenant_id)
);
CREATE INDEX clinic_audit_log_tenant_idx ON clinic_audit_log (tenant_id, created_at);

-- Quem atende. Nulo nos registros anteriores ("sem profissional").
ALTER TABLE appointments ADD COLUMN professional_user_id text;
ALTER TABLE appointments ADD CONSTRAINT appointments_professional_membership_fk
  FOREIGN KEY (professional_user_id, tenant_id) REFERENCES user_tenant_memberships (user_id, tenant_id);
CREATE INDEX appointments_tenant_professional_idx ON appointments (tenant_id, professional_user_id, starts_at);

ALTER TABLE attendances ADD COLUMN performed_by_user_id text;
ALTER TABLE attendances ADD CONSTRAINT attendances_performer_membership_fk
  FOREIGN KEY (performed_by_user_id, tenant_id) REFERENCES user_tenant_memberships (user_id, tenant_id);
CREATE INDEX attendances_tenant_performer_idx ON attendances (tenant_id, performed_by_user_id, performed_at);

INSERT INTO saas_features (id, name, description) VALUES
  ('team.members', 'Equipe com acessos separados', 'Convidar profissionais e recepção, cada pessoa com login e permissões próprias.')
ON CONFLICT (id) DO NOTHING;
INSERT INTO saas_plan_features (plan_id, feature_id) VALUES ('standard', 'team.members'), ('pro', 'team.members')
ON CONFLICT DO NOTHING;
