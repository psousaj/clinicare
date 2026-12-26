-- Consentimento nos formulários públicos (ADR 0023). Aditiva. Não guarda IP.
CREATE TABLE public_consents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  context text NOT NULL,
  document_version text NOT NULL,
  accepted_at timestamptz NOT NULL DEFAULT now(),
  opportunity_id uuid,
  applied_anamnesis_id uuid,
  appointment_id uuid,
  CONSTRAINT public_consents_opportunity_fk FOREIGN KEY (tenant_id, opportunity_id)
    REFERENCES crm_opportunities (tenant_id, id),
  CONSTRAINT public_consents_applied_anamnesis_fk FOREIGN KEY (tenant_id, applied_anamnesis_id)
    REFERENCES applied_anamneses (tenant_id, id),
  CONSTRAINT public_consents_appointment_fk FOREIGN KEY (tenant_id, appointment_id)
    REFERENCES appointments (tenant_id, id),
  CONSTRAINT public_consents_one_reference CHECK (num_nonnulls(opportunity_id, applied_anamnesis_id, appointment_id) = 1),
  CONSTRAINT public_consents_context_matches CHECK (
    (context = 'site' AND opportunity_id IS NOT NULL)
    OR (context = 'anamnesis' AND applied_anamnesis_id IS NOT NULL)
    OR (context = 'appointment_confirmation' AND appointment_id IS NOT NULL)
  ),
  CONSTRAINT public_consents_version_not_empty CHECK (length(trim(document_version)) > 0)
);
--> statement-breakpoint
-- A anamnese grava o rascunho várias vezes: um aceite por versão do texto.
CREATE UNIQUE INDEX public_consents_anamnesis_unique ON public_consents (tenant_id, applied_anamnesis_id, document_version)
  WHERE applied_anamnesis_id IS NOT NULL;
CREATE INDEX public_consents_appointment_idx ON public_consents (tenant_id, appointment_id) WHERE appointment_id IS NOT NULL;
CREATE INDEX public_consents_opportunity_idx ON public_consents (tenant_id, opportunity_id) WHERE opportunity_id IS NOT NULL;
