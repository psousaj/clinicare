CREATE TABLE platform_admin_audit_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_id uuid NOT NULL REFERENCES platform_admins(id),
  action text NOT NULL CHECK (action IN ('clinic.block', 'clinic.unblock', 'plan.catalog_update')),
  tenant_id uuid REFERENCES tenants(id),
  plan_id text REFERENCES saas_plans(id),
  detail jsonb NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX platform_admin_audit_log_time_idx ON platform_admin_audit_log (occurred_at);
