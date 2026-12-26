import { useQuery } from '@tanstack/react-query';
import { accountQuery } from '@/lib/queries';

// Espelho, só para a interface, dos papéis fixos da API (`apps/api/src/permissions.ts`, ADR 0011): aqui se escolhe o que
// mostrar e o que consultar. Quem decide o acesso é sempre o servidor.
export const CLINIC_ROLES = ['admin', 'professional', 'reception'] as const;
export type ClinicRole = (typeof CLINIC_ROLES)[number];

export type Permission =
  | 'patients.read' | 'patients.write' | 'clinical' | 'documents' | 'catalog.read' | 'catalog.write' | 'anamnesis.write'
  | 'schedule' | 'payments' | 'finance' | 'crm' | 'patients.export' | 'patients.remove' | 'clinic.manage';

/**
 * O que uma tela exige: uma permissão, `member` (qualquer pessoa da equipe) ou `professional.self` (perfil profissional e
 * assinatura padrão da própria pessoa, que só existem para quem atende).
 */
export type AccessRequirement = Permission | 'member' | 'professional.self';

declare module '@tanstack/react-router' {
  interface StaticDataRouteOption {
    /** Exigência para abrir a rota; conferida no layout autenticado, antes de a tela montar e consultar a API. */
    access?: AccessRequirement;
    /** A tela traz o próprio título: o layout não repete o da seção. */
    ownHeader?: boolean;
    /** As ações da tela ficam fixas no canto de cima: os avisos rápidos vão para baixo, para não as cobrir. */
    noticesAtBottom?: boolean;
  }
}

export const roleLabels: Record<ClinicRole, string> = { admin: 'Administrador', professional: 'Profissional', reception: 'Recepção' };
export const roleDescriptions: Record<ClinicRole, string> = {
  admin: 'Acesso a tudo: equipe, assinatura e dados da clínica, catálogo, financeiro, pacientes e atendimentos. Também assina pela clínica.',
  professional: 'Agenda, pacientes, histórico clínico, anamneses, fotos e documentos. Monta os formulários de anamnese. Consulta o resto do catálogo, mas não o altera, e não vê pagamentos.',
  reception: 'Agenda, cadastro de pacientes, pagamentos e oportunidades. Não vê observações clínicas, anamneses, fotos nem documentos, e não confirma atendimentos.',
};

type Access = { role: ClinicRole; permissions: readonly string[] };

/** Sem dados da sessão (carregando ou com falha) nada é permitido. */
export function allows(access: Access | undefined, requirement: AccessRequirement): boolean {
  if (!access) return false;
  if (requirement === 'member') return true;
  if (requirement === 'professional.self') return access.role !== 'reception';
  return access.permissions.includes(requirement);
}

/** Papel e permissões da pessoa logada. Único ponto do app que responde "esta pessoa pode?". */
export function usePermissions() {
  const account = useQuery(accountQuery);
  return { account, role: account.data?.role, can: (requirement: AccessRequirement) => allows(account.data, requirement) };
}
