import { useQuery } from '@tanstack/react-query';
import { createFileRoute, Link } from '@tanstack/react-router';
import { useState } from 'react';
import { QueryError } from '@/components/QueryState';
import { CashPanel } from '@/components/reception/CashPanel';
import { focusQueueItem, QueueGroup } from '@/components/reception/QueueGroup';
import { ReceiveDialog } from '@/components/reception/ReceiveDialog';
import { useNow } from '@/lib/clock';
import { count } from '@/lib/finance';
import { usePermissions } from '@/lib/permissions';
import { groupQueue, receptionQueueQuery, type QueueItem } from '@/lib/reception';
import '@/components/crm/crm.css';
import '@/components/reception/reception.css';

export const Route = createFileRoute('/_app/recepcao')({ staticData: { access: 'schedule' }, component: Reception });

/** A fila de hoje e, para quem recebe, o caixa. Fica aberta o dia todo no balcão. */
function Reception() {
  const canSeePayments = usePermissions().can('payments');
  return (
    <div className="reception" data-cash={canSeePayments || undefined}>
      <Queue />
      {canSeePayments && <CashPanel />}
    </div>
  );
}

function Queue() {
  const queue = useQuery(receptionQueueQuery), { data } = queue;
  const now = useNow();
  // Aqui, e não na linha: ela troca de grupo se o atendimento for confirmado enquanto se recebe.
  const [receiving, setReceiving] = useState<QueueItem | null>(null);
  if (!data) return <section className="panel" aria-label="Fila de hoje">{queue.isError ? <QueryError query={queue} /> : <p role="status" className="reception-quiet">Carregando a fila de hoje…</p>}</section>;
  const { waiting, scheduled, attended, off } = groupQueue(data.appointments);
  return (
    <div className="reception-queue">
      {queue.isError && <p className="crm-notice" role="status">A fila pode estar desatualizada. {queue.error.message} <button type="button" className="text-button" onClick={() => void queue.refetch()}>Tentar de novo</button></p>}
      <section className="reception-waiting" aria-labelledby="fila-aguardando">
        <QueueGroup id="fila-aguardando" title="Aguardando" items={waiting} now={now} onReceive={setReceiving} empty="Ninguém aguardando agora." />
      </section>
      <section className="panel" aria-labelledby="fila-agendados">
        <QueueGroup id="fila-agendados" title="Agendados" items={scheduled} now={now} onReceive={setReceiving} empty={data.appointments.length ? 'Ninguém mais para chegar hoje.' : <>Nenhum horário marcado para hoje. <Link className="text-button" to="/agenda">Abrir agenda</Link></>} />
      </section>
      {attended.length > 0 && <section className="panel" aria-labelledby="fila-atendidos"><QueueGroup id="fila-atendidos" title="Atendidos" items={attended} now={now} onReceive={setReceiving} /></section>}
      {off.length > 0 && (
        <details className="panel reception-off">
          <summary>{count(off.length, 'falta ou cancelamento', 'faltas e cancelamentos')}</summary>
          <QueueGroup items={off} now={now} onReceive={setReceiving} />
        </details>
      )}
      {receiving && <ReceiveDialog patient={receiving.patient} appointmentId={receiving.id} onClose={() => { setReceiving(null); focusQueueItem(receiving.id); }} />}
    </div>
  );
}
