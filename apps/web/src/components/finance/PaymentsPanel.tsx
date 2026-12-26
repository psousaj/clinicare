import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { QrCode, ReceiptText, Search } from 'lucide-react';
import { useId, useState } from 'react';
import { PaymentDialog } from '@/components/dialogs';
import { ChargeSchedule } from '@/components/finance/ChargeSchedule';
import { PixChargeDialog } from '@/components/pix/PixChargeDialog';
import { QueryError } from '@/components/QueryState';
import { StandardPlanNotice } from '@/components/StandardPlanNotice';
import { StatusBadge } from '@/components/StatusBadge';
import { Button } from '@/components/ui/button';
import { offerFeature, useEntitlements } from '@/lib/entitlements';
import { count, paymentMethodText } from '@/lib/finance';
import { currency, offerKinds, shortDate } from '@/lib/format';
import { followupBalance, isStandaloneCharge, useCanChargePix } from '@/lib/payments';
import { usePermissions } from '@/lib/permissions';
import { followupsQuery, patientsQuery } from '@/lib/queries';
import type { Followup } from '@/lib/schemas';
import { cn } from '@/lib/utils';

export const paymentFilters = ['all', 'pending', 'paid'] as const;
export type PaymentFilter = (typeof paymentFilters)[number];
const filterLabels: Record<PaymentFilter, string> = { all: 'Todos', pending: 'Em aberto', paid: 'Quitados' };
const PAGE = 30, RECENT_PAYMENTS = 2;

const plain = (text: string) => text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
/** O que falta receber. O que foi cancelado não recebe mais nada, então não deve. */
export const dueOf = (followup: Followup) => followup.status === 'cancelled' ? 0 : followupBalance(followup)?.due ?? 0;
export const receivedOf = (followup: Followup) => followupBalance(followup)?.received ?? 0;

function situation(followup: Followup) {
  if (followup.status === 'cancelled') return { tone: 'danger', label: 'Cancelado' } as const;
  if (dueOf(followup) > 0) return receivedOf(followup) > 0 ? { tone: 'warning', label: 'Parcial' } as const : { tone: 'neutral', label: 'Pendente' } as const;
  // Evento sem nada realizado ainda não tem o que cobrar.
  return followup.priceCents === 0 ? { tone: 'neutral', label: 'Nada a cobrar' } as const : { tone: 'success', label: 'Quitado' } as const;
}

type PaymentsPanelProps = { q: string; filter: PaymentFilter; onSearch: (next: { q?: string; filter?: PaymentFilter }) => void };

/** Recebimentos: o saldo de cada acompanhamento e de cada avulso realizado, cobrar, registrar e emitir recibo. Os totais da clínica são só de quem tem `finance`. */
export function PaymentsPanel({ q, filter, onSearch }: PaymentsPanelProps) {
  const followups = useQuery(followupsQuery), patients = useQuery(patientsQuery);
  const { has } = useEntitlements();
  const { can } = usePermissions();
  const [paymentFollowup, setPaymentFollowup] = useState<Followup | null>(null);
  const [pixFollowupId, setPixFollowupId] = useState<string | null>(null);
  const [limit, setLimit] = useState(PAGE);
  const people = new Map((patients.data ?? []).map((patient) => [patient.id, patient]));
  // Sem os pagamentos na resposta não há saldo a calcular: a linha não entra na lista.
  const entries = (followups.data ?? []).filter((entry) => followupBalance(entry) !== null);
  // Pelo id, para o diálogo acompanhar o saldo quando a lista recarrega.
  const pixFollowup = entries.find(({ id }) => id === pixFollowupId);
  const anyDue = entries.some((entry) => dueOf(entry) > 0);
  const words = plain(q).split(/\s+/).filter(Boolean), digits = q.replace(/\D/g, '');
  const found = entries.filter((entry) => {
    const patient = people.get(entry.patientId), name = plain(patient?.fullName ?? '');
    const byPhone = digits.length >= 4 && !!patient?.phone?.replace(/\D/g, '').includes(digits);
    if (!byPhone && !words.every((word) => name.includes(word))) return false;
    return filter === 'all' || (filter === 'pending' ? dueOf(entry) > 0 : situation(entry).label === 'Quitado');
  });
  const search = (next: { q?: string; filter?: PaymentFilter }) => { setLimit(PAGE); onSearch(next); };

  return (
    <section className="panel" aria-label="Recebimentos">
      <div className="panel-header"><h2>Recebimentos</h2></div>
      <QueryError query={followups} />
      <QueryError query={patients} />
      {followups.isPending && <p role="status" className="text-sm text-foreground-quiet">Carregando recebimentos…</p>}
      {followups.isSuccess && entries.length === 0 && (
        <p className="m-0 text-sm text-foreground-quiet">Nada para receber ainda. {can('clinical') ? 'Inicie um acompanhamento ou realize um atendimento avulso, e a cobrança aparece aqui.' : 'A cobrança aparece aqui quando quem atende iniciar um acompanhamento ou realizar um atendimento avulso.'}</p>
      )}
      {entries.length > 0 && (
        <>
          {can('finance') && <ClinicTotals entries={entries} />}
          <div className="mb-4 flex flex-wrap items-center gap-3">
            <label className="search-box mb-0 min-w-0 flex-[1_1_16rem]">
              <Search size={16} aria-hidden="true" />
              <input type="search" aria-label="Buscar paciente" value={q} onChange={(event) => search({ q: event.target.value })} placeholder="Buscar paciente por nome ou telefone" className="min-w-0" />
            </label>
            <FilterPills label="Filtrar recebimentos" options={paymentFilters.map((value) => [value, filterLabels[value]] as const)} value={filter} onChange={(value) => search({ filter: value })} />
          </div>
          {anyDue && !has('finance.pix_charge') && <div className="mb-4"><StandardPlanNotice feature="finance.pix_charge" upsell="Cobrar no Pix com QR e copia e cola está disponível no Standard e no Pró." /></div>}
          <p role="status" className="sr-only">{count(found.length, 'resultado', 'resultados')}</p>
          {found.length === 0 && (
            <p className="m-0 text-sm text-foreground-quiet">
              {q.trim() ? `Nada encontrado para “${q.trim()}”${filter === 'all' ? '' : ' neste filtro'}. ` : 'Nada neste filtro. '}
              <button type="button" className="text-button" onClick={() => search({ q: '', filter: 'all' })}>Ver todos</button>
            </p>
          )}
          <ul className="m-0 grid list-none p-0">
            {found.slice(0, limit).map((followup) => (
              <ChargeRow
                key={followup.id} followup={followup} detail={`${offerKinds[followup.offerType]}: ${followup.offerName}${isStandaloneCharge(followup) && followup.completedAt ? `, ${shortDate(followup.completedAt)}` : ''}`} heading={people.get(followup.patientId)?.fullName ?? (patients.isPending ? 'Carregando…' : 'Paciente fora do cadastro ativo')}
                onPay={() => setPaymentFollowup(followup)} onCharge={() => setPixFollowupId(followup.id)}
              />
            ))}
          </ul>
          {found.length > limit && <Button type="button" variant="outline" className="mt-4 w-full" onClick={() => setLimit(limit + PAGE)}>Mostrar mais {Math.min(PAGE, found.length - limit)}</Button>}
        </>
      )}
      {pixFollowup && <PixChargeDialog key={pixFollowup.id} followup={pixFollowup} onClose={() => setPixFollowupId(null)} />}
      <PaymentDialog followup={paymentFollowup} onClose={() => setPaymentFollowup(null)} />
    </section>
  );
}

function ClinicTotals({ entries }: { entries: Followup[] }) {
  return (
    <dl aria-label="Totais da clínica" className="m-0 mb-4 flex flex-wrap gap-x-8 gap-y-2 border-b border-border pb-4 text-sm">
      <div className="flex flex-wrap items-baseline gap-2"><dt className="text-foreground-quiet">A receber hoje</dt><dd className="m-0 text-base font-bold tabular-nums">{currency(entries.reduce((sum, entry) => sum + dueOf(entry), 0))}</dd></div>
      <div className="flex flex-wrap items-baseline gap-2"><dt className="text-foreground-quiet">Já recebido, em todos os meses</dt><dd className="m-0 text-base font-bold tabular-nums">{currency(entries.reduce((sum, entry) => sum + receivedOf(entry), 0))}</dd></div>
    </dl>
  );
}

export function FilterPills<T extends string>({ label, options, value, onChange }: { label: string; options: ReadonlyArray<readonly [T, string]>; value: T; onChange: (value: T) => void }) {
  return (
    <div className="flex flex-wrap gap-2" role="group" aria-label={label}>
      {options.map(([option, text]) => (
        <button key={option} type="button" aria-pressed={value === option} onClick={() => onChange(option)} className={cn('min-h-9 rounded-full border border-solid px-3 py-1.5 text-sm transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none', value === option ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-card text-foreground hover:bg-muted')}>{text}</button>
      ))}
    </div>
  );
}

/** Uma cobrança: situação, valores, pagamentos com recibo e as ações de receber. */
export function ChargeRow({ followup, heading, detail, readOnly = false, onPay, onCharge }: { followup: Followup; heading: string; detail?: string; readOnly?: boolean; onPay: () => void; onCharge: () => void }) {
  const { has, isPending, isError } = useEntitlements();
  const canCharge = useCanChargePix()(followup);
  const title = useId();
  const due = dueOf(followup), { tone, label } = situation(followup);
  const requires = offerFeature(followup.offerType);
  const frozen = !isPending && !isError && requires !== null && !has(requires);
  return (
    <li className="min-w-0 border-0 border-t border-solid border-border py-4 first:border-t-0 first:pt-0 last:pb-0">
      <article aria-labelledby={title} className="grid min-w-0 gap-3">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 id={title} className="m-0 text-[15px] font-semibold wrap-anywhere">{heading}</h3>
            {detail && <p className="m-0 mt-0.5 text-sm text-foreground-quiet wrap-anywhere">{detail}</p>}
          </div>
          <StatusBadge tone={tone}>{label}</StatusBadge>
        </div>
        <dl className="m-0 grid grid-cols-3 gap-3 sm:max-w-xl">
          <Amount label={followup.offerType === 'event' ? 'Realizado' : 'Valor total'} cents={followup.priceCents} />
          <Amount label="Recebido" cents={receivedOf(followup)} />
          <Amount label="Falta receber" cents={due} strong={due > 0} />
        </dl>
        <ChargeSchedule followup={followup} readOnly={readOnly} />
        <PaymentList followup={followup} />
        {due > 0 && !readOnly && (
          <div className="flex flex-wrap items-center gap-2">
            {frozen
              ? <span className="text-sm text-foreground-quiet">{followup.offerType === 'event' ? 'Congelado: financeiro de eventos disponível no Pró' : 'Congelado no plano Free'}</span>
              : (
                <>
                  {canCharge && <Button type="button" size="sm" aria-label={`Cobrar no Pix: ${followup.offerName}`} aria-describedby={title} onClick={onCharge}><QrCode aria-hidden="true" /> Cobrar no Pix</Button>}
                  <Button type="button" size="sm" variant="outline" aria-describedby={title} disabled={isPending || isError} onClick={onPay}>Registrar pagamento</Button>
                </>
              )}
          </div>
        )}
      </article>
    </li>
  );
}

const Amount = ({ label, cents, strong = false }: { label: string; cents: number; strong?: boolean }) => (
  <div className="min-w-0">
    <dt className="text-xs text-foreground-quiet">{label}</dt>
    <dd className={cn('m-0 mt-0.5 tabular-nums', strong ? 'text-[15px] font-bold' : 'text-sm font-medium')}>{currency(cents)}</dd>
  </div>
);

/** Pagamentos de uma cobrança, do mais recente para o mais antigo, cada um com o seu recibo. */
function PaymentList({ followup }: { followup: Followup }) {
  const [expanded, setExpanded] = useState(false);
  const payments = (followup.payments ?? []).filter((payment) => payment.id && payment.receivedAt).sort((a, b) => b.receivedAt!.localeCompare(a.receivedAt!));
  if (!payments.length) return null;
  const hidden = payments.length - RECENT_PAYMENTS;
  return (
    <div className="rounded-lg bg-muted/60 px-3 py-1">
      <ul aria-label={`Pagamentos de ${followup.offerName}`} className="m-0 grid list-none p-0">
        {(expanded ? payments : payments.slice(0, RECENT_PAYMENTS)).map((payment) => (
          <li key={payment.id} className="flex min-h-10 items-center gap-3 text-sm">
            <span className="min-w-0 flex-1 wrap-anywhere"><strong className="font-semibold tabular-nums">{currency(payment.amountCents)}</strong> <span className="text-foreground-quiet">em {shortDate(payment.receivedAt!)}, {paymentMethodText(payment.method ?? '', payment.installments)}</span></span>
            <Button asChild variant="ghost" size="sm" className="shrink-0">
              <Link to="/financeiro/recibo/$paymentId" params={{ paymentId: payment.id! }} preload={false} aria-label={`Recibo de ${currency(payment.amountCents)}, ${shortDate(payment.receivedAt!)}`}><ReceiptText aria-hidden="true" /> Recibo</Link>
            </Button>
          </li>
        ))}
      </ul>
      {hidden > 0 && <button type="button" className="text-button mb-1" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{expanded ? 'Mostrar só os últimos' : `Ver mais ${count(hidden, 'pagamento', 'pagamentos')}`}</button>}
    </div>
  );
}
