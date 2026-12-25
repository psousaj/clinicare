-- Chaves em pastas (ADR 0027). Estas colunas recusavam barra; passam a aceitar também o caminho do dono. O que já era
-- aceito continua sendo, então nenhuma linha existente deixa de valer. Nenhum dado nem gatilho muda.
CREATE FUNCTION is_object_key(key text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $$
  SELECT key !~ '[/:]' OR key ~ '^(clinicas/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/(clinica/(logo|site|modelos-de-contrato)|pacientes/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/(contratos|contratos-assinados|assinaturas|fotos-de-atendimento|anexos))|usuarios/[A-Za-z0-9_-]+/foto)/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
$$;
--> statement-breakpoint
ALTER TABLE attendance_photos
  DROP CONSTRAINT attendance_photos_object_key_opaque,
  ADD CONSTRAINT attendance_photos_object_key_opaque CHECK (is_object_key(object_key));
--> statement-breakpoint
ALTER TABLE patient_attachments
  DROP CONSTRAINT patient_attachments_object_key_opaque,
  ADD CONSTRAINT patient_attachments_object_key_opaque CHECK (is_object_key(object_key));
--> statement-breakpoint
ALTER TABLE clinic_site_photos
  DROP CONSTRAINT clinic_site_photos_object_key_opaque,
  ADD CONSTRAINT clinic_site_photos_object_key_opaque CHECK (is_object_key(object_key));
--> statement-breakpoint
ALTER TABLE applied_documents
  DROP CONSTRAINT applied_documents_original_object_key_opaque,
  ADD CONSTRAINT applied_documents_original_object_key_opaque CHECK (original_object_key IS NULL OR is_object_key(original_object_key));
--> statement-breakpoint
ALTER TABLE applied_document_revisions
  DROP CONSTRAINT applied_document_revisions_object_key_opaque,
  ADD CONSTRAINT applied_document_revisions_object_key_opaque CHECK (is_object_key(object_key));
--> statement-breakpoint
ALTER TABLE signature_operations
  DROP CONSTRAINT signature_operations_candidate_key_opaque,
  ADD CONSTRAINT signature_operations_candidate_key_opaque CHECK (is_object_key(candidate_object_key));
--> statement-breakpoint
ALTER TABLE pdf_upload_intents
  DROP CONSTRAINT pdf_upload_intents_object_key_opaque,
  ADD CONSTRAINT pdf_upload_intents_object_key_opaque CHECK (is_object_key(object_key));
--> statement-breakpoint
ALTER TABLE contract_version_pdf_upload_intents
  DROP CONSTRAINT contract_version_pdf_upload_intents_object_key_opaque,
  ADD CONSTRAINT contract_version_pdf_upload_intents_object_key_opaque CHECK (is_object_key(object_key));
