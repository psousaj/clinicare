import { describe, expect, it } from 'bun:test';
import { anamnesisValidUntil } from './anamnesis-validity';

describe('anamnesis calendar-month validity', () => {
  it('clamps November 30 plus three months to February instead of overflowing into March', () => {
    const submittedAt = new Date('2026-11-30T15:45:12.123Z');
    expect(anamnesisValidUntil(submittedAt, 3).toISOString()).toBe('2027-02-28T15:45:12.123Z');
    expect(submittedAt.toISOString()).toBe('2026-11-30T15:45:12.123Z');
  });

  it('handles leap years, year rollover and months with fewer days', () => {
    expect(anamnesisValidUntil(new Date('2024-01-31T10:00:00Z'), 1).toISOString()).toBe('2024-02-29T10:00:00.000Z');
    expect(anamnesisValidUntil(new Date('2024-02-29T10:00:00Z'), 12).toISOString()).toBe('2025-02-28T10:00:00.000Z');
    expect(anamnesisValidUntil(new Date('2026-12-15T10:00:00Z'), 3).toISOString()).toBe('2027-03-15T10:00:00.000Z');
  });

  it('keeps the twelve-month fallback for missing or invalid validity', () => {
    for (const value of [undefined, null, 0, -1, 1.5, '3']) {
      expect(anamnesisValidUntil(new Date('2026-05-15T10:00:00Z'), value).toISOString()).toBe('2027-05-15T10:00:00.000Z');
    }
  });
});
