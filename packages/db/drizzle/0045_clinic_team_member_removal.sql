-- Remoção de vínculo sem histórico (ADR 0011): o aceite do convite e a auditoria registram quem agiu pela conta,
-- que continua existindo, e não pelo vínculo, que pode ser removido.
ALTER TABLE clinic_invitations DROP CONSTRAINT clinic_invitations_accepter_fk;
ALTER TABLE clinic_invitations ADD CONSTRAINT clinic_invitations_accepter_fk
  FOREIGN KEY (accepted_by_user_id) REFERENCES "user" (id);

ALTER TABLE clinic_audit_log DROP CONSTRAINT clinic_audit_log_actor_fk;
ALTER TABLE clinic_audit_log ADD CONSTRAINT clinic_audit_log_actor_fk
  FOREIGN KEY (actor_user_id) REFERENCES "user" (id);
