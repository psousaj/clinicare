-- Logo da clínica e foto da pessoa (spec B2): só a chave do objeto privado no storage. Aditiva.
ALTER TABLE tenants ADD COLUMN logo_object_key text;
ALTER TABLE "user" ADD COLUMN photo_object_key text;
