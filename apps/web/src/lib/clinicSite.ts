// Conteúdo do site da clínica no editor: limites, cores, ponto de partida e o corpo que a API recebe (ADR 0016).
import { normalizeWhatsappPhone } from '@clinicare/config/whatsapp';
import { formatPhone } from '@/lib/fieldKinds';
import type { LogoPlate } from '@/lib/logoPlate';
import type { ClinicProfile, ClinicSite, Procedure } from '@/lib/schemas';

/** Os mesmos de `apps/api/src/clinic-site/types.ts` e `clinic-site-editor.ts`; quem decide é a API. */
export const SITE_LIMITS = { title: 80, description: 200, about: 2000, hours: 500, address: 200, alt: 200, photos: 8, services: 24 } as const;

/** Nome e cores de cada opção, de `apps/api/src/clinic-site/themes.ts`: só para a amostra. A página usa as da API. */
export const SITE_THEMES = [
  { id: 'rosa', name: 'Rosa', wall: '#f2bfc4', ink: '#43101f', accent: '#8f1f43' },
  { id: 'vinho', name: 'Vinho', wall: '#6b1530', ink: '#ffeef0', accent: '#6b1530' },
  { id: 'areia', name: 'Areia', wall: '#dcc0a4', ink: '#3a2110', accent: '#6f4122' },
  { id: 'oliva', name: 'Oliva', wall: '#4a4d1c', ink: '#f8f7dc', accent: '#4a4d1c' },
  { id: 'ceu', name: 'Azul-céu', wall: '#b5cef0', ink: '#10264f', accent: '#1c478f' },
  { id: 'grafite', name: 'Grafite', wall: '#2e2c30', ink: '#f7f5f7', accent: '#2e2c30' },
] as const;

export type SiteServiceChoice = { procedureId: string; showPrice: boolean };
export type SiteForm = { slug: string; title: string; description: string; about: string; theme: string; hours: string; address: string; instagram: string; whatsapp: string; services: SiteServiceChoice[] };
export type SiteField = Exclude<keyof SiteForm, 'services' | 'theme'>;
export type SiteErrors = Partial<Record<keyof SiteForm, string>>;
/** Na ordem da tela: o primeiro com erro recebe o foco. */
export const SITE_FIELDS = ['title', 'description', 'about', 'whatsapp', 'hours', 'address', 'instagram', 'slug'] as const satisfies readonly SiteField[];
export const SITE_FIELD_LABELS: Record<keyof SiteForm, string> = {
  title: 'Frase de destaque', description: 'Apresentação', services: 'Procedimentos', about: 'Sobre a clínica', whatsapp: 'WhatsApp', hours: 'Horários',
  address: 'Endereço da clínica', instagram: 'Instagram', theme: 'Cores', slug: 'Endereço do site',
};

/** Celular ou fixo como as pessoas leem; o que ainda não é um número completo fica como foi digitado. */
export function displayWhatsapp(value: string) {
  const phone = normalizeWhatsappPhone(value);
  return phone ? formatPhone(phone.slice(2)) : value;
}

export const formOf = ({ site }: ClinicSite): SiteForm => ({
  slug: site.slug, title: site.title, description: site.description, about: site.about ?? '', theme: site.theme, hours: site.hours ?? '', address: site.address ?? '',
  instagram: site.instagram ?? '', whatsapp: displayWhatsapp(site.whatsapp ?? ''), services: site.services.map(({ procedureId, showPrice }) => ({ procedureId, showPrice })),
});

const names = new Intl.ListFormat('pt-BR', { type: 'conjunction' });
const STARTER_SERVICES = 12;
/** Primeiro uso: um site já apresentável, só com o que o cadastro afirma. Preço fica de fora até a clínica escolher. */
export function starterForm(empty: ClinicSite, profile: ClinicProfile | undefined, procedures: Procedure[]): SiteForm {
  const active = procedures.filter((procedure) => procedure.active !== false);
  const closing = 'Atendimento com horário marcado.';
  const descriptions = [3, 2, 1].filter((count) => active.length >= count).map((count) => `${names.format(active.slice(0, count).map(({ name }) => name.trim()))}. ${closing}`);
  const address = profile?.address?.trim() ?? '';
  return {
    ...formOf(empty),
    title: 'Marque seu horário pelo WhatsApp',
    description: descriptions.find((text) => text.length <= SITE_LIMITS.description) ?? closing,
    // Um endereço cortado estaria errado: o que não cabe fica para a clínica escrever.
    address: address.length <= SITE_LIMITS.address ? address : '',
    whatsapp: normalizeWhatsappPhone(profile?.phone) ? displayWhatsapp(profile!.phone!) : '',
    services: active.slice(0, STARTER_SERVICES).map(({ id }) => ({ procedureId: id, showPrice: false })),
  };
}

// --- Endereço ----------------------------------------------------------------------------------------------------

/** Enquanto se digita: vira minúscula sem acento, e espaço vira hífen. Um endereço inteiro colado perde o começo. */
export const typeSlug = (value: string) => value.replace(/^.*\/c\//i, '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-/, '');
export const cleanSlug = (value: string) => value.replace(/-+$/, '');
export const slugError = (slug: string) => slug.length < 3 ? 'Use pelo menos 3 letras ou números.' : slug.length > 40 ? `Use no máximo 40 caracteres. Há ${slug.length - 40} a mais.` : undefined;
/** `https://app.exemplo.com.br/c/` */
export const siteBase = ({ publicUrl, site }: ClinicSite) => publicUrl.slice(0, publicUrl.length - site.slug.length);
export const withoutProtocol = (url: string) => url.replace(/^https?:\/\//, '');

// --- O que a API recebe --------------------------------------------------------------------------------------------

const oneLine = (value: string) => value.replace(/[\r\n]+/g, ' ').trim();
const block = (value: string) => value.replace(/\r\n?/g, '\n').trim() || null;
const instagramUser = (value: string) => value.trim().replace(/^(https?:\/\/)?(www\.)?instagram\.com\//i, '').replace(/^@/, '').replace(/[/?].*$/, '').toLowerCase() || null;

/** Escrito como a API guarda: dois formulários com o mesmo corpo são o mesmo site. */
export const contentOf = (form: SiteForm) => ({
  slug: cleanSlug(form.slug), title: oneLine(form.title), description: oneLine(form.description), about: block(form.about), theme: form.theme, hours: block(form.hours),
  address: oneLine(form.address) || null, instagram: instagramUser(form.instagram), whatsapp: normalizeWhatsappPhone(form.whatsapp) ?? (form.whatsapp.trim() || null),
  services: form.services.map(({ procedureId, showPrice }) => ({ procedureId, showPrice })),
});
export type SiteContent = ReturnType<typeof contentOf>;
export const sameSite = (a: SiteForm, b: SiteForm) => a === b || JSON.stringify(contentOf(a)) === JSON.stringify(contentOf(b));
export function differences(a: SiteForm, b: SiteForm): Array<keyof SiteForm> {
  const first = contentOf(a), second = contentOf(b);
  return [...SITE_FIELDS, 'services', 'theme'].filter((field): field is keyof SiteForm => JSON.stringify(first[field as keyof SiteForm]) !== JSON.stringify(second[field as keyof SiteForm]));
}

export const excess = (value: string, limit: number) => Math.max(0, value.trim().length - limit);
/** Só o que a pessoa corrige na hora; nome reservado ou em uso é a API que diz. `needsWhatsapp`: o site está, ou vai, no ar. */
export function siteErrors(form: SiteForm, needsWhatsapp: boolean): SiteErrors {
  const content = contentOf(form), errors: SiteErrors = {};
  for (const field of ['title', 'description', 'about', 'hours', 'address'] as const) {
    const extra = excess(form[field], SITE_LIMITS[field]);
    if (extra) errors[field] = `Use no máximo ${SITE_LIMITS[field]} caracteres. Há ${extra} a mais.`;
  }
  if (content.whatsapp && !normalizeWhatsappPhone(content.whatsapp)) errors.whatsapp = 'Informe o número com DDD, como (88) 99999-0000.';
  else if (needsWhatsapp && !content.whatsapp) errors.whatsapp = 'O site no ar precisa de um WhatsApp: é por ele que as pessoas chamam a clínica.';
  if (content.instagram && !/^[a-z0-9._]{1,30}$/.test(content.instagram)) errors.instagram = 'Escreva só o usuário, como clinica.exemplo.';
  const slug = slugError(content.slug);
  if (slug) errors.slug = slug;
  return errors;
}

/** Corpo da prévia: o campo ainda pela metade sai vazio, para a página não parar de acompanhar o que se digita. */
export function previewContent(form: SiteForm, logoPlate: LogoPlate | null) {
  const content = contentOf(form), errors = siteErrors(form, false);
  const cut = (value: string | null, limit: number) => value && value.slice(0, limit);
  return {
    ...content, logoPlate, title: cut(content.title, SITE_LIMITS.title), description: cut(content.description, SITE_LIMITS.description), about: cut(content.about, SITE_LIMITS.about),
    hours: cut(content.hours, SITE_LIMITS.hours), address: cut(content.address, SITE_LIMITS.address),
    whatsapp: errors.whatsapp ? null : content.whatsapp, instagram: errors.instagram ? null : content.instagram,
  };
}
