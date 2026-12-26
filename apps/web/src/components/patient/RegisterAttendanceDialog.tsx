import type { UseQueryResult } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ChevronRight } from 'lucide-react';
import { QueryError } from '@/components/QueryState';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useFollowupFrozen } from '@/lib/entitlements';
import { isStandaloneCharge } from '@/lib/payments';
import type { Followup, FollowupItem } from '@/lib/schemas';
import { AnamnesisAlerts } from './AnamnesisAlerts';

type OpenSession = { followup: Followup; item: FollowupItem };

/** Sessões contratadas que dá para registrar agora e os acompanhamentos em aberto que ainda não liberam nenhuma. */
export function useOpenSessions(followups: Followup[]): { sessions: OpenSession[]; waiting: Followup[] } {
  const isFrozen = useFollowupFrozen();
  const running = followups.filter((followup) => !isStandaloneCharge(followup) && (followup.status === 'active' || followup.status === 'idle'));
  const released = (followup: Followup) => followup.status === 'active' && !isFrozen(followup.offerType);
  return {
    sessions: running.filter(released).flatMap((followup) => followup.items.filter((item) => !item.cancelledAt && item.sessionsPerformed < item.sessionsTotal).map((item) => ({ followup, item }))),
    waiting: running.filter((followup) => !released(followup)),
  };
}

type RegisterAttendanceDialogProps = OpenSessions & { open: boolean; patientId: string; followups: UseQueryResult<unknown, Error>; onStandalone: () => void; onClose: () => void };
type OpenSessions = ReturnType<typeof useOpenSessions>;

/** "Registrar atendimento" pelo topo: primeiro as sessões já contratadas, para ninguém lançar como avulso o que abate do plano. */
export function RegisterAttendanceDialog({ open, patientId, followups, sessions, waiting, onStandalone, onClose }: RegisterAttendanceDialogProps) {
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="font-[Manrope] text-xl font-bold tracking-tight">Registrar atendimento</DialogTitle>
          <DialogDescription>O que foi feito? A sessão contratada abate do acompanhamento; o avulso é cobrado à parte.</DialogDescription>
        </DialogHeader>
        <AnamnesisAlerts patientId={patientId} />
        <QueryError query={followups} />
        {followups.isPending && <p role="status" className="m-0 text-sm text-foreground-quiet">Carregando os acompanhamentos…</p>}
        <ul className="patient-choices">
          {sessions.map(({ followup, item }) => (
            <li key={item.id}>
              <Link to="/pacientes/$patientId/novo-atendimento/$itemId" params={{ patientId, itemId: item.id }}>
                <span><strong>{item.procedureName}</strong><small>{followup.offerName} · {item.sessionsPerformed} de {item.sessionsTotal} realizadas</small></span>
                <ChevronRight aria-hidden="true" />
              </Link>
            </li>
          ))}
          <li>
            <button type="button" onClick={onStandalone}>
              <span><strong>Atendimento avulso</strong><small>Uma sessão fora de combo ou plano</small></span>
              <ChevronRight aria-hidden="true" />
            </button>
          </li>
        </ul>
        {waiting.length > 0 && <p className="m-0 text-sm text-foreground-quiet">Ainda sem sessões liberadas: {waiting.map(({ offerName }) => offerName).join(', ')}. Veja o motivo na aba Acompanhamentos.</p>}
      </DialogContent>
    </Dialog>
  );
}
