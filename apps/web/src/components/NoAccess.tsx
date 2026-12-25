import { Link } from '@tanstack/react-router';
import { Lock } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { roleLabels, usePermissions } from '@/lib/permissions';

/** Tela de uma rota que o papel da pessoa não alcança. Aparece no lugar da tela, sem consultar a API. */
export function NoAccess() {
  const { role } = usePermissions();
  return (
    <section className="panel grid justify-items-start gap-3" role="status" aria-label="Sem acesso">
      <div className="section-kicker inline-flex items-center gap-1.5"><Lock className="size-3.5" aria-hidden="true" /> SEM ACESSO</div>
      <h2 className="m-0">Seu perfil não abre esta tela</h2>
      <p className="m-0 text-sm text-muted-foreground">
        {role ? `Você entrou com o perfil ${roleLabels[role]}. ` : ''}Se precisar desta área, peça a um administrador da clínica para mudar o seu perfil.
      </p>
      <Button asChild variant="outline"><Link to="/">Voltar para a visão geral</Link></Button>
    </section>
  );
}
