import { describe, expect, it } from 'bun:test';
import {
  contractLinks, DEFAULT_MESSAGE_TEMPLATES, fillMessageTemplate, MESSAGE_TEMPLATE_KINDS, MESSAGE_TEMPLATE_MAX_LENGTH, MessageTemplateError,
  normalizeWhatsappPhone, parseMessageTemplate, whatsappUrl, type MessageTemplateKind,
} from './whatsapp';

const code = (kind: MessageTemplateKind, value: unknown) => {
  try { parseMessageTemplate(kind, value); return null; } catch (error) { return (error as MessageTemplateError).code; }
};

describe('telefone para o WhatsApp', () => {
  it('aceita celular e fixo brasileiros, com ou sem código do país', () => {
    for (const phone of ['85912345678', '(85) 91234-5678', '+55 85 91234-5678', '5585912345678', '085912345678']) {
      expect(normalizeWhatsappPhone(phone)).toBe('5585912345678');
    }
    for (const phone of ['8532345678', '(85) 3234-5678', '+55 85 3234-5678', '558532345678']) {
      expect(normalizeWhatsappPhone(phone)).toBe('558532345678');
    }
    // DDD 55 não se confunde com o código do país.
    expect(normalizeWhatsappPhone('55912345678')).toBe('5555912345678');
    expect(normalizeWhatsappPhone('5532345678')).toBe('555532345678');
  });

  it('recusa o que não dá para discar', () => {
    for (const phone of [null, undefined, '', 'abc', '91234-5678', '20912345678', '85812345678', '8582345678', '+1 415 555 1234', '14155551234', '859123456789']) {
      expect(normalizeWhatsappPhone(phone)).toBeNull();
    }
  });

  it('monta o link com o texto codificado e devolve nulo sem telefone válido', () => {
    expect(whatsappUrl('(85) 91234-5678', 'Olá & até\nlogo?')).toBe('https://wa.me/5585912345678?text=Ol%C3%A1%20%26%20at%C3%A9%0Alogo%3F');
    expect(whatsappUrl('123', 'oi')).toBeNull();
    expect(whatsappUrl('85912345678', 'quebrado \ud800')).toContain('%EF%BF%BD');
  });
});

describe('modelos de mensagem', () => {
  it('os textos padrão são válidos pelas próprias regras', () => {
    for (const kind of MESSAGE_TEMPLATE_KINDS) expect(parseMessageTemplate(kind, DEFAULT_MESSAGE_TEMPLATES[kind])).toBe(DEFAULT_MESSAGE_TEMPLATES[kind]);
  });

  it('recusa vazio, longo, variável desconhecida ou de outro tipo, chave solta e variável obrigatória ausente', () => {
    for (const value of [undefined, 10, '', '   \n ']) expect(code('return', value)).toBe('MESSAGE_TEMPLATE_EMPTY');
    expect(code('return', 'a'.repeat(MESSAGE_TEMPLATE_MAX_LENGTH + 1))).toBe('MESSAGE_TEMPLATE_TOO_LONG');
    expect(code('return', 'a'.repeat(MESSAGE_TEMPLATE_MAX_LENGTH))).toBeNull();
    for (const value of ['Oi {cpf}', 'Oi {Paciente}', 'Oi {paciente', 'Oi }', 'Oi {{paciente}}', 'Oi {}']) expect(code('return', value)).toBe('MESSAGE_TEMPLATE_VARIABLE_UNKNOWN');
    expect(code('return', 'Pague {pix}')).toBe('MESSAGE_TEMPLATE_VARIABLE_UNKNOWN');
    expect(code('confirmation', 'Confirme, {paciente}')).toBe('MESSAGE_TEMPLATE_VARIABLE_REQUIRED');
    expect(code('charge', 'Pague {valor}')).toBe('MESSAGE_TEMPLATE_VARIABLE_REQUIRED');
    expect(parseMessageTemplate('return', ' Oi\r\n{paciente}\u0007 ')).toBe('Oi\n{paciente}');
  });

  it('no contrato, o link é obrigatório e, com vários documentos, cada um vai com o título', () => {
    expect(code('contract', 'Oi {paciente}')).toBe('MESSAGE_TEMPLATE_VARIABLE_REQUIRED');
    expect(code('contract', '{valor} {link}')).not.toBeNull();
    expect(contractLinks([{ title: 'Contrato', url: 'https://a.test/1' }])).toBe('https://a.test/1');
    expect(contractLinks([{ title: ' Contrato\nde {link} ', url: 'https://a.test/1' }, { title: 'Termo', url: 'https://a.test/2' }]))
      .toBe('Contrato de {link}:\nhttps://a.test/1\n\nTermo:\nhttps://a.test/2');
  });

  it('preenche sem substituir duas vezes', () => {
    expect(fillMessageTemplate('Oi {paciente}, {clinica}', { paciente: '{clinica}', clinica: 'Aurora' })).toBe('Oi {clinica}, Aurora');
  });

  it('tira a linha sem valor e a frase que a apresentava', () => {
    const values = { paciente: 'Ana', clinica: 'Aurora', data: '10/03', hora: '09:00' };
    expect(fillMessageTemplate(DEFAULT_MESSAGE_TEMPLATES.confirmation, values)).toBe(
      'Olá, Ana! Aqui é da Aurora.\nSeu horário está marcado para 10/03, às 09:00.\nSe precisar mudar alguma coisa, é só responder esta mensagem.',
    );
    expect(fillMessageTemplate(DEFAULT_MESSAGE_TEMPLATES.confirmation, { ...values, link: 'https://x.test/confirmar/abc' })).toContain('toque no link:\nhttps://x.test/confirmar/abc');
    expect(fillMessageTemplate(DEFAULT_MESSAGE_TEMPLATES.charge, { paciente: 'Ana', clinica: 'Aurora', valor: 'R$ 10,00' })).not.toContain('copia e cola');
  });
});
