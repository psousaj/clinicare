-- Criação de clínica e redefinição de senha pelo painel também ficam na trilha de auditoria.
-- A restrição passa a ter o mesmo nome declarado no schema do Drizzle.
ALTER TABLE platform_admin_audit_log DROP CONSTRAINT platform_admin_audit_log_action_check;
ALTER TABLE platform_admin_audit_log ADD CONSTRAINT platform_admin_audit_log_action_valid
  CHECK (action IN ('clinic.block', 'clinic.unblock', 'plan.catalog_update', 'clinic.create', 'clinic.password_reset'));
