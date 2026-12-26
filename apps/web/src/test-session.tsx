// Sessão por papel e um `fetch` falso que recusa (403) o que a API recusa a cada papel (apps/api/src/permissions.ts).
import { QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router';
import { render } from '@testing-library/react';
import { vi } from 'vitest';
import type { ClinicRole, Permission } from './lib/permissions';
import { createAppRouter, createQueryClient } from './router';
import { subscriptionFor } from './test-subscription';

const everyone: Permission[] = ['patients.read', 'patients.write', 'catalog.read', 'schedule'];
export const rolePermissions: Record<ClinicRole, Permission[]> = {
  admin: [...everyone, 'clinical', 'documents', 'catalog.write', 'anamnesis.write', 'payments', 'finance', 'crm', 'patients.export', 'patients.remove', 'clinic.manage'],
  professional: [...everyone, 'clinical', 'documents', 'anamnesis.write'],
  reception: [...everyone, 'payments', 'crm'],
};
export const accountFor = (role: ClinicRole = 'admin') => ({
  user: { id: 'u1', name: 'Dra. Paula', email: 'paula@example.com' }, tenant: { id: 't1', name: 'Clínica Essenza' }, role, permissions: rolePermissions[role],
});

export type Call = { url: string; method: string; body: unknown };
type Reply = { status: number; body: unknown };
export const reply = (status: number, body: unknown): Reply => ({ status, body });
export type Routes = Record<string, (body: unknown) => unknown>;

/** Rotas `MÉTODO /caminho` (sem query) sobre os padrões; o que não estiver listado devolve lista vazia. */
export function stubSession(role: ClinicRole, routes: Routes = {}, denied: RegExp[] = []) {
  const calls: Call[] = [], refused: string[] = [];
  const all: Routes = {
    'GET /api/account/state': () => ({ kind: 'clinic' }),
    'GET /api/auth/me': () => accountFor(role),
    'GET /api/auth/get-session': () => ({ user: { id: 'u1', tenantId: 't1', name: 'Dra. Paula', email: 'paula@example.com' } }),
    'GET /api/saas/subscription': () => subscriptionFor('pro'),
    ...routes,
  };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET', path = url.split('?')[0]!;
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) as unknown : init?.body ?? undefined;
    calls.push({ url, method, body });
    const key = `${method} ${path}`;
    let result: unknown;
    if (denied.some((pattern) => pattern.test(key))) {
      refused.push(key);
      result = reply(403, { error: 'Seu perfil de acesso não permite esta operação.', code: 'CLINIC_PERMISSION_REQUIRED' });
    } else result = all[key]?.(body) ?? (all[key] ? null : /\/anamnesis-alerts$/.test(path) ? { alerts: [] } : []);
    const failed = result !== null && typeof result === 'object' && 'status' in result && 'body' in result ? result as Reply : null;
    return new Response(JSON.stringify(failed ? failed.body : result), { status: failed?.status ?? 200, headers: { 'content-type': 'application/json' } });
  }));
  return { calls, refused, called: (method: string, path: string) => calls.filter((call) => call.method === method && call.url.split('?')[0] === path) };
}

export function renderAt(path: string) {
  const router = createAppRouter(createMemoryHistory({ initialEntries: [path] }));
  render(<QueryClientProvider client={createQueryClient()}><RouterProvider router={router} /></QueryClientProvider>);
  return router;
}
