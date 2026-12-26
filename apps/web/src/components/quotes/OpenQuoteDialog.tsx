import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { CrmDialog } from '@/components/crm/CrmDialog';
import { FormField, useFieldErrors } from '@/components/FormField';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { ApiError } from '@/lib/api';
import { clinicToday, paymentMethods } from '@/lib/finance';
import { currency } from '@/lib/format';
import { usePermissions } from '@/lib/permissions';
import { errorCode, useOpenQuote, type Quote } from '@/lib/quotes';
import '@/components/crm/crm.css';

/** O dia escolhido como instante: hoje é agora; outro dia, ao meio-dia de Brasília, para não cair na véspera. */
const receivedInstant = (date: string) => date === clinicToday() ? new Date().toISOString() : new Date(`${date}T12:00:00-03:00`).toISOString();

type OpenQuoteDialogProps = { quote: Quote; personName: string; /** Leva à conversão da oportunidade em paciente. */ onConvert?: (() => void) | undefined; onClose: () => void };

/** Transforma o orçamento aceito em acompanhamento, com a entrada se ela já tiver sido recebida. */
export function OpenQuoteDialog({ quote, personName, onConvert, onClose }: OpenQuoteDialogProps) {
  const open = useOpenQuote();
  // Registrar a entrada é receber dinheiro.
  const asksDeposit = usePermissions().can('payments') && quote.depositCents > 0 && !quote.depositRecorded;
  const [received, setReceived] = useState(false), [method, setMethod] = useState('pix'), [date, setDate] = useState(clinicToday);
  const { form, errors, clear, show } = useFieldErrors(['receivedAt'] as const);

  if (open.data) {
    const { patientId, offer } = open.data;
    return (
      <Dialog open onOpenChange={(next) => !next && onClose()}>
        <DialogContent>
          <DialogHeader className="text-left">
            <DialogTitle className="pr-6 font-display text-xl leading-tight font-bold tracking-tight">Acompanhamento aberto</DialogTitle>
            <DialogDescription role="status" className="leading-relaxed text-foreground-quiet">{offer.name} já está na ficha de {personName}, com o valor e as datas do orçamento.{offer.kind === 'plan' && ' O contrato do plano está sendo preparado.'}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Fechar</Button>
            {patientId && <Button asChild><Link to="/pacientes/$patientId" params={{ patientId }} search={{ aba: 'acompanhamentos' }} onClick={onClose}>Ver acompanhamento</Link></Button>}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  }

  function submit() {
    const registers = asksDeposit && received;
    if (show({ receivedAt: registers && (!date || date > clinicToday()) ? 'Escolha hoje ou um dia que já passou.' : undefined })) return;
    open.mutate({ id: quote.id, depositReceived: registers ? { method, receivedAt: receivedInstant(date) } : null });
  }
  const code = errorCode(open.error);
  if (code === 'QUOTE_PATIENT_REQUIRED' && onConvert) return (
    <CrmDialog title={`${personName} ainda não é paciente`} description="O acompanhamento fica na ficha do paciente. Faça o cadastro e depois abra o acompanhamento." submitLabel="Tornar paciente" pending={false} cancelLabel="Voltar" onSubmit={onConvert} onClose={onClose} />
  );
  return (
    <CrmDialog
      title="Abrir acompanhamento" description={`${quote.offer.name}, ${currency(quote.totalCents)}. As sessões e as datas de pagamento entram na ficha de ${personName} como no orçamento aceito.`}
      submitLabel="Abrir acompanhamento" pendingLabel="Abrindo…" pending={open.isPending} error={open.error && refusalText(open.error, quote)} form={form} cancelLabel="Voltar" onSubmit={submit} onClose={onClose}
    >
      {asksDeposit && (
        <fieldset className="crm-options">
          <legend>A entrada de {currency(quote.depositCents)} já foi recebida?</legend>
          <label className="crm-option"><input type="radio" name="received" checked={!received} onChange={() => setReceived(false)} /><span>Ainda não<small>Fica em aberto no financeiro.</small></span></label>
          <label className="crm-option"><input type="radio" name="received" checked={received} onChange={() => setReceived(true)} /><span>Sim, já recebemos</span></label>
        </fieldset>
      )}
      {asksDeposit && received && (
        <div className="grid min-w-0 grid-cols-2 gap-3">
          <FormField label="Forma" name="method">
            {(control) => <NativeSelect {...control} value={method} onChange={(event) => setMethod(event.target.value)}>{Object.entries(paymentMethods).map(([value, label]) => <NativeSelectOption key={value} value={value}>{label}</NativeSelectOption>)}</NativeSelect>}
          </FormField>
          <FormField label="Recebida em" name="receivedAt" error={errors.receivedAt}>
            {(control) => <Input {...control} type="date" max={clinicToday()} value={date} onChange={(event) => { clear('receivedAt'); setDate(event.target.value); }} />}
          </FormField>
        </div>
      )}
      {code === 'QUOTE_OFFER_ALREADY_OPEN' && quote.patientId && <Link className="text-button text-sm" to="/pacientes/$patientId" params={{ patientId: quote.patientId }} search={{ aba: 'acompanhamentos' }} onClick={onClose}>Ver o acompanhamento em aberto</Link>}
    </CrmDialog>
  );
}

function refusalText(error: Error, { offer, professional }: Quote) {
  switch (errorCode(error)) {
    case 'QUOTE_OFFER_ALREADY_OPEN': return `Este paciente já tem “${offer.name}” em andamento. Conclua ou cancele o acompanhamento atual antes de abrir outro.`;
    case 'PROFESSIONAL_PROFILE_REQUIRED': return `O contrato sai com os dados de ${professional.name || 'quem atende'}, que precisa completar o perfil profissional em Configurações.`;
    default: return error instanceof ApiError && error.status < 500 ? error.message : 'Não foi possível saber se o acompanhamento foi aberto. Tente de novo: ele não abre duas vezes.';
  }
}
