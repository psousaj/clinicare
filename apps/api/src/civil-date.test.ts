import { afterEach, describe, expect, it } from 'bun:test';
import { civilDateOf } from './civil-date';

const original = process.env.CLINIC_TIME_ZONE;
afterEach(() => {
  if (original === undefined) delete process.env.CLINIC_TIME_ZONE;
  else process.env.CLINIC_TIME_ZONE = original;
});

describe('data civil', () => {
  it('segue o fuso configurado, mesmo depois de outro já ter sido usado', () => {
    const instant = new Date('2025-04-01T02:00:00Z');
    for (const [zone, date] of [['America/Sao_Paulo', '2025-03-31'], ['Europe/Lisbon', '2025-04-01'], ['America/Sao_Paulo', '2025-03-31']] as const) {
      process.env.CLINIC_TIME_ZONE = zone;
      expect(civilDateOf(instant)).toBe(date);
    }
  });
});
