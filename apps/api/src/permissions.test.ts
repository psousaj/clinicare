import { describe, expect, it } from 'bun:test';
import { app } from './app';
import { featureRoutes } from './feature-routes';
import {
  authorizeApiRoutes, CLINIC_ROLES, PERMISSION_MATRIX, permissionsFor, PUBLIC_API_ROUTES, roleAllows, ROUTE_PERMISSIONS,
} from './permissions';

const apiRoutes = () => app.routes.filter((route) => route.method !== 'ALL' && route.path.startsWith('/api/'));
const keyOf = (route: { method: string; path: string }) => `${route.method} ${route.path}`;

describe('matriz de permissões', () => {
  it('é a da especificação "Equipe e acessos"', () => {
    const all = ['admin', 'professional', 'reception'];
    const attending = ['admin', 'professional'];
    const desk = ['admin', 'reception'];
    const admin = ['admin'];
    expect(PERMISSION_MATRIX as Record<string, readonly string[]>).toEqual({
      'patients.read': all, 'patients.write': all, clinical: attending, documents: attending,
      'catalog.read': all, 'catalog.write': admin, 'anamnesis.write': attending, schedule: all, payments: desk, finance: admin,
      crm: desk, 'patients.export': admin, 'patients.remove': admin, 'clinic.manage': admin,
    });
  });

  it('dá ao administrador tudo e nada clínico à recepção', () => {
    expect(permissionsFor('admin')).toEqual(Object.keys(PERMISSION_MATRIX) as ReturnType<typeof permissionsFor>);
    expect(permissionsFor('professional')).toEqual(['patients.read', 'patients.write', 'clinical', 'documents', 'catalog.read', 'anamnesis.write', 'schedule']);
    expect(permissionsFor('reception')).toEqual(['patients.read', 'patients.write', 'catalog.read', 'schedule', 'payments', 'crm']);
  });

  it('evolução, problemas e alergias são só de quem tem dado clínico', () => {
    const routes = Object.entries(ROUTE_PERMISSIONS).filter(([key]) => /clinical-notes|problems/.test(key));
    expect(routes.map(([, requirement]) => requirement)).toEqual(Array(6).fill('clinical'));
  });

  it('quem atende edita o formulário de anamnese; o resto do catálogo é só do administrador', () => {
    const writes = Object.entries(ROUTE_PERMISSIONS)
      .filter(([key, requirement]) => !key.startsWith('GET ') && (requirement === 'catalog.write' || requirement === 'anamnesis.write'));
    expect(writes.filter(([, requirement]) => requirement === 'anamnesis.write').map(([key]) => key)).toEqual([
      'POST /api/anamneses', 'PATCH /api/anamneses/:id', 'POST /api/anamneses/:id/versions',
    ]);
    expect(ROUTE_PERMISSIONS['PUT /api/procedures/:id/anamneses']).toBe('catalog.write');
    // O histórico do formulário é de quem pode escrevê-lo.
    expect(ROUTE_PERMISSIONS['GET /api/anamneses/:id/history']).toBe('anamnesis.write');
  });

  it('perfil profissional e assinatura padrão são de quem atende', () => {
    expect(CLINIC_ROLES.filter((role) => roleAllows(role, 'professional.self'))).toEqual(['admin', 'professional']);
    expect(CLINIC_ROLES.filter((role) => roleAllows(role, 'member'))).toEqual([...CLINIC_ROLES]);
  });
});

describe('negar por padrão', () => {
  it('toda rota /api/* declara a permissão ou está na lista de exceções', () => {
    const unmapped = [...new Set(apiRoutes().map(keyOf))].filter((key) => !PUBLIC_API_ROUTES.includes(key) && !ROUTE_PERMISSIONS[key]);
    expect(unmapped).toEqual([]);
  });

  it('enxerga as rotas montadas pelo agregador', () => {
    const mounted = new Set(app.routes.map(keyOf));
    expect(featureRoutes.routes.map(keyOf).filter((key) => !mounted.has(key))).toEqual([]);
  });

  it('não guarda mapeamento de rota que não existe', () => {
    const existing = new Set(apiRoutes().map(keyOf));
    expect([...Object.keys(ROUTE_PERMISSIONS), ...PUBLIC_API_ROUTES].filter((key) => !existing.has(key))).toEqual([]);
  });

  it('as exceções são exatamente as rotas públicas ou da própria conta', () => {
    expect([...PUBLIC_API_ROUTES].sort()).toEqual([
      'GET /api/account/state', 'GET /api/auth/*', 'GET /api/health', 'GET /api/saas/plans',
      'POST /api/auth/*', 'POST /api/clinics/onboarding',
    ]);
  });

  it('a guarda é montada antes de qualquer rota da API', () => {
    const guard = app.routes.findIndex((route) => route.handler === authorizeApiRoutes);
    const firstRoute = app.routes.findIndex((route) => route.method !== 'ALL' && route.path.startsWith('/api/'));
    expect(guard).toBeGreaterThanOrEqual(0);
    expect(guard).toBeLessThan(firstRoute);
  });
});
