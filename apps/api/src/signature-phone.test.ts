import { describe, expect, it } from 'bun:test';
import { sameRecipient } from './signature-phone';

describe('o telefone novo é o mesmo destinatário do WhatsApp?', () => {
  it('55, pontuação, zero do interurbano e nono dígito não fazem outro número', () => {
    for (const phone of ['85988887777', '5585988887777', '+55 (85) 98888-7777', '085988887777', '8588887777', '558588887777']) {
      expect(sameRecipient('85988887777', phone)).toBe(true);
      expect(sameRecipient(phone, '85988887777')).toBe(true);
    }
    expect(sameRecipient('8532345678', '558532345678')).toBe(true);
  });

  it('compara o número inteiro, não só os quatro últimos dígitos', () => {
    for (const phone of ['88988887777', '85987887777', '85988887778', '8532345678', '14155550100', null]) {
      expect(sameRecipient('85988887777', phone)).toBe(false);
    }
    // Fixo não ganha nono dígito.
    expect(sameRecipient('8532345678', '85932345678')).toBe(false);
    // Número que o sistema não reconhece vale pelos dígitos.
    expect(sameRecipient('14155550100', '+1 415 555-0100')).toBe(true);
    expect(sameRecipient(null, null)).toBe(true);
  });
});
