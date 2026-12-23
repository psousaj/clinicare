import { describe, expect, it } from 'bun:test';
import { buildPixPayload, crc16CcittFalse, normalizePixKey, PixError } from './pix';
import type { PixErrorCode, PixKeyType, PixPayloadInput } from './pix';

// Manual de Padrões para Iniciação do Pix (v2.11.0), §2.6.3, exemplo de QR estático:
// https://www.bcb.gov.br/content/estabilidadefinanceira/pix/Regulamento_Pix/II_ManualdePadroesparaIniciacaodoPix.pdf
const BCB_KEY = '123e4567-e12b-12d1-a456-426655440000';
const BCB_PAYLOAD =
  '00020126580014br.gov.bcb.pix0136123e4567-e12b-12d1-a456-4266554400005204000053039865802BR5913Fulano de Tal6008BRASILIA62070503***63041D3D';

const base: PixPayloadInput = { key: BCB_KEY, merchantName: 'Fulano de Tal', merchantCity: 'BRASILIA' };

function readTlv(text: string): Record<string, string> {
  const fields: Record<string, string> = {};
  let offset = 0;
  while (offset < text.length) {
    const header = /^(\d{2})(\d{2})/.exec(text.slice(offset));
    if (!header) throw new Error(`TLV inválido na posição ${offset}`);
    const [, id, size] = header;
    const value = text.slice(offset + 4, offset + 4 + Number(size));
    if (value.length !== Number(size) || id in fields) throw new Error(`Campo ${id} inválido`);
    fields[id] = value;
    offset += 4 + value.length;
  }
  return fields;
}

function parsePixPayload(payload: string) {
  expect(payload).toMatch(/^[\x20-\x7e]+6304[0-9A-F]{4}$/);
  expect(crc16CcittFalse(payload.slice(0, -4))).toBe(payload.slice(-4));
  const root = readTlv(payload);
  return { root, account: readTlv(root['26']), additional: readTlv(root['62']) };
}

function expectPixError(run: () => unknown, code: PixErrorCode) {
  let thrown: unknown;
  try {
    run();
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBeInstanceOf(PixError);
  expect((thrown as PixError).code).toBe(code);
}

describe('crc16CcittFalse', () => {
  // CRC-16/IBM-3740, também chamado CRC-16/CCITT-FALSE, check=0x29b1:
  // https://reveng.sourceforge.io/crc-catalogue/16.htm
  it('matches the catalogue check value', () => {
    expect(crc16CcittFalse('123456789')).toBe('29B1');
  });

  it('keeps leading zeros', () => {
    // Valor conferido com binascii.crc_hqx(b'11', 0xFFFF) do Python.
    expect(crc16CcittFalse('11')).toBe('0DD9');
  });
});

describe('buildPixPayload', () => {
  it('reproduces the official BCB static QR example', () => {
    expect(buildPixPayload(base)).toBe(BCB_PAYLOAD);
  });

  it('round-trips every field through TLV', () => {
    const { root, account, additional } = parsePixPayload(
      buildPixPayload({ ...base, amountCents: 123456, txid: 'Acomp2026', description: 'Sessao 2' }),
    );
    expect(Object.keys(root).sort()).toEqual(['00', '26', '52', '53', '54', '58', '59', '60', '62', '63']);
    expect(root).toMatchObject({
      '00': '01',
      '52': '0000',
      '53': '986',
      '54': '1234.56',
      '58': 'BR',
      '59': 'Fulano de Tal',
      '60': 'BRASILIA',
    });
    expect(account).toEqual({ '00': 'br.gov.bcb.pix', '01': BCB_KEY, '02': 'Sessao 2' });
    expect(additional).toEqual({ '05': 'Acomp2026' });
  });

  it('formats cents with two decimal places', () => {
    const cases: [number, string][] = [
      [1, '0.01'],
      [10, '0.10'],
      [100, '1.00'],
      [123456, '1234.56'],
      [999_999_999_999, '9999999999.99'],
    ];
    for (const [amountCents, expected] of cases) {
      expect(parsePixPayload(buildPixPayload({ ...base, amountCents })).root['54']).toBe(expected);
    }
  });

  it('omits the amount field when there is no amount', () => {
    expect(parsePixPayload(buildPixPayload(base)).root).not.toHaveProperty('54');
  });

  it('rejects amounts that are not positive integers or overflow the field', () => {
    for (const amountCents of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 1_000_000_000_000]) {
      expectPixError(() => buildPixPayload({ ...base, amountCents }), 'PIX_AMOUNT_INVALID');
    }
  });

  it('transliterates accents, including decomposed input, and drops unsupported characters', () => {
    const { root, account } = parsePixPayload(
      buildPixPayload({
        ...base,
        merchantName: '  Clínica   São João 🦷 ',
        merchantCity: 'Brasília'.normalize('NFD'),
        description: 'Avaliação\nnº 1 – D’Ávila',
      }),
    );
    expect(root['59']).toBe('Clinica Sao Joao');
    expect(root['60']).toBe('Brasilia');
    expect(account['02']).toBe("Avaliacao no 1 - D'Avila");
  });

  it('truncates long merchant names and cities without a trailing space', () => {
    const { root } = parsePixPayload(
      buildPixPayload({
        ...base,
        merchantName: 'Associacao Odontologica do Ceara',
        merchantCity: 'Juazeiro do Norte',
      }),
    );
    expect(root['59']).toBe('Associacao Odontologica d');
    expect(root['60']).toBe('Juazeiro do Nor');
    expect(parsePixPayload(buildPixPayload({ ...base, merchantCity: 'Santa Cruz dos Milagres' })).root['60']).toBe(
      'Santa Cruz dos',
    );
  });

  it('rejects a merchant name or city with no usable character', () => {
    expectPixError(() => buildPixPayload({ ...base, merchantName: ' 🦷 ' }), 'PIX_MERCHANT_NAME_INVALID');
    expectPixError(() => buildPixPayload({ ...base, merchantCity: '' }), 'PIX_MERCHANT_CITY_INVALID');
  });

  it('accepts alphanumeric txids up to 25 characters and rejects anything else', () => {
    const txid = 'a'.repeat(25);
    expect(parsePixPayload(buildPixPayload({ ...base, txid })).additional['05']).toBe(txid);
    for (const invalid of ['', 'a'.repeat(26), 'abc-1', 'ação', '***', 'a b', 'abc\n']) {
      expectPixError(() => buildPixPayload({ ...base, txid: invalid }), 'PIX_TXID_INVALID');
    }
  });

  it('keeps the merchant account template within 99 characters', () => {
    // 99 - GUI (18) - chave (4 + 36) - cabeçalho da descrição (4) = 37.
    const fits = buildPixPayload({ ...base, description: 'd'.repeat(37) });
    expect(parsePixPayload(fits).root['26']).toHaveLength(99);
    expectPixError(() => buildPixPayload({ ...base, description: 'd'.repeat(38) }), 'PIX_DESCRIPTION_TOO_LONG');
    expect(() => buildPixPayload({ ...base, description: 'd'.repeat(38) })).toThrow('até 37 caracteres');
  });

  it('supports the longest key but has no room left for a description', () => {
    const key = `${'a'.repeat(65)}@exemplo.com`;
    expect(key).toHaveLength(77);
    expect(parsePixPayload(buildPixPayload({ ...base, key })).root['26']).toHaveLength(99);
    expectPixError(() => buildPixPayload({ ...base, key, description: 'x' }), 'PIX_DESCRIPTION_TOO_LONG');
    expect(() => buildPixPayload({ ...base, key, description: 'x' })).toThrow('não deixa espaço');
    expectPixError(() => buildPixPayload({ ...base, key: `a${key}` }), 'PIX_KEY_INVALID');
  });

  it('ignores a description with no usable character', () => {
    expect(buildPixPayload({ ...base, description: ' 🦷 ' })).toBe(BCB_PAYLOAD);
  });

  it('rejects keys that are not in the DICT format', () => {
    for (const key of ['', '529.982.247-25', '(85) 91234-5678', 'Contato@Exemplo.com', ` ${BCB_KEY}`]) {
      expectPixError(() => buildPixPayload({ ...base, key }), 'PIX_KEY_INVALID');
    }
  });
});

describe('normalizePixKey', () => {
  it('normalizes each key type to the DICT format', () => {
    const cases: [PixKeyType, string, string][] = [
      ['cpf', ' 529.982.247-25 ', '52998224725'],
      ['cnpj', '00.038.166/0001-05', '00038166000105'],
      // Exemplo do manual de cálculo do DV da Receita Federal (12ABC34501DE, DV 35).
      ['cnpj', '12.abc.345/01de-35', '12ABC34501DE35'],
      ['email', ' Contato@Clinica.com.BR ', 'contato@clinica.com.br'],
      ['phone', '(85) 91234-5678', '+5585912345678'],
      ['phone', '+55 85 91234-5678', '+5585912345678'],
      ['phone', '5585912345678', '+5585912345678'],
      ['phone', '55912345678', '+5555912345678'],
      ['random', BCB_KEY.toUpperCase(), BCB_KEY],
    ];
    for (const [type, value, expected] of cases) {
      const key = normalizePixKey(type, value);
      expect(key).toBe(expected);
      expect(parsePixPayload(buildPixPayload({ ...base, key })).account['01']).toBe(expected);
    }
  });

  it('rejects malformed keys and wrong check digits', () => {
    const cases: Record<PixKeyType, string[]> = {
      cpf: ['', '52998224724', '52998224735', '11111111111', '5299822472', '529982247250', '529a98224725'],
      cnpj: [
        '',
        '00038166000104',
        '00038166000115',
        '12ABC34501DE34',
        '12ABD34501DE35',
        '12ABC34501DE3A',
        '00000000000000',
        '0003816600010',
      ],
      email: ['', 'contato', 'a@', '@b.com', 'a b@c.com', 'joão@exemplo.com', `${'a'.repeat(66)}@exemplo.com`],
      phone: [
        '',
        '912345678',
        '(20) 91234-5678',
        '(85) 3234-5678',
        '(85) 81234-5678',
        '085912345678',
        '+1 85 91234-5678',
        '+85912345678',
        '4485912345678',
        '85 91234-567a',
      ],
      random: ['', BCB_KEY.replaceAll('-', ''), BCB_KEY.slice(1), `${BCB_KEY}0`, BCB_KEY.replace('e', 'g')],
    };
    for (const [type, values] of Object.entries(cases) as [PixKeyType, string[]][]) {
      for (const value of values) expectPixError(() => normalizePixKey(type, value), 'PIX_KEY_INVALID');
    }
  });

  it('explains the error in Portuguese', () => {
    expect(() => normalizePixKey('cpf', '123')).toThrow('CPF inválido');
    expect(() => normalizePixKey('phone', '123')).toThrow('DDD');
  });
});
