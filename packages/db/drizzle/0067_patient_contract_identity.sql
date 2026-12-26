-- Identificação do paciente usada nos contratos (RG, endereço, estado civil e profissão). Só colunas novas e opcionais: a versão 2.4 segue funcionando.
ALTER TABLE patients ADD COLUMN IF NOT EXISTS rg_ciphertext text, ADD COLUMN IF NOT EXISTS rg_nonce text, ADD COLUMN IF NOT EXISTS rg_key_version integer;
--> statement-breakpoint
ALTER TABLE patients ADD COLUMN IF NOT EXISTS address_ciphertext text, ADD COLUMN IF NOT EXISTS address_nonce text, ADD COLUMN IF NOT EXISTS address_key_version integer;
--> statement-breakpoint
ALTER TABLE patients ADD COLUMN IF NOT EXISTS marital_status_ciphertext text, ADD COLUMN IF NOT EXISTS marital_status_nonce text, ADD COLUMN IF NOT EXISTS marital_status_key_version integer;
--> statement-breakpoint
ALTER TABLE patients ADD COLUMN IF NOT EXISTS profession_ciphertext text, ADD COLUMN IF NOT EXISTS profession_nonce text, ADD COLUMN IF NOT EXISTS profession_key_version integer;
