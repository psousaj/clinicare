-- Bloqueios e encaixes na agenda (ADR 0020). Aditiva: nada é reescrito; o que já existe não é encaixe.
CREATE TABLE schedule_blocks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  professional_user_id text,
  title_ciphertext text NOT NULL,
  title_nonce text NOT NULL,
  title_key_version integer NOT NULL,
  starts_on date NOT NULL,
  ends_on date,
  weekdays smallint[] NOT NULL DEFAULT '{}',
  start_minute integer NOT NULL,
  end_minute integer NOT NULL,
  created_by_user_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT schedule_blocks_tenant_id_unique UNIQUE (tenant_id, id),
  CONSTRAINT schedule_blocks_professional_fk FOREIGN KEY (professional_user_id, tenant_id)
    REFERENCES user_tenant_memberships (user_id, tenant_id),
  CONSTRAINT schedule_blocks_author_fk FOREIGN KEY (created_by_user_id, tenant_id)
    REFERENCES user_tenant_memberships (user_id, tenant_id),
  CONSTRAINT schedule_blocks_period_valid CHECK (ends_on IS NULL OR ends_on >= starts_on),
  CONSTRAINT schedule_blocks_end_required CHECK (ends_on IS NOT NULL OR cardinality(weekdays) > 0),
  CONSTRAINT schedule_blocks_weekdays_valid CHECK (weekdays <@ ARRAY[0,1,2,3,4,5,6]::smallint[]),
  CONSTRAINT schedule_blocks_minutes_valid CHECK (start_minute >= 0 AND end_minute <= 1440 AND end_minute > start_minute)
);
--> statement-breakpoint
CREATE INDEX schedule_blocks_tenant_starts_idx ON schedule_blocks (tenant_id, starts_on);
--> statement-breakpoint
ALTER TABLE appointments ADD COLUMN fit_in boolean NOT NULL DEFAULT false;
