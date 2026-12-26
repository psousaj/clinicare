import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute } from '@tanstack/react-router';
import { CircleCheckBig } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { ConsentField, consentFailure } from '@/components/ConsentField';
import { PixQr } from '@/components/pix/PixQr';
import { QuoteClinic, QuoteDocument } from '@/components/quotes/QuoteDocument';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ApiError } from '@/lib/api';
import { longDate } from '@/lib/civilDate';
import { currency } from '@/lib/format';
import { usePrivateLinkPage } from '@/lib/privateLink';
import { acceptPublicQuote, errorCode, publicQuoteQuery, type PublicQuote } from '@/lib/quotes';

// Página do paciente. O token fica só no endereço e no caminho da API: nada de título, armazenamento, log ou medição.
export const Route = createFileRoute('/orcamento/$token')({ component: QuotePage });

const NAME_MAX = 120;
const isInvalid = (error: unknown) => error instanceof ApiError && error.status === 404;
function failureText(error: Error) {
  if (!(error instanceof ApiError)) return { title: 'Sem conexão', body: 'Não conseguimos falar com a clínica agora. Verifique a internet e tente de novo.' };
  if (error.status === 429) return { title: 'Muitas tentativas seguidas', body: 'Aguarde um minuto e tente de novo.' };
  return { title: 'Algo não funcionou', body: 'O problema é nosso, não do seu link. Tente de novo em instantes.' };
}

function QuotePage() {
  usePrivateLinkPage();
  const { token } = Route.useParams();
  const client = useQueryClient();
  const query = useQuery(publicQuoteQuery(token));
  const accept = useMutation({
    mutationFn: (fullName: string) => acceptPublicQuote(token, fullName),
    networkMode: 'always',
    // A resposta é o orçamento já aceito, com o Pix da entrada.
    onSuccess: (quote) => client.setQueryData(publicQuoteQuery(token).queryKey, quote),
  });

  // A clínica pode ter cancelado ou reenviado com a página aberta.
  if (isInvalid(query.error) || isInvalid(accept.error)) {
    return (
      <Card>
        <Message title="Este orçamento não está mais disponível">
          <p>Ele pode ter vencido, ou a clínica pode ter enviado um mais novo.</p>
          <p>Fale com a clínica pelo WhatsApp em que você recebeu a mensagem.</p>
        </Message>
      </Card>
    );
  }
  if (query.data) {
    return query.data.status === 'accepted'
      ? <AcceptedQuote quote={query.data} justAccepted={accept.isSuccess} />
      : <OpenQuote quote={query.data} pending={accept.isPending} error={accept.error} onAccept={(name) => accept.mutate(name)} />;
  }
  if (query.error) {
    const { title, body } = failureText(query.error);
    return (
      <Card>
        <Message title={title}><p>{body}</p></Message>
        <Button type="button" size="lg" className="h-12 w-full text-base" disabled={query.isFetching} onClick={() => { void query.refetch(); }}>{query.isFetching ? 'Tentando…' : 'Tentar de novo'}</Button>
      </Card>
    );
  }
  return <Card><p role="status" className="m-0 text-base">Abrindo o seu orçamento…</p></Card>;
}

const title = 'm-0 font-display text-[26px] leading-tight font-semibold tracking-[-0.02em] text-balance outline-none wrap-anywhere';

function OpenQuote({ quote, pending, error, onAccept }: { quote: PublicQuote; pending: boolean; error: Error | null; onAccept: (fullName: string) => void }) {
  const [name, setName] = useState(''), [consent, setConsent] = useState(false);
  const [missing, setMissing] = useState<{ name?: boolean; consent?: boolean }>({});
  const nameInput = useRef<HTMLInputElement>(null), consentBox = useRef<HTMLButtonElement>(null);
  const refused = consentFailure(error), nameRefused = errorCode(error) === 'QUOTE_NAME_REQUIRED';
  useEffect(() => {
    if (consentFailure(error)) consentBox.current?.focus();
    else if (errorCode(error) === 'QUOTE_NAME_REQUIRED') nameInput.current?.focus();
  }, [error]);
  const failure = error && !refused && !nameRefused ? failureText(error) : null;
  const nameError = missing.name || nameRefused ? 'Escreva o seu nome e sobrenome.' : null;

  function submit(event: FormEvent) {
    event.preventDefault();
    if (pending) return;
    const fullName = name.trim().replace(/\s+/g, ' '), noName = !fullName.includes(' ');
    setMissing({ name: noName, consent: !consent });
    if (noName) nameInput.current?.focus();
    else if (!consent) consentBox.current?.focus();
    else onAccept(fullName);
  }
  return (
    <Card>
      <header className="grid gap-5">
        <QuoteClinic name={quote.clinicName} logoUrl={quote.logoUrl} />
        <div className="grid gap-1.5">
          <h1 className={title}>{quote.patientFirstName}, este é o seu orçamento</h1>
          <p className="m-0 text-[15px] text-foreground-quiet">Vale até {longDate(quote.validUntil)}</p>
        </div>
      </header>
      <QuoteDocument quote={quote} />
      <form noValidate className="grid gap-4 border-0 border-t border-solid border-border pt-6" aria-label="Aceitar o orçamento" onSubmit={submit}>
        <div className="grid gap-1.5">
          <Label htmlFor="full-name" className="text-[15px]">Seu nome completo</Label>
          <Input
            ref={nameInput} id="full-name" autoComplete="name" maxLength={NAME_MAX} className="h-12 text-base md:text-base" value={name}
            aria-required="true" aria-invalid={nameError ? true : undefined} aria-describedby={nameError ? 'full-name-error' : undefined}
            onChange={(event) => { setName(event.target.value); setMissing((current) => ({ ...current, name: false })); }}
          />
          {nameError && <p id="full-name-error" className="m-0 text-sm text-destructive">{nameError}</p>}
        </div>
        <ConsentField
          ref={consentBox} context="quote" clinicName={quote.clinicName} privacyPath={quote.privacyPath} checked={consent}
          onCheckedChange={(checked) => { setConsent(checked); setMissing((current) => ({ ...current, consent: false })); }}
          failure={missing.consent ? { message: 'Marque a caixa para aceitar o orçamento.' } : refused}
        />
        {failure && <p role="alert" className="m-0 text-[15px] leading-relaxed text-destructive"><strong>{failure.title}.</strong> {failure.body} Pode tocar de novo em aceitar: o aceite não se repete.</p>}
        <Button type="submit" size="lg" className="h-12 w-full text-base" disabled={pending}>{pending ? 'Enviando…' : 'Aceitar orçamento'}</Button>
        <p className="m-0 text-sm text-foreground-quiet">Aceitar não cobra nada na hora. Ficou com dúvida? Responda a mensagem que você recebeu no WhatsApp.</p>
      </form>
    </Card>
  );
}

function AcceptedQuote({ quote, justAccepted }: { quote: PublicQuote; justAccepted: boolean }) {
  const { deposit, depositCents } = quote;
  const heading = useRef<HTMLHeadingElement>(null);
  // O formulário some ao aceitar: o foco vai para a resposta, que o leitor de tela então lê.
  useEffect(() => { if (justAccepted) { heading.current?.focus({ preventScroll: true }); window.scrollTo?.({ top: 0 }); } }, [justAccepted]);
  return (
    <Card>
      <header className="grid gap-5">
        <QuoteClinic name={quote.clinicName} logoUrl={quote.logoUrl} />
        <div className="grid gap-2">
          <CircleCheckBig className="size-9 text-primary" aria-hidden="true" />
          <h1 ref={heading} tabIndex={-1} className={title}>Orçamento aceito, {quote.patientFirstName}!</h1>
          <p className="m-0 text-[15px] leading-relaxed">A clínica já sabe e vai falar com você para marcar o começo.</p>
        </div>
      </header>
      {deposit?.status === 'received' && <p className="m-0 rounded-lg bg-accent p-4 text-[15px] text-accent-foreground">Entrada de <strong>{currency(depositCents)}</strong> recebida. Obrigado!</p>}
      {deposit?.status === 'pending' && !deposit.pix && <p className="m-0 rounded-lg bg-accent p-4 text-[15px] leading-relaxed text-accent-foreground">A clínica combina com você como pagar a entrada de <strong>{currency(depositCents)}</strong>.</p>}
      {deposit?.status === 'pending' && deposit.pix && (
        <section aria-labelledby="deposit-title" className="grid min-w-0 gap-4 rounded-xl bg-accent p-5">
          <div className="grid gap-1 text-center text-accent-foreground">
            <h2 id="deposit-title" className="m-0 font-display text-lg leading-tight font-bold tracking-tight">Pague a entrada no Pix</h2>
            <p className="m-0 text-[15px]"><strong>{currency(deposit.pix.amountCents)}</strong> para {deposit.pix.merchantName}</p>
          </div>
          <PixQr payload={deposit.pix.payload} label={`QR do Pix de ${currency(deposit.pix.amountCents)} para ${deposit.pix.merchantName}`} />
          <p className="m-0 text-sm leading-relaxed text-accent-foreground">Esta página não mostra o pagamento na hora: a clínica confere e registra. Se já pagou, não precisa pagar de novo.</p>
        </section>
      )}
      <section aria-labelledby="summary-title" className="grid min-w-0 gap-4 border-0 border-t border-solid border-border pt-6">
        <h2 id="summary-title" className="m-0 font-display text-lg leading-tight font-bold tracking-tight">O que você aceitou</h2>
        <QuoteDocument quote={quote} />
      </section>
    </Card>
  );
}

const Message = ({ title: text, children }: { title: string; children: ReactNode }) => (
  <div role="alert" className="grid gap-3 text-[15px] leading-relaxed [&>p]:m-0">
    <h1 className={title}>{text}</h1>
    {children}
  </div>
);

function Card({ children }: { children: ReactNode }) {
  return (
    <div className="grid min-h-dvh place-items-center bg-background px-4 py-6 sm:py-10">
      <main className="grid w-full max-w-[480px] min-w-0 gap-6 rounded-xl border border-solid border-border bg-card p-5 shadow-xs sm:p-8">{children}</main>
    </div>
  );
}
