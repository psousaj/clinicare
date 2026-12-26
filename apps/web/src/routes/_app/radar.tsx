import { skipToken, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, Link } from '@tanstack/react-router';
import { LockKeyhole } from 'lucide-react';
import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { z } from 'zod';
import { QueryError } from '@/components/QueryState';
import { RecoveredDialog } from '@/components/recovery/RecoveredDialog';
import { RecoveryNotice } from '@/components/recovery/RecoveryNotice';
import { RecoveryRow } from '@/components/recovery/RecoveryRow';
import { StandardPlanNotice } from '@/components/StandardPlanNotice';
import { Button } from '@/components/ui/button';
import { useEntitlements } from '@/lib/entitlements';
import { clinicMonth, count, monthNameFrom } from '@/lib/finance';
import { currency } from '@/lib/format';
import { usePermissions } from '@/lib/permissions';
import { proceduresQuery, RECOVERY_MAX_ITEMS, recoveryQuery, useRecoveryAction, useUndoRecoveryAction } from '@/lib/queries';
import { RECENT_CONTACTS, radarViews, type RadarView } from '@/lib/recovery';
import { RECOVERY_TYPES, type Recovery, type RecoveryItem } from '@/lib/schemas';
import '@/components/crm/crm.css';
import '@/components/recovery/recovery.css';

export const Route = createFileRoute('/_app/radar')({
  staticData: { access: 'crm' },
  // No endereço: o painel do dia abre a lista certa, e ela continua aberta se o celular recarregar na volta do WhatsApp.
  validateSearch: z.object({ lista: z.enum([...RECOVERY_TYPES, RECENT_CONTACTS]).optional().catch(undefined) }),
  component: RadarPage,
});

function RadarPage() {
  return useEntitlements().has('crm.recovery') ? <Radar /> : <RecoveryNotice />;
}

const FIRST_ITEMS = 20;
const allViews: RadarView[] = [...RECOVERY_TYPES, RECENT_CONTACTS];
type Done = { id: string; text: string };
const doneKey = ['recovery-done'];

function viewOf(radar: Recovery, view: RadarView) {
  if (view === RECENT_CONTACTS) return { available: true, total: radar.recentContacts.total, items: radar.recentContacts.items, list: undefined };
  const list = radar.lists.find(({ type }) => type === view);
  return { available: list?.available ?? false, total: list?.total ?? 0, items: list?.items ?? [], list };
}

function Radar() {
  const { lista } = Route.useSearch();
  const navigate = Route.useNavigate();
  const queryClient = useQueryClient();
  const [limit, setLimit] = useState(FIRST_ITEMS);
  const radar = useQuery(recoveryQuery(limit));
  // Item recuperado ou dispensado some das listas, e a API não o devolve mais: o que foi feito fica à mão para desfazer
  // enquanto o sistema estiver aberto, mesmo trocando de tela.
  const done = useQuery<Done[]>({ queryKey: doneKey, queryFn: skipToken, gcTime: Infinity }).data ?? [];
  const setDone = (update: (list: Done[]) => Done[]) => queryClient.setQueryData<Done[]>(doneKey, (list = []) => update(list));
  const act = useRecoveryAction(), undo = useUndoRecoveryAction();
  const [recovering, setRecovering] = useState<RecoveryItem | null>(null);
  // Sem lista no endereço, abre na primeira que tem alguém, e fica nela: esvaziar a lista não pode trocar a tela.
  const [start, setStart] = useState<RadarView | null>(null);
  // Uma lista que a API não mandou não aparece: não é o mesmo que indisponível no plano.
  const views = allViews.filter((view) => view === RECENT_CONTACTS || !radar.data || radar.data.lists.some(({ type }) => type === view));
  if (radar.data && !start) setStart(views.find((view) => viewOf(radar.data, view).total > 0) ?? views[0]!);
  const view = (lista && views.includes(lista) ? lista : start) ?? views[0]!;
  const title = useRef<HTMLHeadingElement>(null);
  const busy = act.isPending || undo.isPending;
  const { data } = radar;

  if (!data) return <section className="panel">{radar.isError ? <QueryError query={radar} /> : <p role="status" className="m-0 text-sm text-foreground-quiet">Carregando o radar…</p>}</section>;

  const { available, total, items, list } = viewOf(data, view);
  const focusTitle = () => requestAnimationFrame(() => title.current?.focus());
  // Dos chamados recentes, a ação vale para a ocorrência em que a pessoa foi chamada.
  const reference = (item: RecoveryItem) => ({ key: item.key, ...(item.contactId && { contactId: item.contactId }) });

  async function contacted(item: RecoveryItem) {
    try { await act.mutateAsync({ key: item.key, action: 'contacted' }); toast.success(`Chamado registrado: ${item.person.name}.`); } catch (error) { toast.error((error as Error).message); }
  }
  async function dismissed(item: RecoveryItem) {
    try {
      const { id } = await act.mutateAsync({ ...reference(item), action: 'dismissed' });
      setDone((entries) => [{ id, text: `${item.person.name}: dispensado, volta em 30 dias se ainda for o caso` }, ...entries.filter((entry) => entry.id !== id)]);
      toast.success(`${item.person.name} sai do radar por 30 dias.`, { action: { label: 'Desfazer', onClick: () => void undoAction(id, item.person.name) } });
      focusTitle();
    } catch (error) { toast.error((error as Error).message); }
  }
  async function recovered(item: RecoveryItem, valueCents: number) {
    const { id } = await act.mutateAsync({ ...reference(item), action: 'recovered', valueCents });
    setDone((entries) => [{ id, text: `${item.person.name}: recuperado, ${currency(valueCents)}` }, ...entries.filter((entry) => entry.id !== id)]);
    toast.success(`${currency(valueCents)} recuperados com ${item.person.name}.`);
  }
  async function undoAction(id: string, name?: string) {
    try {
      await undo.mutateAsync(id);
      toast.success(name ? `Desfeito: ${name}.` : 'Desfeito.');
      setDone((entries) => entries.filter((entry) => entry.id !== id));
    } catch (error) { toast.error((error as Error).message); }
  }

  const { month, valueCents, count: times } = data.recovered;
  const waiting = data.recentContacts.total;
  return (
    <div>
      <div className="radar-month">
        <p><strong>{currency(valueCents)}</strong> {times ? `recuperados em ${monthNameFrom(month, clinicMonth())}, em ${count(times, 'caso', 'casos')}` : `recuperado em ${monthNameFrom(month, clinicMonth())}. Marque Recuperado quando a pessoa voltar, e o valor soma aqui.`}</p>
        {waiting > 0 && view !== RECENT_CONTACTS && <p><Link className="text-button" to="/radar" search={{ lista: RECENT_CONTACTS }}>{waiting === 1 ? '1 pessoa chamada já saiu das listas. Deu certo?' : `${waiting} pessoas chamadas já saíram das listas. Deu certo?`}</Link></p>}
      </div>
      {radar.isError && <p className="crm-notice" role="status">Não foi possível atualizar o radar. {radar.error.message} <button type="button" className="text-button" onClick={() => void radar.refetch()}>Tentar novamente</button></p>}

      <div className="radar-views" role="group" aria-label="Listas do radar">
        {views.map((option) => {
          const { available: open, total: amount } = viewOf(data, option);
          return (
            <button key={option} type="button" className="radar-view" aria-pressed={view === option} onClick={() => void navigate({ search: { lista: option }, replace: true })}>
              {radarViews[option].label} {open ? <strong>{amount}</strong> : <LockKeyhole size={15} role="img" aria-label="Indisponível" />}
            </button>
          );
        })}
      </div>

      <section className="panel radar-panel" aria-labelledby="radar-title">
        <h2 id="radar-title" ref={title} tabIndex={-1}>{radarViews[view].label}</h2>
        <p>{radarViews[view].about}</p>
        {!available
          ? <div className="mt-4"><StandardPlanNotice feature="crm.pipeline" upsell="Esta lista vem do quadro de Oportunidades, que está disponível no Pró." unavailable="Esta lista vem do quadro de Oportunidades, que não está disponível para esta clínica. Fale com o suporte." /></div>
          : total === 0 ? <EmptyList view={view} />
            : (
              <ul className="radar-list" aria-label={radarViews[view].label}>
                {items.map((item) => (
                  <RecoveryRow
                    key={item.contactId ?? item.key} item={item} clinicName={data.clinicName} day={list?.confirmationDay} withLink={!!list?.confirmationLinkAvailable} busy={busy}
                    onContacted={() => void contacted(item)} onRecovered={() => setRecovering(item)} onDismissed={() => void dismissed(item)} onUndo={() => void undoAction(item.lastAction!.id, item.person.name)}
                  />
                ))}
              </ul>
            )}
        {total > items.length && items.length > 0 && (limit < RECOVERY_MAX_ITEMS
          ? <Button type="button" variant="outline" className="mt-4 w-full" disabled={radar.isFetching} onClick={() => setLimit(RECOVERY_MAX_ITEMS)}>{radar.isPlaceholderData ? 'Carregando…' : `Ver mais ${Math.min(total, RECOVERY_MAX_ITEMS) - items.length}`}</Button>
          : <p className="mt-4!">Mostrando {items.length} de {total}. Os próximos aparecem conforme você resolve estes.</p>)}
      </section>

      {done.length > 0 && (
        <section className="panel radar-done" aria-label="Feito agora">
          <h2>Feito agora</h2>
          <ul>{done.map(({ id, text }) => <li key={id}>{text} <button type="button" className="text-button" disabled={busy} aria-label={`Desfazer. ${text}`} onClick={() => void undoAction(id)}>Desfazer</button></li>)}</ul>
        </section>
      )}
      {recovering && <RecoveredDialog item={recovering} pending={act.isPending} onConfirm={(cents) => recovered(recovering, cents)} onClose={() => setRecovering(null)} onCloseAutoFocus={(event) => { event.preventDefault(); focusTitle(); }} />}
    </div>
  );
}

const emptyTexts: Record<Exclude<RadarView, 'overdue_return'>, string> = {
  no_show_risk: 'Ninguém a lembrar: não há horário sem confirmação no próximo dia de agenda.',
  overdue_installment: 'Ninguém com parcela atrasada.',
  open_balance: 'Nenhum saldo sem data: o que as sessões feitas deixaram a receber já foi pago ou tem vencimento combinado.',
  stale_quote: 'Nenhum orçamento parado. As conversas estão andando.',
  chamados: 'Ninguém aqui por enquanto. Quem você chamar e depois marcar horário, pagar ou confirmar aparece nesta lista para você dizer o que deu certo.',
};

function EmptyList({ view }: { view: RadarView }) {
  return view === 'overdue_return' ? <EmptyReturns /> : <p className="radar-empty">{emptyTexts[view]}</p>;
}

/** Sem prazo de retorno em nenhum procedimento, a lista nunca enche: diz onde configurar. */
function EmptyReturns() {
  const procedures = useQuery(proceduresQuery);
  const canEdit = usePermissions().can('catalog.write');
  const configured = (procedures.data ?? []).filter((procedure) => procedure.active !== false && procedure.returnIntervalDays);
  if (procedures.isPending) return <p className="radar-empty" role="status">Conferindo os prazos de retorno…</p>;
  if (configured.length) return <p className="radar-empty">Ninguém passou do prazo de voltar. {count(configured.length, 'procedimento avisa', 'procedimentos avisam')} o retorno: {new Intl.ListFormat('pt-BR').format(configured.slice(0, 4).map(({ name }) => name))}{configured.length > 4 && ', entre outros'}.</p>;
  return (
    <div className="radar-empty grid justify-items-start gap-3">
      <p className="m-0">Esta lista ainda não sabe quem deveria voltar. Em cada procedimento, preencha “Avisar retorno depois de quantos dias”.{!canEdit && ' Quem altera o catálogo é um administrador da clínica.'}</p>
      {canEdit && <Button asChild variant="outline"><Link to="/procedimentos" search={{ aba: 'procedimentos', status: 'ativos' }}>Escolher um procedimento</Link></Button>}
    </div>
  );
}
