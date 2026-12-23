import './application-map.css';
import { useQuery } from '@tanstack/react-query';
import { MapPin } from 'lucide-react';
import { useState } from 'react';
import { QueryError } from '@/components/QueryState';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { applicationMapQuery } from '@/lib/queries';
import type { ApplicationSummary } from '@/lib/schemas';
import { ApplicationMapView } from './ApplicationMapView';
import { totalsSentence } from './totals';

/** O que foi aplicado num atendimento, numa frase, que abre o mapa só para leitura. `session` diz de qual atendimento é. */
export function ApplicationSummaryButton({ attendanceId, session, summary }: { attendanceId: string; session: string; summary: ApplicationSummary }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="amap-summary-button" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <MapPin aria-hidden="true" /> <span>{totalsSentence(summary)}</span> <b>Ver mapa</b>
      </button>
      {open && (
        <Dialog open onOpenChange={setOpen}>
          <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl">
            <DialogHeader>
              <DialogTitle className="font-[Manrope] text-xl font-bold tracking-tight">Mapa de aplicações</DialogTitle>
              <DialogDescription>{session}</DialogDescription>
            </DialogHeader>
            <SavedMap attendanceId={attendanceId} />
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}

function SavedMap({ attendanceId }: { attendanceId: string }) {
  const map = useQuery(applicationMapQuery(attendanceId));
  if (map.data) return <ApplicationMapView points={map.data.points} />;
  return map.isPending ? <p className="amap-hint" role="status">Carregando o mapa…</p> : <QueryError query={map} />;
}
