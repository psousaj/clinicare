import type { SiteThemeId } from './themes';

export type ClinicSiteService = {
  id: string;
  name: string;
  durationMinutes: number;
  /** `null` quando a clínica escolheu não mostrar o preço. Zero também não aparece. */
  priceCents: number | null;
};

export type ClinicSitePhoto = {
  /** Caminho na mesma origem do site; endereço de outra origem é ignorado (a CSP também o bloquearia). */
  url: string;
  alt: string;
  /** Pixels reais do arquivo: definem a proporção reservada antes de a foto carregar. */
  width: number;
  height: number;
};

/** Fundo em que a logo continua legível, os mesmos valores de `apps/web/src/lib/logoPlate.ts`. */
export type SiteLogoPlate = 'light' | 'dark' | 'mid';

export type ClinicSiteView = {
  slug: string;
  clinicName: string;
  logoUrl: string | null;
  /** Medido no navegador pelo editor (`measurePlate`). Sem ele, a logo ganha fundo branco e um contorno fino. */
  logoPlate?: SiteLogoPlate | null;
  title: string;
  description: string;
  about: string | null;
  theme: SiteThemeId;
  hours: string | null;
  address: string | null;
  instagram: string | null;
  whatsapp: string | null;
  services: ClinicSiteService[];
  /** A primeira é a foto de abertura e a imagem da prévia do link. */
  photos: ClinicSitePhoto[];
};

export type ClinicSiteFormField = 'name' | 'phone' | 'service' | 'message' | 'consent';

export type ClinicSiteForm = {
  status: 'idle' | 'sent' | 'error';
  errors?: Partial<Record<ClinicSiteFormField | 'form', string>>;
  values?: Partial<Record<Exclude<ClinicSiteFormField, 'consent'>, string>> & { consent?: boolean };
};

export type RenderClinicSiteOptions = {
  /** `null`: a clínica não recebe contatos pelo site. A página sai sem o formulário e sem atalho para ele. */
  form: ClinicSiteForm | null;
  /** Origem pública do sistema, como `https://app.exemplo.com.br`. */
  baseUrl: string;
  mode: 'public' | 'preview';
};

/** Limites da página; com todos no máximo, HTML e CSS ficam abaixo de 40 KB. O editor e a API validam por eles; o renderizador só corta fotos além do limite. */
export const CLINIC_SITE_LIMITS = { title: 80, description: 200, about: 2000, hours: 500, photos: 8, services: 24 } as const;

/** Limites do formulário, repetidos nos campos como `maxlength`. */
export const CLINIC_SITE_FORM_LIMITS = { name: 120, phone: 25, message: 500 } as const;

/** Campo que uma pessoa nunca vê. Se chegar preenchido, o envio é de robô. */
export const CLINIC_SITE_HONEYPOT = 'website';
