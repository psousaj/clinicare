-- Site da clínica (ADR 0016). Aditiva. É conteúdo público por natureza, então nada aqui é cifrado.
-- Todo endereço que a clínica já usou e pode ter divulgado fica aqui: a chave primária é a unicidade global.
CREATE TABLE clinic_site_slugs (
  slug text PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  -- Preenchido quando o site foi ao ar com este endereço: a partir daí ele não passa para outra clínica.
  published_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT clinic_site_slugs_tenant_slug_unique UNIQUE (tenant_id, slug),
  CONSTRAINT clinic_site_slugs_format CHECK (length(slug) BETWEEN 3 AND 40 AND slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$')
);

CREATE TABLE clinic_sites (
  tenant_id uuid PRIMARY KEY REFERENCES tenants(id),
  slug text NOT NULL,
  published boolean NOT NULL DEFAULT false,
  title text NOT NULL DEFAULT '',
  description text NOT NULL DEFAULT '',
  about text,
  theme text NOT NULL DEFAULT 'rosa',
  hours text,
  address text,
  instagram text,
  whatsapp text,
  logo_plate text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT clinic_sites_slug_unique UNIQUE (slug),
  CONSTRAINT clinic_sites_slug_fk FOREIGN KEY (tenant_id, slug) REFERENCES clinic_site_slugs (tenant_id, slug),
  CONSTRAINT clinic_sites_lengths CHECK (
    char_length(title) <= 80 AND char_length(description) <= 200 AND char_length(about) <= 2000
    AND char_length(hours) <= 500 AND char_length(address) <= 200
  ),
  CONSTRAINT clinic_sites_theme_valid CHECK (theme IN ('rosa', 'vinho', 'areia', 'oliva', 'ceu', 'grafite')),
  CONSTRAINT clinic_sites_instagram_valid CHECK (instagram ~ '^[a-z0-9._]{1,30}$'),
  CONSTRAINT clinic_sites_whatsapp_valid CHECK (whatsapp ~ '^55[0-9]{10,11}$'),
  CONSTRAINT clinic_sites_logo_plate_valid CHECK (logo_plate IN ('light', 'dark', 'mid')),
  CONSTRAINT clinic_sites_published_has_whatsapp CHECK (NOT published OR whatsapp IS NOT NULL)
);

-- Até 8 fotos; a primeira é a de abertura. A ordem é única e só é conferida no fim da transação, para reordenar.
CREATE TABLE clinic_site_photos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  position integer NOT NULL,
  alt text NOT NULL DEFAULT '',
  width integer NOT NULL,
  height integer NOT NULL,
  object_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT clinic_site_photos_tenant_id_unique UNIQUE (tenant_id, id),
  CONSTRAINT clinic_site_photos_position_unique UNIQUE (tenant_id, position) DEFERRABLE INITIALLY DEFERRED,
  CONSTRAINT clinic_site_photos_position_valid CHECK (position BETWEEN 0 AND 7),
  CONSTRAINT clinic_site_photos_alt_length CHECK (char_length(alt) <= 200),
  CONSTRAINT clinic_site_photos_size_valid CHECK (width BETWEEN 1 AND 1600 AND height BETWEEN 1 AND 1600),
  CONSTRAINT clinic_site_photos_object_key_opaque CHECK (object_key !~ '[/:]')
);

-- Até 24 procedimentos do catálogo da própria clínica.
CREATE TABLE clinic_site_services (
  tenant_id uuid NOT NULL REFERENCES clinic_sites(tenant_id),
  procedure_id uuid NOT NULL,
  position integer NOT NULL,
  show_price boolean NOT NULL DEFAULT false,
  CONSTRAINT clinic_site_services_pk PRIMARY KEY (tenant_id, procedure_id),
  CONSTRAINT clinic_site_services_position_unique UNIQUE (tenant_id, position),
  CONSTRAINT clinic_site_services_position_valid CHECK (position BETWEEN 0 AND 23),
  CONSTRAINT clinic_site_services_procedure_fk FOREIGN KEY (tenant_id, procedure_id) REFERENCES procedures (tenant_id, id)
);

INSERT INTO saas_features (id, name, description) VALUES
  ('clinic.website', 'Site da clínica', 'Página pública da clínica, com procedimentos, fotos e formulário de interesse.')
ON CONFLICT (id) DO NOTHING;
INSERT INTO saas_plan_features (plan_id, feature_id) VALUES ('pro', 'clinic.website')
ON CONFLICT DO NOTHING;
