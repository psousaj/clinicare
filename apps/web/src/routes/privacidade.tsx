import { PRIVACY_POLICY, privacyPolicy } from '@clinicare/config/legal';
import { useQuery } from '@tanstack/react-query';
import { createFileRoute } from '@tanstack/react-router';
import { z } from 'zod';
import { LegalFrame, LegalPage } from '@/components/LegalPage';
import { Button } from '@/components/ui/button';
import { ApiError } from '@/lib/api';
import { clinicIdentificationQuery } from '@/lib/queries';

// O roteador lê como número um endereço de site só com algarismos.
export const Route = createFileRoute('/privacidade')({
  validateSearch: z.object({ clinica: z.union([z.string(), z.number().transform(String)]).optional().catch(undefined) }),
  component: PrivacyPage,
});

function PrivacyPage() {
  const { clinica } = Route.useSearch();
  return clinica ? <ClinicPolicy key={clinica} clinic={clinica} /> : <LegalPage document={PRIVACY_POLICY} />;
}

/** A política com os dados da clínica. Clínica que não existe mostra a geral; falha também, mas diz que falta algo. */
function ClinicPolicy({ clinic }: { clinic: string }) {
  const { data, error, isPending, isFetching, refetch } = useQuery(clinicIdentificationQuery(clinic));
  if (isPending) return <LegalFrame><p role="status" className="m-0 text-base">Abrindo a política…</p></LegalFrame>;
  const failed = error && !(error instanceof ApiError && error.status === 404);
  return (
    <LegalPage
      document={data ? privacyPolicy(data) : PRIVACY_POLICY}
      notice={failed && (
        <div role="alert" className="mt-6 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-solid border-border bg-white p-4 text-[15px]">
          <p className="min-w-0 flex-1 basis-60">Não conseguimos carregar os dados da clínica agora. Esta é a versão geral da política.</p>
          <Button type="button" variant="outline" disabled={isFetching} onClick={() => { void refetch(); }}>{isFetching ? 'Tentando…' : 'Tentar de novo'}</Button>
        </div>
      )}
    />
  );
}
