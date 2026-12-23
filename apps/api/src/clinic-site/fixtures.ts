import { CLINIC_SITE_LIMITS, type ClinicSiteForm, type ClinicSiteFormField, type ClinicSitePhoto, type ClinicSiteView } from './types';

export const BASE_URL = 'https://app.exemplo.com.br';
export const IDLE: ClinicSiteForm = { status: 'idle' };
export const SENT: ClinicSiteForm = { status: 'sent' };
export const FAILED: ClinicSiteForm = {
  status: 'error',
  errors: { phone: 'Informe o telefone com DDD, como (88) 99999-0000.', consent: 'Marque a autorização para enviar.' },
  values: { name: 'Marina Alves', phone: '9999', service: 'peeling', message: 'Tenho horário livre às terças.' },
};

const photo = (index: number, width: number, height: number, alt: string): ClinicSitePhoto => ({ url: `/public/sites/estudio-aurora/photos/${index}`, alt, width, height });
/** Em pé, deitadas e quadradas, na ordem em que a clínica as enviaria. */
export const PHOTOS = [
  photo(1, 1200, 1600, 'Sala de atendimento com maca e luz natural'),
  photo(2, 1600, 1067, 'Recepção da clínica'),
  photo(3, 1200, 1600, 'Bancada com produtos'),
  photo(4, 1200, 1200, 'Detalhe das toalhas'),
  photo(5, 1600, 900, 'Fachada da clínica'),
  photo(6, 1067, 1600, 'Corredor'),
  photo(7, 1600, 1200, 'Sala de espera'),
  photo(8, 1200, 1500, 'Aparelho de limpeza de pele'),
];

/** O mínimo que o editor deixa publicar: nome e WhatsApp. */
export const MINIMAL: ClinicSiteView = {
  slug: 'lumi', clinicName: 'Lumi Estética', logoUrl: null, title: '', description: '', about: null, theme: 'rosa',
  hours: null, address: null, instagram: null, whatsapp: '5588999990000', services: [], photos: [],
};

export const COMPLETE: ClinicSiteView = {
  slug: 'estudio-aurora', clinicName: 'Estúdio Aurora', logoUrl: '/public/sites/estudio-aurora/logo', logoPlate: 'light',
  title: 'Estética facial e corporal em Juazeiro do Norte',
  description: 'Limpeza de pele, peeling e drenagem linfática, com hora marcada e atendimento individual.',
  about: 'O estúdio atende em uma casa no bairro Lagoa Seca, com duas salas e uma recepção.\n\nCada atendimento começa com uma conversa sobre a pele, a rotina e o que a pessoa procura. Só depois definimos o procedimento.\n\nHá estacionamento na rua.\nA entrada tem rampa.',
  theme: 'vinho', hours: 'Segunda a sexta: 8h às 18h\nSábado: 8h às 12h', address: 'Rua das Flores, 120, Lagoa Seca, Juazeiro do Norte, CE',
  instagram: 'estudio.aurora', whatsapp: '5588999990000',
  services: [
    { id: 'limpeza', name: 'Limpeza de pele', durationMinutes: 60, priceCents: 15000 },
    { id: 'peeling', name: 'Peeling químico', durationMinutes: 45, priceCents: 28000 },
    { id: 'drenagem', name: 'Drenagem linfática corporal', durationMinutes: 90, priceCents: null },
    { id: 'avaliacao', name: 'Avaliação', durationMinutes: 30, priceCents: 0 },
    { id: 'microagulhamento', name: 'Microagulhamento', durationMinutes: 75, priceCents: 123450 },
  ],
  photos: PHOTOS,
};

const WORDS = 'Atendimento individual com avaliação da pele e orientação para os cuidados em casa ';
const fill = (length: number) => WORDS.repeat(Math.ceil(length / WORDS.length)).slice(0, length).trim();
/** Tudo no limite, com uma palavra sem espaço no meio do texto. */
export const LONG: ClinicSiteView = {
  ...COMPLETE, clinicName: 'Instituto de Dermatologia, Fisioterapia Dermatofuncional e Estética Avançada Vale do Cariri', theme: 'areia',
  title: fill(80), description: fill(200), about: `${'x'.repeat(160)}\n\n${fill(1800)}`,
  hours: Array.from({ length: 10 }, (_, day) => `Horário especial ${day + 1}: das 8h às 12h e das 14h às 18h`).join('\n'),
  address: `Avenida ${fill(150)}, 12345`, instagram: 'a'.repeat(30),
  services: Array.from({ length: CLINIC_SITE_LIMITS.services }, (_, index) => ({ id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`, name: `Procedimento de ${fill(60)} ${index + 1}`, durationMinutes: 135, priceCents: 1234567 })),
};

const FORM_FIELDS: ClinicSiteFormField[] = ['name', 'phone', 'service', 'message', 'consent'];
/** O mesmo texto hostil em todo campo que aceita texto, inclusive nos que o editor e a API já recusariam. */
export function hostile(text: string): { view: ClinicSiteView; form: ClinicSiteForm } {
  return {
    view: {
      slug: text, clinicName: text, logoUrl: text, logoPlate: text as never, title: `${text} título`, description: text, about: `${text}\n\n${text}\n${text}`, theme: text as never,
      hours: `${text}\n${text}`, address: text, instagram: text, whatsapp: text,
      services: [{ id: text, name: text, durationMinutes: 60, priceCents: 100 }],
      photos: [{ url: text, alt: text, width: text as never, height: text as never }, { url: '/ok', alt: text, width: 10, height: 10 }, { url: '/ok2', alt: text, width: text as never, height: 10 }],
    },
    form: {
      status: 'error', errors: { ...Object.fromEntries(FORM_FIELDS.map((field) => [field, text])), form: text },
      values: { name: text, phone: text, service: text, message: text, consent: text as never },
    },
  };
}
