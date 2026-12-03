CREATE TABLE platform_admins (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (length(trim(name)) > 0),
  email text NOT NULL CHECK (email = lower(trim(email)) AND length(email) > 0),
  password_hash text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT platform_admins_email_unique UNIQUE (email)
);

CREATE TABLE platform_admin_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_id uuid NOT NULL REFERENCES platform_admins(id) ON DELETE CASCADE,
  token_hash text NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT platform_admin_sessions_token_hash_unique UNIQUE (token_hash)
);
CREATE INDEX platform_admin_sessions_admin_idx ON platform_admin_sessions (admin_id);

CREATE TABLE saas_plan_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  requested_by_user_id text NOT NULL,
  requested_plan_id text NOT NULL REFERENCES saas_plans(id),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'withdrawn')),
  resolved_by_admin_id uuid REFERENCES platform_admins(id),
  resolution_note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  CONSTRAINT saas_plan_requests_resolution_valid CHECK (
    (status = 'pending' AND resolved_at IS NULL AND resolved_by_admin_id IS NULL)
    OR (status = 'withdrawn' AND resolved_at IS NOT NULL AND resolved_by_admin_id IS NULL)
    OR (status IN ('approved', 'rejected') AND resolved_at IS NOT NULL AND resolved_by_admin_id IS NOT NULL)
  )
);
CREATE INDEX saas_plan_requests_tenant_created_idx ON saas_plan_requests (tenant_id, created_at);
CREATE UNIQUE INDEX saas_plan_requests_pending_tenant_unique
  ON saas_plan_requests (tenant_id) WHERE status = 'pending';

ALTER TABLE saas_subscription_events
  ALTER COLUMN actor_user_id DROP NOT NULL,
  ADD COLUMN actor_platform_admin_id uuid REFERENCES platform_admins(id);
ALTER TABLE saas_subscription_events
  ADD CONSTRAINT saas_subscription_events_single_actor
  CHECK (num_nonnulls(actor_user_id, actor_platform_admin_id) = 1);
