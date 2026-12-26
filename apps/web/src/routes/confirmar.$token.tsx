import { useMutation, useQuery } from '@tanstack/react-query';
import { createFileRoute } from '@tanstack/react-router';
import { CalendarCheck, CircleCheckBig } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ClinicLogo } from '@/components/ClinicLogo';
import { consentFailure, ConsentField } from '@/components/ConsentField';
import { Button } from '@/components/ui/button';
import { ApiError } from '@/lib/api';
import { fullDate } from '@/lib/civilDate';
import { usePrivateLinkPage } from '@/lib/privateLink';
import { confirmPresence, publicConfirmationQuery } from '@/lib/queries';
import type { PublicConfirmation } from '@/lib/schemas';

// Página do paciente. O token fica só no endereço e no caminho da API: nada de título, armazenamento, log ou medição.
export const Route = createFileRoute('/confirmar/$token')({ component: ConfirmationPage });

const isInvalid = (error: unknown) => error instanceof ApiError && error.status === 404;
function failureText(error: Error) {
  if (!(error instanceof ApiError)) return { title: 'Sem conexão', body: 'Não conseguimos falar com a clínica agora. Verifique a internet e tente de novo.' };
  if (error.status === 429) return { title: 'Muitas tentativas seguidas', body: 'Aguarde um minuto e tente de novo.' };
  return { title: 'Algo não funcionou', body: 'O problema é nosso, não do seu link. Tente de novo em instantes.' };
}

function ConfirmationPage() {
  usePrivateLinkPage();
  const { token } = Route.useParams();
  const confirmation = useQuery(publicConfirmationQuery(token));
  const confirm = useMutation({ mutationFn: () => confirmPresence(token), networkMode: 'always' });

  // O link pode vencer ou ser trocado com a página aberta; e quem já confirmou não precisa saber que ele venceu depois.
  if (!confirm.isSuccess && (isInvalid(confirmation.error) || isInvalid(confirm.error))) {
    return (
      <Card>
        <Message title="Este link não vale mais">
          <p>O horário pode ter mudado, já ter passado, ou a clínica pode ter enviado um link mais novo.</p>
          <p>Fale com a clínica pelo WhatsApp em que você recebeu a mensagem para confirmar o seu horário.</p>
        </Message>
      </Card>
    );
  }
  if (confirmation.data) return <OpenConfirmation confirmation={confirmation.data} confirmed={confirmation.data.confirmed || confirm.isSuccess} justConfirmed={confirm.isSuccess} pending={confirm.isPending} error={confirm.error} onConfirm={() => confirm.mutate()} />;
  if (confirmation.error) {
    const { title, body } = failureText(confirmation.error);
    return (
      <Card>
        <Message title={title}><p>{body}</p></Message>
        <Button type="button" size="lg" className="h-12 w-full" disabled={confirmation.isFetching} onClick={() => { void confirmation.refetch(); }}>{confirmation.isFetching ? 'Tentando…' : 'Tentar de novo'}</Button>
      </Card>
    );
  }
  return <Card><p role="status" className="m-0 text-base">Abrindo o seu horário…</p></Card>;
}

function OpenConfirmation({ confirmation, confirmed, justConfirmed, pending, error, onConfirm }: { confirmation: PublicConfirmation; confirmed: boolean; justConfirmed: boolean; pending: boolean; error: Error | null; onConfirm: () => void }) {
  const { clinicName, logoUrl, patientFirstName, date, time, privacyPath } = confirmation;
  const heading = useRef<HTMLHeadingElement>(null);
  // O botão some ao confirmar: o foco vai para a resposta, que o leitor de tela então lê.
  useEffect(() => { if (justConfirmed) heading.current?.focus(); }, [justConfirmed]);
  const [consent, setConsent] = useState(false), [missing, setMissing] = useState(false);
  const consentBox = useRef<HTMLButtonElement>(null);
  const refused = consentFailure(error);
  useEffect(() => { if (consentFailure(error)) consentBox.current?.focus(); }, [error]);
  const failure = error && !refused && failureText(error);

  function submit() {
    if (consent) return onConfirm();
    setMissing(true);
    consentBox.current?.focus();
  }
  return (
    <Card>
      <header className="flex min-w-0 items-center gap-3">
        <ClinicLogo name={clinicName} src={logoUrl} className="[--logo-height:52px]" />
        <strong className="min-w-0 font-display text-base break-words">{clinicName}</strong>
      </header>
      <h1 ref={heading} tabIndex={-1} className="m-0 font-display text-[26px] leading-tight font-semibold tracking-[-0.02em] text-balance outline-none">
        {confirmed ? `Presença confirmada, ${patientFirstName}!` : `${patientFirstName}, confirme o seu horário`}
      </h1>
      <div className="flex items-center gap-3 rounded-lg bg-accent p-4 text-accent-foreground">
        {confirmed ? <CircleCheckBig className="size-6 shrink-0" aria-hidden="true" /> : <CalendarCheck className="size-6 shrink-0" aria-hidden="true" />}
        <p className="m-0 text-base"><span className="block first-letter:uppercase">{fullDate(date)}</span><strong className="block text-xl tabular-nums">às {time}</strong></p>
      </div>
      {confirmed
        ? <p className="m-0 text-[15px] leading-relaxed">A clínica já sabe que você vem. Se precisar mudar o horário, responda a mensagem que você recebeu no WhatsApp.</p>
        : (
          <>
            <ConsentField
              ref={consentBox}
              context="appointment_confirmation"
              clinicName={clinicName}
              privacyPath={privacyPath}
              checked={consent}
              onCheckedChange={(checked) => { setConsent(checked); setMissing(false); }}
              failure={missing ? { message: 'Marque a caixa para confirmar a sua presença.' } : refused}
            />
            {failure && <p role="alert" className="m-0 text-[15px] leading-relaxed text-destructive"><strong>{failure.title}.</strong> {failure.body} Sua presença ainda não foi confirmada.</p>}
            <Button type="button" size="lg" className="h-12 w-full text-base" disabled={pending} onClick={submit}>{pending ? 'Confirmando…' : 'Confirmar presença'}</Button>
            <p className="m-0 text-sm text-foreground-quiet">Não pode vir? Responda a mensagem que você recebeu no WhatsApp para a clínica remarcar.</p>
          </>
        )}
    </Card>
  );
}

const Message = ({ title, children }: { title: string; children: ReactNode }) => (
  <div role="alert" className="grid gap-3 text-[15px] leading-relaxed [&>p]:m-0">
    <h1 className="m-0 font-display text-[26px] leading-tight font-semibold tracking-[-0.02em]">{title}</h1>
    {children}
  </div>
);

function Card({ children }: { children: ReactNode }) {
  return (
    <div className="grid min-h-dvh place-items-center bg-background px-4 py-8">
      <main className="grid w-full max-w-[420px] min-w-0 gap-6 rounded-xl border border-border bg-card p-6 shadow-xs sm:p-8">{children}</main>
    </div>
  );
}
