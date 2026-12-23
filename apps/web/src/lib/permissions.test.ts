import { describe, expect, it } from 'vitest';
import { createAppRouter } from '@/router';
import { rolePermissions } from '@/test-session';
import { allows, type AccessRequirement, type ClinicRole } from './permissions';

const can = (role: ClinicRole, requirement: AccessRequirement) => allows({ role, permissions: rolePermissions[role] }, requirement);

describe('permissões da sessão', () => {
  it('nega tudo enquanto a sessão não é conhecida', () => {
    for (const requirement of ['member', 'professional.self', 'patients.read', 'clinic.manage'] as const) expect(allows(undefined, requirement)).toBe(false);
  });

  it('segue as permissões recebidas, e não o papel', () => {
    expect(can('admin', 'clinic.manage')).toBe(true);
    expect(can('professional', 'payments')).toBe(false);
    expect(can('reception', 'clinical')).toBe(false);
    expect(allows({ role: 'admin', permissions: [] }, 'clinic.manage')).toBe(false);
  });

  it('separa o que é da própria pessoa: todos têm conta, só quem atende tem perfil profissional', () => {
    expect((['admin', 'professional', 'reception'] as const).map((role) => [can(role, 'member'), can(role, 'professional.self')])).toEqual([[true, true], [true, true], [true, false]]);
  });

  it('toda rota autenticada declara a permissão que exige', () => {
    const routes = Object.values(createAppRouter().routesById).filter((route) => route.id.startsWith('/_app/'));
    expect(routes.length).toBeGreaterThan(20);
    expect(routes.filter((route) => !(route.options.staticData as { access?: string } | undefined)?.access).map((route) => route.id)).toEqual([]);
  });
});
