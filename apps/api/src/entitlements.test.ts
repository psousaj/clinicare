import { describe, expect, it } from 'bun:test';
import { computeEntitlements } from './entitlements';

const now = new Date('2026-12-21T12:00:00Z');
const past = new Date('2026-12-20T12:00:00Z');
const future = new Date('2026-12-22T12:00:00Z');

describe('computeEntitlements', () => {
  it('returns plan features without overrides', () => {
    expect(computeEntitlements(['events', 'followups'], [], now)).toEqual(['events', 'followups']);
  });

  it('grant adds a feature outside the plan', () => {
    expect(computeEntitlements(['followups'], [{ featureId: 'events', mode: 'grant', expiresAt: null }], now)).toEqual(['events', 'followups']);
    expect(computeEntitlements([], [{ featureId: 'events', mode: 'grant', expiresAt: future }], now)).toEqual(['events']);
  });

  it('revoke removes a plan feature', () => {
    expect(computeEntitlements(['events', 'followups'], [{ featureId: 'events', mode: 'revoke', expiresAt: null }], now)).toEqual(['followups']);
    expect(computeEntitlements(['events'], [{ featureId: 'events', mode: 'revoke', expiresAt: future }], now)).toEqual([]);
  });

  it('ignores expired grant and revoke', () => {
    expect(computeEntitlements(['followups'], [{ featureId: 'events', mode: 'grant', expiresAt: past }], now)).toEqual(['followups']);
    expect(computeEntitlements(['events'], [{ featureId: 'events', mode: 'revoke', expiresAt: past }], now)).toEqual(['events']);
    // Vence exatamente agora: já não vale (expires_at <= now()).
    expect(computeEntitlements(['events'], [{ featureId: 'events', mode: 'revoke', expiresAt: now }], now)).toEqual(['events']);
    expect(computeEntitlements([], [{ featureId: 'events', mode: 'grant', expiresAt: now }], now)).toEqual([]);
  });

  it('deduplicates and sorts', () => {
    expect(computeEntitlements(
      ['followups', 'events', 'followups'],
      [{ featureId: 'events', mode: 'grant', expiresAt: null }, { featureId: 'catalog.combos', mode: 'grant', expiresAt: null }],
      now,
    )).toEqual(['catalog.combos', 'events', 'followups']);
  });

  it('revoke wins over a grant of the same feature', () => {
    expect(computeEntitlements(
      [],
      [{ featureId: 'events', mode: 'grant', expiresAt: null }, { featureId: 'events', mode: 'revoke', expiresAt: null }],
      now,
    )).toEqual([]);
  });
});
