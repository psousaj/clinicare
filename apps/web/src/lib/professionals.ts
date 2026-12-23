import { useQuery } from '@tanstack/react-query';
import { professionalsQuery } from '@/lib/queries';

export const NO_PROFESSIONAL = 'Sem profissional definido';
export const FORMER_PROFESSIONAL = 'Profissional fora da equipe atual';

/**
 * Quem pode atender e como mostrar quem atendeu. A lista traz só vínculos ativos; o nome de quem saiu da equipe vem no
 * próprio agendamento ou atendimento.
 */
export function useProfessionals() {
  const query = useQuery(professionalsQuery);
  const list = query.data ?? [];
  /** `recorded`: o nome que veio no próprio registro, que vale também para quem saiu da equipe. */
  const nameOf = (userId: string | null | undefined, recorded?: string | null): string => {
    if (!userId) return NO_PROFESSIONAL;
    if (recorded) return recorded;
    const found = list.find((professional) => professional.id === userId);
    if (found) return found.name;
    return query.isSuccess ? FORMER_PROFESSIONAL : query.isError ? 'Não foi possível carregar o nome' : 'Carregando…';
  };
  return { query, list, nameOf };
}
