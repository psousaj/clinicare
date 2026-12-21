import { describe, expect, it } from 'bun:test';
import { Hono } from 'hono';
import { computeEntitlements, entitlementsRequestScope, invalidateEntitlements, memoizePerRequest } from './entitlements';
import type { SaasFeature } from './saas-plans';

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

describe('memoização de entitlements por requisição', () => {
  const features = ['events'] as SaasFeature[];
  const counter = () => {
    const calls: string[] = [];
    const loader = (tenantId: string, result: SaasFeature[] = features) => () => { calls.push(tenantId); return Promise.resolve(result); };
    return { calls, loader };
  };
  const scoped = (handler: () => Promise<unknown>) => {
    const app = new Hono().use('*', entitlementsRequestScope).get('/', async (c) => c.json(await handler()));
    return async () => await app.request('/');
  };

  it('computa uma vez para duas checagens da mesma clínica na mesma requisição', async () => {
    const { calls, loader } = counter();
    await scoped(async () => {
      const [a, b] = await Promise.all([memoizePerRequest('t1', loader('t1')), memoizePerRequest('t1', loader('t1'))]);
      await memoizePerRequest('t1', loader('t1'));
      return [a, b];
    })();
    expect(calls).toEqual(['t1']);
  });

  it('não compartilha resultado entre requisições', async () => {
    const { calls, loader } = counter();
    const request = scoped(() => memoizePerRequest('t1', loader('t1')));
    await request();
    await request();
    expect(calls).toEqual(['t1', 't1']);
  });

  it('não compartilha resultado entre clínicas', async () => {
    const { calls, loader } = counter();
    const results = await scoped(async () => {
      const a = await memoizePerRequest('t1', loader('t1', ['events'] as SaasFeature[]));
      const b = await memoizePerRequest('t2', loader('t2', ['followups'] as SaasFeature[]));
      return { a, b };
    })().then((res) => res.json());
    expect(calls).toEqual(['t1', 't2']);
    expect(results).toEqual({ a: ['events'], b: ['followups'] });
  });

  it('não cacheia promessa rejeitada', async () => {
    let attempts = 0;
    const flaky = () => (++attempts === 1 ? Promise.reject(new Error('falha')) : Promise.resolve(features));
    const outcome = await scoped(async () => {
      const first = await memoizePerRequest('t1', flaky).then(() => 'ok', () => 'erro');
      await Promise.resolve();
      const second = await memoizePerRequest('t1', flaky);
      return { first, second };
    })().then((res) => res.json());
    expect(outcome).toEqual({ first: 'erro', second: ['events'] });
    expect(attempts).toBe(2);
  });

  it('invalidateEntitlements descarta a clínica (ou todas) na requisição corrente', async () => {
    const { calls, loader } = counter();
    await scoped(async () => {
      await memoizePerRequest('t1', loader('t1'));
      await memoizePerRequest('t2', loader('t2'));
      invalidateEntitlements('t1');
      await memoizePerRequest('t1', loader('t1'));
      await memoizePerRequest('t2', loader('t2'));
      invalidateEntitlements();
      await memoizePerRequest('t2', loader('t2'));
      return null;
    })();
    expect(calls).toEqual(['t1', 't2', 't1', 't2']);
  });

  it('fora de uma requisição não há cache', async () => {
    const { calls, loader } = counter();
    await memoizePerRequest('t1', loader('t1'));
    await memoizePerRequest('t1', loader('t1'));
    invalidateEntitlements('t1');
    expect(calls).toEqual(['t1', 't1']);
  });
});
