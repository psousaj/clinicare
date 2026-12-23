// BR Code estático do Pix (Manual de Padrões para Iniciação do Pix e Manual do BR Code, BCB).
// Módulo puro: roda no navegador e no Bun.

export type PixKeyType = 'cpf' | 'cnpj' | 'email' | 'phone' | 'random';

export type PixErrorCode =
  | 'PIX_KEY_INVALID'
  | 'PIX_MERCHANT_NAME_INVALID'
  | 'PIX_MERCHANT_CITY_INVALID'
  | 'PIX_AMOUNT_INVALID'
  | 'PIX_TXID_INVALID'
  | 'PIX_DESCRIPTION_TOO_LONG';

export class PixError extends Error {
  constructor(readonly code: PixErrorCode, message: string) {
    super(message);
    this.name = 'PixError';
  }
}

export interface PixPayloadInput {
  /** Chave já no formato do DICT, como devolvida por `normalizePixKey`. */
  key: string;
  merchantName: string;
  merchantCity: string;
  amountCents?: number;
  txid?: string;
  description?: string;
}

// Formatos do DICT: https://www.bcb.gov.br/content/estabilidadefinanceira/pix/API-DICT.html
const KEY_MAX_LENGTH = 77;
const DICT_CPF = /^\d{11}$/;
const DICT_CNPJ = /^[A-Z0-9]{12}\d{2}$/;
const DICT_PHONE = /^\+[1-9]\d{1,14}$/;
const DICT_EMAIL =
  /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;
const DICT_RANDOM = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const BRAZIL_AREA_CODES: ReadonlySet<string> = new Set(
  (
    '11 12 13 14 15 16 17 18 19 21 22 24 27 28 31 32 33 34 35 37 38 41 42 43 44 45 46 47 48 49 ' +
    '51 53 54 55 61 62 63 64 65 66 67 68 69 71 73 74 75 77 79 81 82 83 84 85 86 87 88 89 91 92 93 94 95 96 97 98 99'
  ).split(' '),
);

const GUI = 'br.gov.bcb.pix';
const TEMPLATE_MAX_LENGTH = 99;
const MERCHANT_NAME_MAX_LENGTH = 25;
const MERCHANT_CITY_MAX_LENGTH = 15;
/** O campo 54 tem até 13 caracteres: 9999999999.99. */
const AMOUNT_MAX_CENTS = 999_999_999_999;

function invalidKey(message: string): never {
  throw new PixError('PIX_KEY_INVALID', message);
}

function isValidCpf(cpf: string): boolean {
  if (!DICT_CPF.test(cpf) || /^(\d)\1+$/.test(cpf)) return false;
  return [9, 10].every((length) => {
    let sum = 0;
    for (let index = 0; index < length; index += 1) sum += Number(cpf[index]) * (length + 1 - index);
    return ((sum * 10) % 11) % 10 === Number(cpf[length]);
  });
}

// CNPJ numérico e alfanumérico: cada caractere vale o código ASCII menos 48.
// https://www.gov.br/receitafederal/pt-br/centrais-de-conteudo/publicacoes/documentos-tecnicos/cnpj/manual-dv-cnpj.pdf
function isValidCnpj(cnpj: string): boolean {
  if (!DICT_CNPJ.test(cnpj) || /^(.)\1+$/.test(cnpj)) return false;
  return [12, 13].every((length) => {
    let sum = 0;
    for (let index = 0; index < length; index += 1) {
      sum += (cnpj.charCodeAt(index) - 48) * (((length - 1 - index) % 8) + 2);
    }
    const rest = sum % 11;
    return (rest < 2 ? 0 : 11 - rest) === Number(cnpj[length]);
  });
}

function normalizePhone(value: string): string {
  const message = 'Informe um celular brasileiro com DDD válido, como (85) 91234-5678.';
  if (!/^\+?[\d\s().-]+$/.test(value)) invalidKey(message);
  let digits = value.replace(/\D/g, '');
  const hasCountryCode = value.startsWith('+') || digits.length === 13;
  if (hasCountryCode) {
    if (digits.length !== 13 || !digits.startsWith('55')) invalidKey(message);
    digits = digits.slice(2);
  }
  if (digits.length !== 11 || !BRAZIL_AREA_CODES.has(digits.slice(0, 2)) || digits[2] !== '9') {
    invalidKey(message);
  }
  return `+55${digits}`;
}

/** Devolve a chave no formato do DICT ou lança `PixError`. */
export function normalizePixKey(type: PixKeyType, value: string): string {
  const trimmed = value.trim();
  switch (type) {
    case 'cpf': {
      const cpf = trimmed.replace(/[.\s-]/g, '');
      if (!isValidCpf(cpf)) invalidKey('CPF inválido. Confira os 11 números.');
      return cpf;
    }
    case 'cnpj': {
      const cnpj = trimmed.replace(/[./\s-]/g, '').toUpperCase();
      if (!isValidCnpj(cnpj)) invalidKey('CNPJ inválido. Confira os 14 caracteres.');
      return cnpj;
    }
    case 'email': {
      const email = trimmed.toLowerCase();
      if (email.length > KEY_MAX_LENGTH || !DICT_EMAIL.test(email)) {
        invalidKey(`E-mail inválido. Use um endereço com até ${KEY_MAX_LENGTH} caracteres.`);
      }
      return email;
    }
    case 'phone':
      return normalizePhone(trimmed);
    case 'random': {
      const key = trimmed.toLowerCase();
      if (!DICT_RANDOM.test(key)) {
        invalidKey('Chave aleatória inválida. Copie a chave completa, com os hifens.');
      }
      return key;
    }
  }
}

/** Mantém só ASCII imprimível, trocando letras acentuadas pela letra base. */
function toPayloadText(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/[‘’]/g, "'")
    .replace(/[–—]/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/[^\x20-\x7e]/g, '')
    .replace(/ {2,}/g, ' ')
    .trim();
}

/** Nome do recebedor como vai no código: sem acentos e cortado em 25 caracteres. Pode ficar vazio. */
export function pixMerchantName(value: string): string {
  return toPayloadText(value).slice(0, MERCHANT_NAME_MAX_LENGTH).trimEnd();
}

/** Cidade do recebedor como vai no código: sem acentos e cortada em 15 caracteres. Pode ficar vazia. */
export function pixMerchantCity(value: string): string {
  return toPayloadText(value).slice(0, MERCHANT_CITY_MAX_LENGTH).trimEnd();
}

function tlv(id: string, value: string): string {
  return `${id}${String(value.length).padStart(2, '0')}${value}`;
}

/** CRC-16/CCITT-FALSE (polinômio 0x1021, inicial 0xFFFF) de um texto ASCII. */
export function crc16CcittFalse(text: string): string {
  let crc = 0xffff;
  for (let index = 0; index < text.length; index += 1) {
    crc ^= text.charCodeAt(index) << 8;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc & 0x8000 ? (crc << 1) ^ 0x1021 : crc << 1) & 0xffff;
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

function merchantAccount(key: string, description: string | undefined): string {
  const account = tlv('00', GUI) + tlv('01', key);
  const info = toPayloadText(description ?? '');
  if (!info) return account;
  const available = Math.max(0, TEMPLATE_MAX_LENGTH - account.length - 4);
  if (info.length > available) {
    throw new PixError(
      'PIX_DESCRIPTION_TOO_LONG',
      available
        ? `Descrição longa demais: com esta chave Pix, cabem até ${available} caracteres.`
        : 'Esta chave Pix não deixa espaço para descrição. Gere o código sem ela.',
    );
  }
  return account + tlv('02', info);
}

function formatAmount(cents: number): string {
  if (!Number.isInteger(cents) || cents < 1 || cents > AMOUNT_MAX_CENTS) {
    throw new PixError(
      'PIX_AMOUNT_INVALID',
      'Valor inválido: informe centavos inteiros, entre R$ 0,01 e R$ 9.999.999.999,99.',
    );
  }
  return `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, '0')}`;
}

/** Monta o texto do "Pix copia e cola", que também é o conteúdo do QR. */
export function buildPixPayload(input: PixPayloadInput): string {
  const { key, amountCents, txid } = input;
  const isDictKey =
    key.length <= KEY_MAX_LENGTH &&
    [DICT_CPF, DICT_CNPJ, DICT_PHONE, DICT_EMAIL, DICT_RANDOM].some((format) => format.test(key));
  if (!isDictKey) invalidKey('Chave Pix fora do formato esperado. Cadastre a chave novamente.');

  // Nome e cidade longos são cortados no tamanho máximo do campo.
  const name = pixMerchantName(input.merchantName);
  if (!name) throw new PixError('PIX_MERCHANT_NAME_INVALID', 'Informe o nome do recebedor.');
  const city = pixMerchantCity(input.merchantCity);
  if (!city) throw new PixError('PIX_MERCHANT_CITY_INVALID', 'Informe a cidade do recebedor.');

  if (txid !== undefined && !/^[A-Za-z0-9]{1,25}$/.test(txid)) {
    throw new PixError(
      'PIX_TXID_INVALID',
      'Identificador da cobrança inválido: use de 1 a 25 letras sem acento ou números.',
    );
  }

  const payload = [
    tlv('00', '01'),
    tlv('26', merchantAccount(key, input.description)),
    tlv('52', '0000'),
    tlv('53', '986'),
    amountCents === undefined ? '' : tlv('54', formatAmount(amountCents)),
    tlv('58', 'BR'),
    tlv('59', name),
    tlv('60', city),
    tlv('62', tlv('05', txid ?? '***')),
    // O CRC cobre o identificador e o tamanho do próprio campo 63.
    '6304',
  ].join('');
  return payload + crc16CcittFalse(payload);
}
