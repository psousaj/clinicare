-- Funcionalidades da 2.1. Aditiva. `finance.reports` (relatório gerencial) já existe desde a 0049.
INSERT INTO saas_features (id, name, description) VALUES
  ('finance.installments', 'Parcelas com vencimento', 'Vencimentos das parcelas, a vencer e em atraso.'),
  ('patient.attachments', 'Anexos e exames', 'Arquivos e exames guardados na ficha do paciente.'),
  ('patient.clinical_notes', 'Evolução clínica', 'Evolução, problemas e alergias no prontuário.'),
  ('sales.quotes', 'Orçamento online', 'Orçamento com link para o paciente ler e aceitar.')
ON CONFLICT (id) DO NOTHING;
INSERT INTO saas_plan_features (plan_id, feature_id) VALUES
  ('standard', 'finance.installments'), ('pro', 'finance.installments'),
  ('standard', 'patient.attachments'), ('pro', 'patient.attachments'),
  ('standard', 'patient.clinical_notes'), ('pro', 'patient.clinical_notes'),
  ('pro', 'sales.quotes')
ON CONFLICT DO NOTHING;
