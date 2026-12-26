// Mensagens prontas e link `wa.me`. Módulo puro: roda no navegador e no Bun. A confirmação (ADR 0028) e o contrato (ADR 0029) saem também sozinhos.
import { BRAZIL_AREA_CODES } from './pix';

export const MESSAGE_TEMPLATE_KINDS = ['confirmation', 'charge', 'return', 'recovery', 'quote', 'contract'] as const;
export type MessageTemplateKind = (typeof MESSAGE_TEMPLATE_KINDS)[number];
export type MessageVariable = 'paciente' | 'clinica' | 'data' | 'hora' | 'link' | 'valor' | 'pix';

export const MESSAGE_TEMPLATE_MAX_LENGTH = 1000;

/** Lista fechada por tipo: só entra o que a tela que envia aquele tipo sabe preencher. */
export const MESSAGE_TEMPLATE_VARIABLES: Readonly<Record<MessageTemplateKind, readonly MessageVariable[]>> = {
  confirmation: ['paciente', 'clinica', 'data', 'hora', 'link'],
  charge: ['paciente', 'clinica', 'valor', 'pix'],
  return: ['paciente', 'clinica'],
  recovery: ['paciente', 'clinica', 'valor'],
  quote: ['paciente', 'clinica', 'valor', 'link'],
  contract: ['paciente', 'clinica', 'link'],
};

/** Sem estas variáveis a mensagem personalizada perderia o que ela existe para entregar. */
export const MESSAGE_TEMPLATE_REQUIRED_VARIABLES: Readonly<Record<MessageTemplateKind, readonly MessageVariable[]>> = {
  confirmation: ['link'],
  charge: ['pix'],
  return: [],
  recovery: [],
  quote: ['link'],
  contract: ['link'],
};

export const DEFAULT_MESSAGE_TEMPLATES: Readonly<Record<MessageTemplateKind, string>> = {
  confirmation: [
    'Olá, {paciente}! Aqui é da {clinica}.',
    'Seu horário está marcado para {data}, às {hora}.',
    'Para confirmar sua presença, toque no link:',
    '{link}',
    'Se precisar mudar alguma coisa, é só responder esta mensagem.',
  ].join('\n'),
  charge: [
    'Olá, {paciente}! Aqui é da {clinica}.',
    'O valor em aberto é de {valor}.',
    'Para pagar, use o Pix copia e cola:',
    '{pix}',
    'Qualquer dúvida, é só responder esta mensagem. Obrigado!',
  ].join('\n'),
  return: [
    'Olá, {paciente}! Aqui é da {clinica}.',
    'Sentimos sua falta. Que tal marcarmos o seu retorno?',
    'É só responder esta mensagem que a gente combina o melhor horário.',
  ].join('\n'),
  recovery: [
    'Olá, {paciente}! Aqui é da {clinica}.',
    'Passando para saber como você está. Podemos ajudar a marcar o seu próximo horário?',
    'É só responder esta mensagem.',
  ].join('\n'),
  quote: [
    'Olá, {paciente}! Aqui é da {clinica}.',
    'Seu orçamento, no valor de {valor}, está pronto.',
    'Para ver os detalhes e aceitar, toque no link:',
    '{link}',
    'Qualquer dúvida, é só responder esta mensagem.',
  ].join('\n'),
  contract: [
    'Olá, {paciente}! Aqui é da {clinica}.',
    'A documentação do seu atendimento está pronta para você ler e assinar. Toque no link:',
    '{link}',
    'Para abrir, informe os 4 últimos números do seu telefone.',
    'Qualquer dúvida, é só responder esta mensagem.',
  ].join('\n'),
};

/** O valor de `{link}` no contrato: o endereço, ou, quando são vários documentos, cada um com o seu título. */
export function contractLinks(documents: ReadonlyArray<{ title: string; url: string }>): string {
  return documents.length === 1
    ? documents[0]!.url
    : documents.map(({ title, url }) => `${title.replace(/\s+/g, ' ').trim()}:\n${url}`).join('\n\n');
}

export type MessageTemplateErrorCode =
  | 'MESSAGE_TEMPLATE_EMPTY'
  | 'MESSAGE_TEMPLATE_TOO_LONG'
  | 'MESSAGE_TEMPLATE_VARIABLE_UNKNOWN'
  | 'MESSAGE_TEMPLATE_VARIABLE_REQUIRED';

export class MessageTemplateError extends Error {
  constructor(readonly code: MessageTemplateErrorCode, message: string) {
    super(message);
    this.name = 'MessageTemplateError';
  }
}

const VARIABLE = /\{([^{}\n]*)\}/g;
const listed = (names: readonly string[]) => names.map((name) => `{${name}}`).join(', ');

/** Valida um modelo escrito pela clínica e devolve o texto como deve ser guardado. */
export function parseMessageTemplate(kind: MessageTemplateKind, value: unknown): string {
  const text = typeof value === 'string'
    // Caracteres de controle (menos a quebra de linha) não têm uso numa mensagem.
    ? value.replace(/\r\n?/g, '\n').replace(/[^\P{Cc}\n]/gu, ' ').trim()
    : '';
  if (!text) throw new MessageTemplateError('MESSAGE_TEMPLATE_EMPTY', 'Escreva o texto da mensagem.');
  if (text.length > MESSAGE_TEMPLATE_MAX_LENGTH) {
    throw new MessageTemplateError('MESSAGE_TEMPLATE_TOO_LONG', `A mensagem pode ter até ${MESSAGE_TEMPLATE_MAX_LENGTH} caracteres.`);
  }
  const allowed: readonly string[] = MESSAGE_TEMPLATE_VARIABLES[kind];
  const used = [...text.matchAll(VARIABLE)].map((match) => match[1]!);
  if (used.some((name) => !allowed.includes(name)) || /[{}]/.test(text.replace(VARIABLE, ''))) {
    throw new MessageTemplateError('MESSAGE_TEMPLATE_VARIABLE_UNKNOWN', `Variável desconhecida. Nesta mensagem use apenas ${listed(allowed)}.`);
  }
  const missing = MESSAGE_TEMPLATE_REQUIRED_VARIABLES[kind].filter((name) => !used.includes(name));
  if (missing.length) {
    throw new MessageTemplateError('MESSAGE_TEMPLATE_VARIABLE_REQUIRED', `Esta mensagem precisa conter ${listed(missing)}.`);
  }
  return text;
}

/**
 * Preenche o modelo. Linha com variável sem valor sai inteira, junto com a linha anterior terminada em ":" que a
 * apresentava: assim o mesmo texto serve a um lembrete sem link ou a uma cobrança sem Pix.
 */
export function fillMessageTemplate(template: string, values: Partial<Record<MessageVariable, string | null | undefined>>): string {
  const valueOf = (name: string) => (values as Record<string, string | null | undefined>)[name]?.trim() ?? '';
  const lines: string[] = [];
  for (const line of template.split('\n')) {
    if ([...line.matchAll(VARIABLE)].some((match) => !valueOf(match[1]!))) {
      if (lines.at(-1)?.trimEnd().endsWith(':')) lines.pop();
      continue;
    }
    // Uma passada só: chaves que venham dentro de um valor não são substituídas de novo.
    lines.push(line.replace(VARIABLE, (_match, name: string) => valueOf(name)));
  }
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** Telefone brasileiro (celular ou fixo, com DDD) como `55DDNNNNNNNNN`; `null` se não der para usar. */
export function normalizeWhatsappPhone(phone: string | null | undefined): string | null {
  const value = phone?.trim() ?? '';
  if (!/^\+?[\d\s().-]+$/.test(value)) return null;
  let digits = value.replace(/\D/g, '');
  const international = value.startsWith('+') || digits.length > 11 && digits.startsWith('55');
  if (international) {
    if (!digits.startsWith('55')) return null;
    digits = digits.slice(2);
  } else if (digits.startsWith('0')) digits = digits.slice(1);
  if (!BRAZIL_AREA_CODES.has(digits.slice(0, 2))) return null;
  const number = digits.slice(2);
  // Celular: 9 dígitos começando em 9. Fixo: 8 dígitos começando de 2 a 5.
  return /^(9\d{8}|[2-5]\d{7})$/.test(number) ? `55${digits}` : null;
}

/** Link que abre o WhatsApp com o texto pronto; `null` com telefone ausente ou inválido. */
export function whatsappUrl(phone: string | null | undefined, text: string): string | null {
  const number = normalizeWhatsappPhone(phone);
  // Um surrogate solto faria `encodeURIComponent` lançar.
  return number ? `https://wa.me/${number}?text=${encodeURIComponent(text.replace(/\p{Surrogate}/gu, '\uFFFD'))}` : null;
}
