import { useInfiniteQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useRef, useState } from 'react';
import { FilterPills } from '@/components/finance/PaymentsPanel';
import { QueryError } from '@/components/QueryState';
import { ReceiveDialog } from '@/components/reception/ReceiveDialog';
import { Button } from '@/components/ui/button';
import { civil, count, daysBetween } from '@/lib/finance';
import { currency, offerKinds } from '@/lib/format';
import { receivablesQuery, receivableViews, type ReceivableItem, type ReceivableView } from '@/lib/receivables';
import './receivables.css';

const views: Record<ReceivableView, { label: string; part: 'overdueCents' | 'upcomingCents' | 'undatedCents'; empty: string }> = {
  overdue: { label: 'Em atraso', part: 'overdueCents', empty: 'Ninguém em atraso.' },
  upcoming: { label: 'A vencer', part: 'upcomingCents', empty: 'Nenhuma parcela a vencer.' },
  undated: { label: 'Sem vencimento', part: 'undatedCents', empty: 'Nada a receber sem data combinada.' },
};

function dueText(dueOn: string | null, today: string) {
  if (!dueOn) return null;
  const days = daysBetween(today, dueOn);
  if (days < 0) return `venceu em ${civil(dueOn)}, há ${count(-days, 'dia', 'dias')}`;
  return days === 0 ? 'vence hoje' : `vence em ${civil(dueOn)}`;
}

/** Quem deve, por situação. Os totais da clínica só vêm para quem tem `finance`. */
export function ReceivablesPanel({ view, onView }: { view: ReceivableView; onView: (view: ReceivableView) => void }) {
  const list = useInfiniteQuery(receivablesQuery(view)), { data } = list;
  const [receiving, setReceiving] = useState<ReceivableItem['patient'] | null>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const totals = data?.pages[0]?.totals, items = data?.pages.flatMap((page) => page.items) ?? [];
  // Quem quitou sai da lista, e o botão que abriu o diálogo some com ele.
  const close = () => { setReceiving(null); requestAnimationFrame(() => { if (document.activeElement === document.body) title.current?.focus(); }); };
  return (
    <section className="panel" aria-labelledby="a-receber">
      <div className="panel-header">
        <h2 id="a-receber" ref={title} tabIndex={-1} className="outline-none [word-spacing:.12em]">A receber</h2>
        {totals && <p className="m-0 text-sm text-foreground-quiet"><strong className="text-base text-foreground tabular-nums">{currency(totals.outstandingCents)}</strong> ao todo</p>}
      </div>
      <FilterPills label="Situação do vencimento" options={receivableViews.map((value) => [value, totals ? `${views[value].label}: ${currency(totals[views[value].part])}` : views[value].label] as const)} value={view} onChange={onView} />
      <div className="mt-4">
        {!data && (list.isError ? <QueryError query={list} /> : <p role="status" className="m-0 text-sm text-foreground-quiet">Carregando…</p>)}
        {data && items.length === 0 && (
          <p role="status" className="m-0 text-sm text-foreground-quiet">
            {views[view].empty}{' '}
            {view !== 'undated' && <>Sem data combinada, a cobrança fica em <button type="button" className="text-button text-sm!" onClick={() => onView('undated')}>Sem vencimento</button>.</>}
          </p>
        )}
        {items.length > 0 && (
          <ul className="receivables" aria-label={views[view].label}>
            {items.map((item) => <ReceivableRow key={item.patient.id} item={item} today={data!.pages[0]!.today} onReceive={() => setReceiving(item.patient)} />)}
          </ul>
        )}
        {data && list.isError && <p role="alert" className="mt-4 mb-0 text-sm">A lista pode estar incompleta. {list.error.message} <button type="button" className="text-button" onClick={() => void list.refetch()}>Atualizar a lista</button></p>}
        {list.hasNextPage && <Button type="button" variant="outline" className="mt-4 w-full" disabled={list.isFetching} onClick={() => void list.fetchNextPage()}>{list.isFetchingNextPage ? 'Carregando…' : 'Carregar mais'}</Button>}
      </div>
      {receiving && <ReceiveDialog patient={receiving} onClose={close} />}
    </section>
  );
}

function ReceivableRow({ item: { patient, amountCents, dueOn, followups }, today, onReceive }: { item: ReceivableItem; today: string; onReceive: () => void }) {
  const [only] = followups, single = followups.length === 1, name = patient.name || 'Paciente';
  const when = dueText(dueOn, today);
  return (
    <li>
      <div className="receivables-who">
        <Link to="/pacientes/$patientId" params={{ patientId: patient.id }} search={{ aba: 'financeiro' }}>{name}</Link>
        {single
          ? <p>{offerKinds[only!.offerType]}: {only!.offerName}{when && `, ${when}`}</p>
          : <ul>{followups.map((followup) => { const each = dueText(followup.dueOn, today); return <li key={followup.id}>{offerKinds[followup.offerType]}: {followup.offerName}, {currency(followup.amountCents)}{each && `, ${each}`}</li>; })}</ul>}
      </div>
      <strong className="receivables-amount">{currency(amountCents)}</strong>
      <Button type="button" variant="outline" aria-label={`Receber de ${name}`} onClick={onReceive}>Receber</Button>
    </li>
  );
}
