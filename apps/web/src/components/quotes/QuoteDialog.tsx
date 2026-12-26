import { fillMessageTemplate } from '@clinicare/config/whatsapp';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
import { CopyButton } from '@/components/CopyButton';
import { QuoteClinic, QuoteDocument } from '@/components/quotes/QuoteDocument';
import { QuoteForm } from '@/components/quotes/QuoteForm';
import { StandardPlanNotice } from '@/components/StandardPlanNotice';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { WhatsAppButton } from '@/components/whatsapp/WhatsAppButton';
import { longDate } from '@/lib/civilDate';
import { QUOTES_FEATURE, useEntitlements } from '@/lib/entitlements';
import { dateAndTime } from '@/lib/format';
import { usePermissions } from '@/lib/permissions';
import { keys } from '@/lib/queries';
import { contentOf, errorCode, quotesQuery, stateOf, useCancelQuote, useSendQuote, type Quote, type QuoteOwner } from '@/lib/quotes';
import { firstName, messageAmount, useMessageTemplate } from '@/lib/whatsapp';

export type QuotePerson = { name: string; phone: string | null | undefined };
export type QuoteStep =
  /** `draftId` ausente cria outro, a partir de `from` se houver. `notice`: por que a pessoa voltou para cá. */
  | { kind: 'form'; from: Quote | null; draftId: string | null; notice?: string }
  | { kind: 'review'; quote: Quote; send: boolean }
  | { kind: 'link'; quote: Quote; url: string };

/** Recusas do envio que se resolvem mexendo no rascunho. */
const FIX_IN_FORM = ['QUOTE_CATALOG_CHANGED', 'QUOTE_OFFER_UNAVAILABLE', 'QUOTE_INVALID', 'QUOTE_EXPIRED', 'PROFESSIONAL_UNAVAILABLE'];
const fixText: Record<string, string> = {
  QUOTE_CATALOG_CHANGED: 'O catálogo mudou depois deste rascunho. Os valores abaixo já são os de agora: confira e salve de novo.',
  QUOTE_EXPIRED: 'A validade deste rascunho passou. Já colocamos uma data nova em Condições: confira e salve.',
  PROFESSIONAL_UNAVAILABLE: 'Quem atenderia não atende mais na clínica. Escolha outra pessoa e salve.',
};

type QuoteDialogProps = { owner: QuoteOwner; person: QuotePerson; procedureId?: string | null | undefined; start: QuoteStep; onClose: () => void };

/** Montar, conferir como o paciente verá e gerar o link: um passo por vez, na mesma janela. */
export function QuoteDialog({ owner, person, procedureId, start, onClose }: QuoteDialogProps) {
  const [step, setStep] = useState(start);
  const granted = useEntitlements().has(QUOTES_FEATURE);
  // Uma vez aberto, o formulário fica: perder a funcionalidade no meio não pode apagar o que foi digitado.
  const [opened, setOpened] = useState(granted || start.kind !== 'form');
  if (granted && !opened) setOpened(true);
  const title = useRef<HTMLHeadingElement>(null), first = useRef(true);
  useEffect(() => { if (first.current) first.current = false; else title.current?.focus(); }, [step]);

  const heading = !opened ? 'Orçamento online' : step.kind === 'form' ? step.draftId ? 'Editar orçamento' : 'Novo orçamento' : step.kind === 'link' ? 'Pronto para enviar' : `Orçamento nº ${step.quote.number}`;
  const description = !opened ? 'O paciente recebe um link, vê os valores no celular e aceita ali mesmo.'
    : step.kind === 'form' ? `Para ${person.name}.`
      : step.kind === 'link' ? `Mande o link para ${firstName(person.name)}. Vale até ${longDate(step.quote.validUntil)}.`
        : step.send ? `É assim que ${firstName(person.name)} vai ver.` : reviewText(step.quote);
  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto max-sm:p-5">
        <DialogHeader className="text-left">
          <DialogTitle ref={title} tabIndex={-1} className="pr-6 font-display text-xl leading-tight font-bold tracking-tight outline-none">{heading}</DialogTitle>
          <DialogDescription className="leading-relaxed text-foreground-quiet wrap-anywhere">{description}</DialogDescription>
        </DialogHeader>
        {!opened && <>
          <StandardPlanNotice feature={[QUOTES_FEATURE, 'followups']} upsell="O orçamento online está disponível no Pró." />
          <DialogFooter><Button type="button" variant="outline" onClick={onClose}>Fechar</Button></DialogFooter>
        </>}
        {opened && step.kind === 'form' && <>
          {step.notice && <p role="status" className="quote-note m-0">{step.notice}</p>}
          <QuoteForm key={step.draftId ?? 'new'} owner={owner} from={step.from} draftId={step.draftId} procedureId={procedureId} onSaved={(quote) => setStep({ kind: 'review', quote, send: true })} onCancel={onClose} />
        </>}
        {opened && step.kind === 'review' && <Review quote={step.quote} send={step.send} onStep={setStep} onClose={onClose} />}
        {opened && step.kind === 'link' && <SendLink quote={step.quote} url={step.url} person={person} onClose={onClose} />}
      </DialogContent>
    </Dialog>
  );
}

function reviewText(quote: Quote) {
  switch (stateOf(quote)) {
    case 'draft': return 'Rascunho, ainda não enviado.';
    case 'sent': return `Enviado. Vale até ${longDate(quote.validUntil)}.`;
    case 'expired': return `Venceu em ${longDate(quote.validUntil)}.`;
    case 'cancelled': return 'Cancelado: o link não abre mais.';
    default: return quote.acceptance && quote.acceptedAt ? `Aceito por ${quote.acceptance.fullName}, em ${dateAndTime(quote.acceptedAt)}.` : 'Aceito.';
  }
}

function Review({ quote, send, onStep, onClose }: { quote: Quote; send: boolean; onStep: (step: QuoteStep) => void; onClose: () => void }) {
  const client = useQueryClient();
  const tenant = usePermissions().account.data?.tenant;
  const sending = useSendQuote(), cancel = useCancelQuote();
  // A API aceita um enviado por oportunidade, mesmo vencido.
  const siblings = useQuery({ ...quotesQuery({ opportunityId: quote.opportunityId }), enabled: send });
  const other = siblings.data?.find(({ id, status }) => id !== quote.id && status === 'sent');
  const resend = quote.status === 'sent', edit = (notice?: string) => onStep({ kind: 'form', from: quote, draftId: quote.id, ...(notice && { notice }) });

  function submit() {
    sending.mutate(quote.id, {
      onSuccess: (result) => onStep({ kind: 'link', quote: result.quote, url: result.url }),
      onError: (error) => {
        const code = errorCode(error);
        if (resend || !code || !FIX_IN_FORM.includes(code)) return;
        for (const queryKey of [keys.procedures, keys.combos, keys.plans, keys.professionals]) void client.invalidateQueries({ queryKey });
        edit(fixText[code] ?? error.message);
      },
    });
  }
  const error = sending.error ?? cancel.error;
  return (
    <>
      <div className="quote-preview" role="group" aria-label="Prévia do orçamento">
        <QuoteClinic name={tenant?.name ?? ''} logoUrl={tenant?.logoUrl} />
        <QuoteDocument quote={contentOf(quote)} />
      </div>
      {send && resend && <p role="note" className="quote-note m-0">Por segurança, o link enviado antes não fica guardado. Ao gerar um novo, o anterior deixa de abrir.</p>}
      {send && other && (
        <div role="note" className="quote-note">
          <p className="m-0">O orçamento nº {other.number} já foi enviado, e só um vale por vez. Cancele o anterior para enviar este.</p>
          <Button type="button" variant="outline" disabled={cancel.isPending} onClick={() => { sending.reset(); cancel.mutate(other); }}>{cancel.isPending ? 'Cancelando…' : `Cancelar o nº ${other.number}`}</Button>
        </div>
      )}
      {error && <p role="alert" className="m-0 text-sm text-destructive">{error.message}</p>}
      <DialogFooter>
        {!send || resend ? <Button type="button" variant="outline" onClick={onClose}>Fechar</Button> : <Button type="button" variant="outline" disabled={sending.isPending} onClick={() => edit()}>Editar</Button>}
        {send && <Button type="button" disabled={sending.isPending || cancel.isPending || !!other} onClick={submit}>{sending.isPending ? 'Gerando…' : resend ? 'Gerar link novo' : 'Gerar link'}</Button>}
      </DialogFooter>
    </>
  );
}

function SendLink({ quote, url, person, onClose }: { quote: Quote; url: string; person: QuotePerson; onClose: () => void }) {
  const id = useId();
  const clinicName = usePermissions().account.data?.tenant.name;
  const template = useMessageTemplate('quote');
  const text = template !== undefined && clinicName ? fillMessageTemplate(template, { paciente: firstName(person.name), clinica: clinicName, valor: messageAmount(quote.totalCents), link: url }) : undefined;
  return (
    <>
      <WhatsAppButton phone={person.phone} text={text} label="Enviar por WhatsApp" size="lg" className="w-full" />
      <div className="grid gap-1.5">
        <Label htmlFor={id}>Link do orçamento</Label>
        <div className="flex gap-2">
          <Input id={id} readOnly value={url} className="min-w-0" onFocus={(event) => event.target.select()} />
          <CopyButton text={url} label="Copiar" />
        </div>
        <p className="m-0 text-xs text-foreground-quiet">O link só aparece agora. Se precisar dele depois, use “Enviar de novo”.</p>
      </div>
      <DialogFooter><Button type="button" variant="outline" onClick={onClose}>Concluir</Button></DialogFooter>
    </>
  );
}
