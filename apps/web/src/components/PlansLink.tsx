import { Link } from '@tanstack/react-router';
import { usePermissions } from '@/lib/permissions';

/** Saída de um aviso de plano: só quem gerencia a clínica contrata; os demais são orientados a falar com quem pode. */
export function PlansLink() {
  const { can, account } = usePermissions();
  if (can('clinic.manage')) return <Link className="underline" to="/planos-saas">Conheça os planos</Link>;
  return account.data ? <span>Fale com um administrador da clínica.</span> : null;
}
