import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, X } from 'lucide-react';
import { useId, useState, type FormEvent } from 'react';
import { FormField, useFieldErrors } from '@/components/FormField';
import { QueryError } from '@/components/QueryState';
import { Button } from '@/components/ui/button';
import { DialogFooter } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Textarea } from '@/components/ui/textarea';
import { useEntitlements } from '@/lib/entitlements';
import { civil, clinicToday, dayAfter } from '@/lib/finance';
import { currency } from '@/lib/format';
import { reaisInput } from '@/lib/money';
import { usePermissions } from '@/lib/permissions';
import { comboOutOfValidity, comboPriceCents, hiddenCombosText, minSessionsOf } from '@/lib/planOffers';
import { useProfessionals } from '@/lib/professionals';
import { combosQuery, keys, plansQuery, proceduresQuery } from '@/lib/queries';
import { DEFAULT_VALID_DAYS, errorCode, installmentLimit, MAX_PROCEDURES, MAX_VALID_DAYS, MESSAGE_MAX, parseAmount, paymentText, previewInstallments, suggestedFirstDue, useSaveQuote, type Quote, type QuoteKind, type QuoteOffer, type QuoteOwner } from '@/lib/quotes';
import { cn } from '@/lib/utils';

const kindLabels: Record<QuoteKind, string> = { procedures: 'Procedimentos', combo: 'Combo', plan: 'Plano' };
const MAIN = ['offer', 'discount', 'professional'] as const, CONDITIONS = ['deposit', 'count', 'firstDueOn', 'validUntil', 'message'] as const;
const FIELDS = [...MAIN, ...CONDITIONS];
const amountText = (cents: number) => cents ? reaisInput(cents) : '';

type QuoteFormProps = {
  owner: QuoteOwner;
  /** De onde vêm os valores: o rascunho em edição, ou o orçamento que está sendo refeito. */
  from: Quote | null;
  /** Rascunho a regravar; `null` cria outro. */
  draftId: string | null;
  /** Procedimento de interesse da oportunidade, já escolhido em um orçamento novo. */
  procedureId?: string | null | undefined;
  onSaved: (quote: Quote) => void;
  onCancel: () => void;
};

/** O que vai, o desconto e quem atende; o resto tem padrão e fica em Condições. */
export function QuoteForm({ owner, from, draftId, procedureId, onSaved, onCancel }: QuoteFormProps) {
  const today = clinicToday();
  const { has } = useEntitlements();
  const client = useQueryClient();
  const save = useSaveQuote(owner);
  const { form, errors, clear, show } = useFieldErrors(FIELDS);
  const kinds = (['procedures', 'combo', 'plan'] as const).filter((kind) => kind === 'procedures' || has(kind === 'combo' ? 'catalog.combos' : 'catalog.clinical_plans'));
  const procedures = useQuery(proceduresQuery), combos = useQuery({ ...combosQuery, enabled: kinds.includes('combo') }), plans = useQuery({ ...plansQuery, enabled: kinds.includes('plan') });

  const [kind, setKind] = useState<QuoteKind>(from?.offer.kind ?? 'procedures');
  const [offerId, setOfferId] = useState(from?.offer.id ?? '');
  const [items, setItems] = useState(() => from?.offer.kind === 'procedures' ? from.offer.items.map((item) => ({ procedureId: item.procedureId, sessions: String(item.sessions) })) : procedureId ? [{ procedureId, sessions: '' }] : []);
  const [discount, setDiscount] = useState(() => amountText(from?.discountCents ?? 0));
  const [deposit, setDeposit] = useState(() => amountText(from?.depositCents ?? 0));
  const [count, setCount] = useState(() => String(from?.installments.count || 1));
  // Um orçamento refeito, ou um rascunho que venceu, começa com datas novas.
  const keepsDates = !!draftId && !!from && from.validUntil >= today;
  const [validUntil, setValidUntil] = useState(() => keepsDates ? from.validUntil : dayAfter(today, DEFAULT_VALID_DAYS));
  /** `null` enquanto ninguém escolhe: acompanha a validade e a entrada. A data padrão gravada no rascunho não conta como escolha. */
  const [pickedDue, setPickedDue] = useState(() => {
    const saved = keepsDates ? from.installments.firstDueOn : null;
    return saved && saved >= from!.validUntil && saved !== suggestedFirstDue(from!.validUntil, !!from!.depositCents, today) ? saved : null;
  });
  const [message, setMessage] = useState(from?.message ?? '');
  const [pickedProfessional, setPickedProfessional] = useState<string | null>(null);
  const [open, setOpen] = useState(false), [refusal, setRefusal] = useState<string | null>(null);
  const conditionsId = useId();

  const { query: team, list: professionals } = useProfessionals();
  const selfId = usePermissions().account.data?.user.id;
  const known = (id: string | null | undefined) => professionals.some((professional) => professional.id === id) ? id! : '';
  const professionalId = pickedProfessional ?? (known(from?.professional.userId) || (professionals.length === 1 ? professionals[0]!.id : known(selfId)));

  // Catálogo e conta

  const activeProcedures = (procedures.data ?? []).filter((procedure) => procedure.active !== false);
  const offers = kind === 'combo'
    ? (combos.data ?? []).filter((combo) => combo.active !== false && !comboOutOfValidity(combo, today)).map((combo) => ({ id: combo.id, name: combo.name, cents: comboPriceCents(combo) }))
    : (plans.data ?? []).filter((plan) => plan.active !== false).map((plan) => ({ id: plan.id, name: plan.name, cents: plan.priceCents }));
  const hiddenCombos = kind === 'combo' ? hiddenCombosText(combos.data ?? []) : null;
  const offer = offers.find(({ id }) => id === offerId);
  // Um procedimento que saiu do catálogo some daqui, e quem monta escolhe outro.
  const lines = items.flatMap((item) => {
    const procedure = activeProcedures.find(({ id }) => id === item.procedureId);
    if (!procedure) return [];
    const text = item.sessions || String(minSessionsOf(procedure)), sessions = Number(text);
    return [{ procedure, text, sessions: Number.isInteger(sessions) && sessions >= minSessionsOf(procedure) && sessions <= 999 ? sessions : null }];
  });
  const catalog = kind === 'procedures' ? procedures : kind === 'combo' ? combos : plans;
  const subtotal = kind === 'procedures' ? lines.reduce((sum, { procedure, sessions }) => sum + procedure.priceCents * (sessions ?? 0), 0) : offer?.cents ?? 0;
  const discountCents = parseAmount(discount, subtotal);
  const total = discountCents !== null && discountCents < subtotal ? subtotal - discountCents : null;
  const depositCents = parseAmount(deposit, total ?? 0);
  const rest = total !== null && depositCents !== null ? Math.max(total - depositCents, 0) : null;
  const firstDueOn = pickedDue ?? suggestedFirstDue(validUntil, !!depositCents, today);
  // O aceite pode chegar até o último dia da validade: a parcela não vence antes dele.
  const earliestDue = validUntil > today ? validUntil : today;
  const parts = /^\d+$/.test(count.trim()) ? Number(count) : 0;
  const paidAtOnce = rest === 0 && !!depositCents;
  const limit = installmentLimit(depositCents ?? 0);
  const schedule = rest && parts <= limit ? previewInstallments(rest, parts, firstDueOn) : [];
  const conditions = [total !== null && depositCents !== null && (schedule.length || paidAtOnce) ? paymentText(depositCents, schedule) : null, validUntil && `Vale até ${civil(validUntil)}`].filter(Boolean).join('. ');

  function submit(event: FormEvent) {
    event.preventDefault();
    if (save.isPending) return;
    const badLine = lines.find(({ sessions }) => sessions === null);
    const problems = {
      offer: kind !== 'procedures' ? offer ? undefined : `Escolha um ${kind === 'combo' ? 'combo' : 'plano'}.`
        : !lines.length ? 'Escolha ao menos um procedimento.' : badLine ? `${badLine.procedure.name}: informe pelo menos ${minSessionsOf(badLine.procedure) === 1 ? '1 sessão' : `${minSessionsOf(badLine.procedure)} sessões`}.` : undefined,
      discount: discountCents === null ? 'Escreva em reais, como 50,00, ou em porcentagem, como 10%.' : subtotal > 0 && total === null ? `O desconto precisa ser menor que ${currency(subtotal)}.` : undefined,
      professional: professionalId ? undefined : 'Escolha quem vai atender.',
      deposit: depositCents === null ? 'Escreva em reais, como 200,00, ou em porcentagem, como 30%.' : total !== null && depositCents > total ? `A entrada não pode passar de ${currency(total)}.` : undefined,
      count: paidAtOnce ? undefined : parts < 1 || parts > limit ? `Digite de 1 a ${limit}.` : rest !== null && rest > 0 && rest < parts ? 'O valor é pequeno demais para tantas parcelas.' : undefined,
      firstDueOn: paidAtOnce || firstDueOn >= earliestDue ? undefined : 'Escolha o último dia da validade ou uma data depois dele.',
      validUntil: validUntil < today ? 'Escolha uma data de hoje em diante.' : validUntil > dayAfter(today, MAX_VALID_DAYS) ? 'Use uma validade de até um ano.' : undefined,
      message: message.trim().length > MESSAGE_MAX ? `Use até ${MESSAGE_MAX} caracteres.` : undefined,
    };
    setRefusal(null);
    if (CONDITIONS.some((field) => problems[field])) setOpen(true);
    if (show(problems)) return;
    const chosen: QuoteOffer = kind === 'combo' ? { kind, comboId: offerId } : kind === 'plan' ? { kind, planId: offerId } : { kind, items: lines.map(({ procedure, sessions }) => ({ procedureId: procedure.id, sessions: sessions! })) };
    save.mutate({ id: draftId, input: {
      offer: chosen, discountCents: discountCents!, depositCents: depositCents!, installments: paidAtOnce ? { count: 0, firstDueOn: null } : { count: parts, firstDueOn },
      validUntil, professionalUserId: professionalId, message: message.trim() || null,
    } }, {
      onSuccess: onSaved,
      onError: (error) => {
        // O combo pode ter vencido desde que a lista foi aberta.
        if (kind === 'combo') void client.invalidateQueries({ queryKey: keys.combos });
        if (errorCode(error) !== 'PROFESSIONAL_UNAVAILABLE') { setRefusal(error.message); return; }
        void client.invalidateQueries({ queryKey: keys.professionals });
        show({ professional: 'Esta pessoa não atende mais na clínica. Escolha outra.' });
      },
    });
  }

  const setSessions = (id: string, sessions: string) => { clear('offer'); setItems((current) => current.map((item) => item.procedureId === id ? { ...item, sessions } : item)); };
  const remaining = activeProcedures.filter(({ id }) => !lines.some(({ procedure }) => procedure.id === id));
  return (
    <form ref={form} noValidate className="quote-form" onSubmit={submit}>
      <div className="grid gap-3">
        {kinds.length > 1 && (
          <div className="plan-picker-kinds" role="group" aria-label="O que vai no orçamento">
            {kinds.map((value) => <button key={value} type="button" className={cn('plan-picker-kind', value === kind && 'is-active')} aria-pressed={value === kind} onClick={() => { setKind(value); setOfferId(''); clear('offer'); }}>{kindLabels[value]}</button>)}
          </div>
        )}
        <QueryError query={catalog} />
        {catalog.isPending && <p role="status" className="m-0 text-sm text-foreground-quiet">Carregando o catálogo…</p>}
        {catalog.isSuccess && kind === 'procedures' && <>
          {lines.length > 0 && (
            <ul className="quote-picked" aria-label="Procedimentos do orçamento">
              {lines.map(({ procedure, text, sessions }) => (
                <li key={procedure.id}>
                  <span>{procedure.name}<small>{currency(procedure.priceCents)} por sessão</small></span>
                  <label>
                    <Input type="number" inputMode="numeric" min={minSessionsOf(procedure)} max={999} aria-label={`Sessões de ${procedure.name}`} aria-invalid={sessions === null || undefined} value={text} onChange={(event) => setSessions(procedure.id, event.target.value)} />
                    <span aria-hidden="true">{sessions === 1 ? 'sessão' : 'sessões'}</span>
                  </label>
                  <Button type="button" variant="ghost" size="icon" className="bg-transparent" aria-label={`Tirar ${procedure.name}`} onClick={() => setItems((current) => current.filter((item) => item.procedureId !== procedure.id))}><X aria-hidden="true" /></Button>
                </li>
              ))}
            </ul>
          )}
          {activeProcedures.length === 0
            ? <p className="m-0 text-sm text-foreground-quiet">Nenhum procedimento ativo no catálogo.</p>
            : remaining.length > 0 && lines.length < MAX_PROCEDURES && (
              <FormField label={lines.length ? 'Mais um procedimento (opcional)' : 'Procedimento'} name="offer" error={errors.offer}>
                {(control) => (
                  <NativeSelect {...control} value="" onChange={(event) => { const { value } = event.target; clear('offer'); setItems((current) => [...current.filter((item) => item.procedureId !== value), { procedureId: value, sessions: '' }]); }}>
                    <NativeSelectOption value="">Escolha</NativeSelectOption>
                    {remaining.map((procedure) => <NativeSelectOption key={procedure.id} value={procedure.id}>{procedure.name}, {currency(procedure.priceCents)}</NativeSelectOption>)}
                  </NativeSelect>
                )}
              </FormField>
            )}
          {errors.offer && (remaining.length === 0 || lines.length >= MAX_PROCEDURES) && <p role="alert" className="m-0 text-sm text-destructive">{errors.offer}</p>}
        </>}
        {catalog.isSuccess && kind !== 'procedures' && (offers.length === 0
          ? <p className="m-0 text-sm text-foreground-quiet">Nenhum {kind === 'combo' ? hiddenCombos ? 'combo dentro da vigência' : 'combo ativo' : 'plano ativo'} no catálogo.</p>
          : (
            <FormField label={kindLabels[kind]} name="offer" error={errors.offer}>
              {(control) => (
                <NativeSelect {...control} value={offer ? offerId : ''} onChange={(event) => { clear('offer'); setOfferId(event.target.value); }}>
                  <NativeSelectOption value="">Escolha</NativeSelectOption>
                  {offers.map(({ id, name, cents }) => <NativeSelectOption key={id} value={id}>{name}, {currency(cents)}</NativeSelectOption>)}
                </NativeSelect>
              )}
            </FormField>
          ))}
        {hiddenCombos && <p className="m-0 text-sm text-foreground-quiet">{hiddenCombos}</p>}
      </div>

      <FormField label="Desconto (opcional)" name="discount" error={errors.discount} hint="Em reais, ou em porcentagem, como 10%.">
        {(control) => <Input {...control} autoComplete="off" value={discount} onChange={(event) => { clear('discount'); setDiscount(event.target.value); }} />}
      </FormField>

      <QueryError query={team} />
      {team.isSuccess && professionals.length === 0 && <p role="alert" className="m-0 text-sm text-destructive">Ninguém da equipe está marcado como quem atende. Um administrador precisa incluir alguém em Configurações.</p>}
      {(professionals.length > 1 || errors.professional) && professionals.length > 0 && (
        <FormField label="Quem atende" name="professional" error={errors.professional}>
          {(control) => (
            <NativeSelect {...control} value={professionalId} onChange={(event) => { clear('professional'); setPickedProfessional(event.target.value); }}>
              <NativeSelectOption value="">Escolha</NativeSelectOption>
              {professionals.map(({ id, name }) => <NativeSelectOption key={id} value={id}>{name}</NativeSelectOption>)}
            </NativeSelect>
          )}
        </FormField>
      )}

      <div className="quote-conditions">
        <button type="button" aria-expanded={open} aria-controls={conditionsId} onClick={() => setOpen(!open)}>
          <span><strong>Condições</strong><small>{conditions || 'Entrada, parcelas, validade e mensagem'}</small></span><ChevronDown aria-hidden="true" />
        </button>
        <div id={conditionsId} hidden={!open}>
          <FormField label="Entrada (opcional)" name="deposit" error={errors.deposit} hint="Em reais ou em porcentagem." className="col-span-full">
            {(control) => <Input {...control} autoComplete="off" value={deposit} onChange={(event) => { clear('deposit'); setDeposit(event.target.value); }} />}
          </FormField>
          {!paidAtOnce && <>
            <FormField label="Parcelas" name="count" error={errors.count}>
              {(control) => <Input {...control} type="number" inputMode="numeric" min={1} max={limit} value={count} onChange={(event) => { clear('count'); setCount(event.target.value); }} />}
            </FormField>
            <FormField label={parts === 1 ? 'Pagar até' : 'Primeira em'} name="firstDueOn" error={errors.firstDueOn}>
              {(control) => <Input {...control} type="date" min={earliestDue} value={firstDueOn} onChange={(event) => { clear('firstDueOn'); setPickedDue(event.target.value || null); }} />}
            </FormField>
          </>}
          <FormField label="Orçamento vale até" name="validUntil" error={errors.validUntil} className="col-span-full">
            {(control) => <Input {...control} type="date" min={today} max={dayAfter(today, MAX_VALID_DAYS)} value={validUntil} onChange={(event) => { clear('validUntil'); setValidUntil(event.target.value); }} />}
          </FormField>
          <FormField label="Mensagem para o paciente (opcional)" name="message" error={errors.message} hint="Aparece no começo do orçamento." className="col-span-full">
            {(control) => <Textarea {...control} rows={3} value={message} onChange={(event) => { clear('message'); setMessage(event.target.value); }} />}
          </FormField>
        </div>
      </div>

      <div className="quote-total">
        <p role="status"><span>Total</span> <strong>{total !== null ? currency(total) : subtotal ? 'Confira o desconto' : currency(0)}</strong></p>
        {total !== null && !!discountCents && <small>{currency(subtotal)} menos {currency(discountCents)} de desconto</small>}
      </div>
      {refusal && <p role="alert" className="m-0 text-sm text-destructive">{refusal}</p>}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onCancel}>Cancelar</Button>
        <Button type="submit" disabled={save.isPending}>{save.isPending ? 'Salvando…' : 'Salvar e ver prévia'}</Button>
      </DialogFooter>
    </form>
  );
}
