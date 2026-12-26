import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Ban, Copy, Eye, MoreHorizontal, Pencil, Plus } from 'lucide-react';
import { useState } from 'react';
import { CrmDialog } from '@/components/crm/CrmDialog';
import { OpenQuoteDialog } from '@/components/quotes/OpenQuoteDialog';
import { QuoteDialog, type QuotePerson, type QuoteStep } from '@/components/quotes/QuoteDialog';
import { QueryError } from '@/components/QueryState';
import { StatusBadge } from '@/components/StatusBadge';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { QUOTES_FEATURE, useEntitlements } from '@/lib/entitlements';
import { civil, count } from '@/lib/finance';
import { currency, dateAndTime, shortDate } from '@/lib/format';
import { paymentText, quotesQuery, quoteStates, stateOf, useCancelQuote, type Quote, type QuoteOwner } from '@/lib/quotes';
import './quotes.css';

type Action = { kind: 'dialog'; step: QuoteStep } | { kind: 'cancel' | 'open'; quote: Quote };
type QuoteSectionProps = {
  owner: QuoteOwner; person: QuotePerson; heading: 'h2' | 'h3'; id: string;
  procedureId?: string | null | undefined;
  /** Paciente arquivado: a lista só mostra. */
  readOnly?: boolean;
  /** Presente enquanto a oportunidade não é de um paciente: sem ele, não há onde abrir o acompanhamento. */
  onConvert?: (() => void) | undefined;
};

/** Os orçamentos de uma oportunidade ou de um paciente. Sem o recurso no plano, a lista continua legível. */
export function QuoteSection({ owner, person, heading: Heading, id, procedureId, readOnly = false, onConvert }: QuoteSectionProps) {
  const query = useQuery(quotesQuery(owner));
  const canWrite = useEntitlements().has(QUOTES_FEATURE) && !readOnly;
  const [action, setAction] = useState<Action | null>(null), [showCancelled, setShowCancelled] = useState(false);
  const close = () => setAction(null);
  const current = (query.data ?? []).filter(({ status }) => status !== 'cancelled'), cancelled = (query.data ?? []).filter(({ status }) => status === 'cancelled');
  const rows = (quotes: Quote[]) => <ul className="quote-rows">{quotes.map((quote) => <QuoteRow key={quote.id} quote={quote} canWrite={canWrite} readOnly={readOnly} onConvert={onConvert} onAction={setAction} />)}</ul>;
  return (
    <section className="quote-section" aria-labelledby={id}>
      <div className="quote-section-head">
        <Heading id={id}>Orçamentos</Heading>
        {!readOnly && <Button type="button" size="sm" variant="outline" onClick={() => setAction({ kind: 'dialog', step: { kind: 'form', from: null, draftId: null } })}><Plus aria-hidden="true" /> Novo orçamento</Button>}
      </div>
      <QueryError query={query} />
      {query.isPending && <p role="status" className="quote-quiet">Carregando orçamentos…</p>}
      {query.isSuccess && current.length === 0 && <p className="quote-quiet">Nenhum orçamento {cancelled.length ? 'valendo' : 'ainda'}.</p>}
      {current.length > 0 && rows(current)}
      {cancelled.length > 0 && <>
        <button type="button" className="text-button quote-more" aria-expanded={showCancelled} onClick={() => setShowCancelled(!showCancelled)}>{showCancelled ? 'Esconder' : 'Ver'} {count(cancelled.length, 'cancelado', 'cancelados')}</button>
        {showCancelled && rows(cancelled)}
      </>}
      {action?.kind === 'dialog' && <QuoteDialog owner={owner} person={person} procedureId={procedureId} start={action.step} onClose={close} />}
      {action?.kind === 'cancel' && <CancelQuoteDialog quote={action.quote} onClose={close} />}
      {action?.kind === 'open' && <OpenQuoteDialog quote={action.quote} personName={person.name} onConvert={onConvert && (() => { close(); onConvert(); })} onClose={close} />}
    </section>
  );
}

function situation({ validUntil, sentAt, acceptedAt, cancelledAt, acceptance, ...quote }: Quote) {
  switch (stateOf(quote)) {
    case 'draft': return 'Ainda não foi enviado.';
    case 'sent': return `Enviado em ${shortDate(sentAt!)}, vale até ${civil(validUntil)}.`;
    case 'expired': return `Venceu em ${civil(validUntil)}${sentAt ? ' sem resposta' : ' sem ser enviado'}.`;
    case 'cancelled': return `Cancelado em ${shortDate(cancelledAt!)}.`;
    default: return `${acceptance?.fullName ?? 'O paciente'} aceitou em ${dateAndTime(acceptedAt!)}.`;
  }
}

function QuoteRow({ quote, canWrite, readOnly, onConvert, onAction }: { quote: Quote; canWrite: boolean; readOnly: boolean; onConvert?: (() => void) | undefined; onAction: (action: Action) => void }) {
  const state = stateOf(quote), { label, tone } = quoteStates[state];
  const form = (draftId: string | null) => onAction({ kind: 'dialog', step: { kind: 'form', from: quote, draftId } });
  const review = (send: boolean) => onAction({ kind: 'dialog', step: { kind: 'review', quote, send } });
  // Um próximo passo por situação; o resto fica no menu.
  const next = !canWrite ? null
    : state === 'draft' ? <Button type="button" size="sm" onClick={() => review(true)}>Conferir e enviar</Button>
      : state === 'sent' ? <Button type="button" size="sm" variant="outline" onClick={() => review(true)}>Enviar de novo</Button>
        : state === 'expired' ? <Button type="button" size="sm" variant="outline" onClick={() => form(quote.status === 'draft' ? quote.id : null)}>Renovar</Button>
          : state !== 'accepted' ? null
            : onConvert ? <Button type="button" size="sm" onClick={onConvert}>Tornar paciente</Button> : <Button type="button" size="sm" onClick={() => onAction({ kind: 'open', quote })}>Abrir acompanhamento</Button>;
  return (
    <li className="quote-row" data-state={state}>
      <div className="quote-row-title"><strong>{quote.offer.name}</strong><StatusBadge tone={tone}>{label}</StatusBadge></div>
      <p><b>{currency(quote.totalCents)}</b> {paymentText(quote.depositCents, quote.installments.items)}</p>
      <p>Nº {quote.number}. {situation(quote)}{state === 'accepted' && onConvert && canWrite && ' Para abrir o acompanhamento, faça antes o cadastro como paciente.'}</p>
      <div className="quote-row-actions">
        {next}
        {quote.followupId && quote.patientId && <Button asChild size="sm" variant="outline"><Link to="/pacientes/$patientId" params={{ patientId: quote.patientId }} search={{ aba: 'acompanhamentos' }}>Ver acompanhamento</Link></Button>}
        {!canWrite ? <>
          <Button type="button" size="sm" variant="outline" onClick={() => review(false)}>Ver orçamento</Button>
          {/* Sem o plano ainda se cancela, para um aceito não prender o cartão nem o cadastro. */}
          {!readOnly && ['draft', 'sent', 'accepted'].includes(quote.status) && <Button type="button" size="sm" variant="ghost" onClick={() => onAction({ kind: 'cancel', quote })}>Cancelar orçamento</Button>}
        </> : (
          <DropdownMenu>
            <DropdownMenuTrigger asChild><Button type="button" size="icon-sm" variant="ghost" className="bg-transparent" aria-label={`Mais opções do orçamento nº ${quote.number}`}><MoreHorizontal aria-hidden="true" /></Button></DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => review(false)}><Eye aria-hidden="true" /> Ver orçamento</DropdownMenuItem>
              {quote.status === 'draft' && <DropdownMenuItem onSelect={() => form(quote.id)}><Pencil aria-hidden="true" /> Editar</DropdownMenuItem>}
              <DropdownMenuItem onSelect={() => form(null)}><Copy aria-hidden="true" /> Fazer outro igual</DropdownMenuItem>
              {['draft', 'sent', 'accepted'].includes(quote.status) && <DropdownMenuItem onSelect={() => onAction({ kind: 'cancel', quote })}><Ban aria-hidden="true" /> Cancelar orçamento</DropdownMenuItem>}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
    </li>
  );
}

const cancelText = {
  draft: 'O rascunho sai da lista e não pode mais ser enviado.',
  sent: 'O link que o paciente recebeu deixa de abrir. Para mudar algo, faça outro igual e envie de novo.',
  accepted: 'O paciente já aceitou. Ao cancelar, o aceite deixa de valer e o link dele não abre mais. Fale com ele antes.',
} as const;

function CancelQuoteDialog({ quote, onClose }: { quote: Quote; onClose: () => void }) {
  const cancel = useCancelQuote();
  return (
    <CrmDialog
      title={`Cancelar o orçamento nº ${quote.number}?`} description={cancelText[quote.status as keyof typeof cancelText]}
      submitLabel="Cancelar orçamento" pendingLabel="Cancelando…" cancelLabel="Voltar" pending={cancel.isPending} error={cancel.error?.message ?? null}
      onSubmit={() => cancel.mutate(quote, { onSuccess: onClose })} onClose={onClose}
    />
  );
}
