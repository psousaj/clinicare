import { useQuery } from '@tanstack/react-query';
import { professionalsQuery } from '@/lib/queries';

export const NO_PROFESSIONAL = 'Sem profissional definido';
export const FORMER_PROFESSIONAL = 'Profissional fora da equipe atual';

/**
 * Quem pode atender e como mostrar quem atendeu. A API lista só vínculos ativos: um registro antigo pode apontar para
 * quem saiu da equipe (ou deixou de atender), e aí o nome não vem.
 */
export function useProfessionals() {
  const query = useQuery(professionalsQuery);
  const list = query.data ?? [];
  const nameOf = (userId: string | null | undefined): string => {
    if (!userId) return NO_PROFESSIONAL;
    const found = list.find((professional) => professional.id === userId);
    if (found) return found.name;
    return query.isSuccess ? FORMER_PROFESSIONAL : query.isError ? 'Não foi possível carregar o nome' : 'Carregando…';
  };
  return { query, list, nameOf };
}
