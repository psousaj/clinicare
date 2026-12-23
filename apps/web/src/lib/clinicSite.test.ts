import { describe, expect, it } from 'vitest';
import { contentOf, differences, displayWhatsapp, formOf, previewContent, sameSite, siteBase, siteErrors, starterForm, typeSlug } from './clinicSite';
import type { ClinicSite, Procedure } from './schemas';

const empty: ClinicSite = {
  saved: false, published: false, publicUrl: 'https://app.exemplo.com.br/c/clinica-aurora', interestForm: true, clinic: { name: 'Clínica Aurora', logoUrl: null },
  site: { slug: 'clinica-aurora', title: '', description: '', about: null, theme: 'rosa', hours: null, address: null, instagram: null, whatsapp: null, logoPlate: null, services: [] }, photos: [],
};
const procedure = (id: string, name: string, active = true) => ({ id, name, priceCents: 1000, active }) as Procedure;
const profile = { name: 'Clínica Aurora', cnpj: null, address: 'Rua A, 10', phone: '88999990000' };

describe('ponto de partida', () => {
  it('usa só o que o cadastro afirma, sem preço e sem desativados', () => {
    const form = starterForm(empty, profile, [procedure('1', 'Peeling'), procedure('2', 'Antigo', false), procedure('3', 'Drenagem')]);
    expect(form).toMatchObject({ slug: 'clinica-aurora', address: 'Rua A, 10', whatsapp: '(88) 99999-0000', hours: '', about: '', instagram: '', description: 'Peeling e Drenagem. Atendimento com horário marcado.' });
    expect(form.services).toEqual([{ procedureId: '1', showPrice: false }, { procedureId: '3', showPrice: false }]);
    expect(siteErrors(form, true)).toEqual({});
  });
  it('cadastro vazio, nomes enormes e endereço que não cabe ainda dão um site válido', () => {
    const long = starterForm(empty, { ...profile, phone: '123', address: 'x'.repeat(201) }, [procedure('1', 'P'.repeat(180)), procedure('2', 'Q'.repeat(180))]);
    expect(long).toMatchObject({ address: '', whatsapp: '', description: 'Atendimento com horário marcado.' });
    expect(siteErrors(starterForm(empty, undefined, []), false)).toEqual({});
  });
  it('escolhe no máximo 12 procedimentos', () => {
    expect(starterForm(empty, profile, Array.from({ length: 30 }, (_, index) => procedure(String(index), `P${index}`))).services).toHaveLength(12);
  });
});

describe('o que a API recebe', () => {
  const form = { ...formOf(empty), title: ' Olá\n', whatsapp: '+55 (88) 99999-0000', instagram: 'https://www.instagram.com/Clinica.Aurora/?hl=pt', about: '  ', slug: 'aurora-' };
  it('escreve como a API guarda', () => {
    expect(contentOf(form)).toMatchObject({ title: 'Olá', whatsapp: '5588999990000', instagram: 'clinica.aurora', about: null, slug: 'aurora' });
    expect(sameSite(form, { ...form, title: 'Olá', instagram: '@clinica.aurora', whatsapp: '88999990000' })).toBe(true);
    expect(differences(form, { ...form, title: 'Oi', theme: 'ceu', services: [{ procedureId: '1', showPrice: true }] })).toEqual(['title', 'services', 'theme']);
  });
  it('mostra o telefone como se lê e deixa o incompleto como foi digitado', () => {
    expect(displayWhatsapp('5588999990000')).toBe('(88) 99999-0000');
    expect(displayWhatsapp('8899')).toBe('8899');
  });
  it('explica cada erro e cobra o WhatsApp só do site no ar', () => {
    expect(siteErrors({ ...form, title: 'x'.repeat(83), whatsapp: '99', instagram: 'com espaço', slug: 'ab' }, false)).toEqual({
      title: 'Use no máximo 80 caracteres. Há 3 a mais.', whatsapp: expect.stringContaining('DDD'), instagram: expect.stringContaining('só o usuário'), slug: expect.stringContaining('pelo menos 3'),
    });
    expect(siteErrors({ ...form, whatsapp: '' }, false)).toEqual({});
    expect(siteErrors({ ...form, whatsapp: '' }, true).whatsapp).toContain('precisa de um WhatsApp');
  });
  it('a prévia continua com um campo pela metade', () => {
    expect(previewContent({ ...form, whatsapp: '889', instagram: 'a b', title: 'x'.repeat(90) }, 'dark')).toMatchObject({ whatsapp: null, instagram: null, title: 'x'.repeat(80), logoPlate: 'dark' });
  });
});

describe('endereço do site', () => {
  it.each([['Clínica São João', 'clinica-sao-joao'], ['aurora ', 'aurora-'], ['--a__b', 'a-b'], ['https://app.exemplo.com.br/c/aurora', 'aurora']])('%s vira %s', (typed, slug) => expect(typeSlug(typed)).toBe(slug));
  it('separa a base do endereço público', () => expect(siteBase(empty)).toBe('https://app.exemplo.com.br/c/'));
});
