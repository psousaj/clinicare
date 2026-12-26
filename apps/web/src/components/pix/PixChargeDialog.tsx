import { fillMessageTemplate } from '@clinicare/config/whatsapp';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { TriangleAlert } from 'lucide-react';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { PixQr } from '@/components/pix/PixQr';
import { QueryError } from '@/components/QueryState';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { WhatsAppButton } from '@/components/whatsapp/WhatsAppButton';
import { ApiError } from '@/lib/api';
import { currency } from '@/lib/format';
import { parseReais, reaisInput } from '@/lib/money';
import { appointmentPaid, followupBalance } from '@/lib/payments';
import { suggestedAmount } from '@/lib/receivables';
import { usePermissions } from '@/lib/permissions';
import { createPixCharge, keys, patientsQuery, PAYMENT_REPEATED, paymentRefresh, pixSettingsQuery, registerPayment } from '@/lib/queries';
import type { Appointment, Followup, PixCharge } from '@/lib/schemas';
import { firstName, messageAmount, useMessageTemplate } from '@/lib/whatsapp';

/** Cobrança no Pix de um acompanhamento. Monte só enquanto estiver aberta: o valor começa no saldo daquele momento. */
export function PixChargeDialog({ followup, appointment, onClose }: { followup: Followup; appointment?: Appointment | undefined; onClose: () => void }) {
  const settings = useQuery({ ...pixSettingsQuery, staleTime: 0 });
  const patient = useQuery(patientsQuery).data?.find(({ id }) => id === followup.patientId);
  const canManage = usePermissions().can('clinic.manage');
  const due = followupBalance(followup)?.due ?? 0;
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="font-[Manrope] text-xl font-bold tracking-tight">Cobrar no Pix</DialogTitle>
          <DialogDescription>{[patient?.fullName, followup.offerName, `falta receber ${currency(due)}`].filter(Boolean).join(' · ')}</DialogDescription>
        </DialogHeader>
        {settings.isPending && <p role="status" className="m-0 text-sm text-muted-foreground">Verificando a chave Pix da clínica…</p>}
        <QueryError query={settings} />
        {settings.data?.configured === false && (
          <>
            <p role="status" className="m-0 rounded-lg border border-border bg-muted p-3 text-sm">
              {canManage
                ? 'A clínica ainda não cadastrou a chave Pix. Cadastre uma vez e ela vale para todas as cobranças.'
                : 'A clínica ainda não cadastrou a chave Pix. Peça a um administrador para cadastrar em Configurações.'}
            </p>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={onClose}>Fechar</Button>
              {canManage && <Button asChild><Link to="/configuracoes" search={{ tab: 'pix' }}>Cadastrar chave Pix</Link></Button>}
            </DialogFooter>
          </>
        )}
        {settings.data?.configured && <ChargeForm followup={followup} appointment={appointment} due={due} patientName={patient?.fullName ?? ''} patientPhone={patient?.phone} onClose={onClose} />}
      </DialogContent>
    </Dialog>
  );
}

/** Recusa da API diz o motivo; queda de rede ou do servidor deixa em dúvida se gravou, e repetir é seguro. */
const receiptError = (error: Error) => error instanceof ApiError && error.status < 500
  ? error.message
  : 'Não foi possível saber se o pagamento foi registrado. Verifique a conexão e toque em Recebi de novo: ele não entra duas vezes.';
const chargeError = (error: Error) => error instanceof ApiError ? error.message : 'Sem conexão. Verifique a internet e gere o QR de novo.';

function ChargeForm({ followup, appointment, due, patientName, patientPhone, onClose }: { followup: Followup; appointment: Appointment | undefined; due: number; patientName: string; patientPhone: string | null | undefined; onClose: () => void }) {
  const queryClient = useQueryClient();
  const clinicName = usePermissions().account.data?.tenant.name;
  const template = useMessageTemplate('charge');
  const [suggestion] = useState(() => suggestedAmount(followup));
  const [amount, setAmount] = useState(() => reaisInput(suggestion.cents));
  const [charge, setCharge] = useState<PixCharge | null>(null);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null), result = useRef<HTMLHeadingElement>(null);
  const id = useId();
  const cents = parseReais(amount);
  // Uma resposta que chegue depois de o valor mudar não vale mais: o QR na tela é sempre o do valor digitado.
  const current = charge && charge.amountCents === cents ? charge : null;

  const generate = useMutation({
    mutationFn: createPixCharge,
    networkMode: 'always',
    onSuccess: setCharge,
    onError: (cause: Error) => {
      setError(chargeError(cause));
      // A chave saiu ou o saldo mudou enquanto o diálogo estava aberto.
      if (cause instanceof ApiError && cause.code === 'PIX_NOT_CONFIGURED') void queryClient.invalidateQueries({ queryKey: keys.pixSettings });
      else void queryClient.invalidateQueries({ queryKey: keys.followups });
    },
  });
  const receive = useMutation({
    // A chave da tentativa vale também depois de fechar o diálogo: repetir o Recebi não lança o mesmo recebimento duas vezes.
    mutationFn: ({ amountCents }: PixCharge) => registerPayment(queryClient, { followupId: followup.id, amountCents, method: 'pix', ...appointmentPaid(appointment, followup) }),
    onSuccess: ({ repeated }, { amountCents }) => { toast.success(repeated ? PAYMENT_REPEATED : `Pagamento de ${currency(amountCents)} registrado.`); onClose(); },
    // Também na falha: a resposta pode ter se perdido depois de o pagamento ser gravado.
    onSettled: () => Promise.all(paymentRefresh.map((queryKey) => queryClient.invalidateQueries({ queryKey }))),
  });

  useEffect(() => { if (charge) result.current?.focus(); }, [charge]);

  function submit(event: FormEvent) {
    event.preventDefault();
    const problem = !cents ? 'Informe um valor maior que zero, como 150,00.' : cents > due ? `O valor passa do que falta receber (${currency(due)}).` : null;
    setError(problem);
    receive.reset();
    if (problem) input.current?.focus();
    else generate.mutate({ followupId: followup.id, amountCents: cents! });
  }

  const message = current && template !== undefined && clinicName
    ? fillMessageTemplate(template, { paciente: firstName(patientName), clinica: clinicName, valor: messageAmount(current.amountCents), pix: current.payload })
    : undefined;
  return (
    <>
      <form onSubmit={submit} noValidate className="grid gap-1.5">
        <Label htmlFor={`${id}-amount`}>Valor a cobrar (R$)</Label>
        <div className="flex gap-2">
          <Input
            ref={input} id={`${id}-amount`} inputMode="decimal" autoComplete="off" value={amount} disabled={receive.isPending}
            aria-invalid={error ? true : undefined} aria-describedby={`${id}-hint${error ? ` ${id}-error` : ''}`}
            onChange={(event) => { setAmount(event.target.value); setCharge(null); setError(null); receive.reset(); }}
          />
          <Button type="submit" variant={current ? 'outline' : 'default'} disabled={generate.isPending || receive.isPending || !!current}>{generate.isPending ? 'Gerando…' : 'Gerar QR'}</Button>
        </div>
        <p id={`${id}-hint`} className="m-0 text-xs text-muted-foreground">{current ? 'Se mudar o valor, este QR deixa de valer aqui e você gera outro.' : `Começa com ${{ overdue: 'o que está em atraso', next: 'a próxima parcela', all: 'tudo o que falta receber' }[suggestion.reason]}. Você pode ${suggestion.reason === 'all' ? 'cobrar só uma parte' : 'mudar o valor'}.`}</p>
        {error && <p id={`${id}-error`} role="alert" className="m-0 text-sm text-destructive">{error}</p>}
      </form>
      {current && (
        <section aria-labelledby={`${id}-result`} className="grid min-w-0 gap-4">
          <h3 ref={result} id={`${id}-result`} tabIndex={-1} className="m-0 text-center text-base font-semibold outline-none">QR de {currency(current.amountCents)} para {current.merchantName}</h3>
          <PixQr payload={current.payload} label={`QR do Pix de ${currency(current.amountCents)} para ${current.merchantName}`} />
          <WhatsAppButton phone={patientPhone} text={message} label="Enviar por WhatsApp" variant="outline" className="w-full" />
          <p role="note" className="m-0 flex gap-2 rounded-lg border border-warning-border bg-warning-soft p-3 text-sm text-warning-ink">
            <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <span><strong>Confira no app do banco antes de tocar em Recebi.</strong> O sistema não sabe se o Pix caiu, e comprovante pode ser falso.</span>
          </p>
          {receive.isError && <p role="alert" className="m-0 text-sm text-destructive">{receiptError(receive.error)}</p>}
        </section>
      )}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>Fechar</Button>
        {current && <Button type="button" disabled={receive.isPending} onClick={() => receive.mutate(current)}>{receive.isPending ? 'Registrando…' : `Recebi ${currency(current.amountCents)}`}</Button>}
      </DialogFooter>
    </>
  );
}
