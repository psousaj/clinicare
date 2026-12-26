import { useId, useState } from 'react';
import { CrmDialog } from '@/components/crm/CrmDialog';
import { DatePicker } from '@/components/pickers';
import { StandardPlanNotice } from '@/components/StandardPlanNotice';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ApiError, PATIENT_ARCHIVED, SAAS_CAPABILITY_REQUIRED } from '@/lib/api';
import { INSTALLMENTS_FEATURE, useEntitlements } from '@/lib/entitlements';
import { clinicToday } from '@/lib/finance';
import { currency } from '@/lib/format';
import { parseReais, reaisInput } from '@/lib/money';
import { followupBalance } from '@/lib/payments';
import { addMonths, FOLLOWUP_PRICE_CHANGED, MAX_INSTALLMENTS, splitMonthly, useSaveSchedule } from '@/lib/receivables';
import type { Followup } from '@/lib/schemas';
import './receivables.css';

type Row = { dueOn?: string; amount: string };
type Entry = { dueOn: string; amountCents: number };
const rowOf = ({ dueOn, amountCents }: Entry): Row => ({ dueOn, amount: reaisInput(amountCents) });
/** Recusas que o diálogo explica, com o que foi digitado ainda na tela. As demais viram aviso. */
const explained = ['INSTALLMENTS_SUM_MISMATCH', 'INSTALLMENTS_INVALID', 'DATE_INVALID', 'FOLLOWUP_CANCELLED', FOLLOWUP_PRICE_CHANGED, PATIENT_ARCHIVED, SAAS_CAPABILITY_REQUIRED];

/** Definir ou ajustar os vencimentos de uma cobrança. Sem a funcionalidade, o convite do plano. */
export function ScheduleDialog({ followup, onClose }: { followup: Followup; onClose: () => void }) {
  const granted = useEntitlements().has(INSTALLMENTS_FEATURE);
  // Uma vez aberto, o formulário fica: perder a funcionalidade no meio não pode apagar o que foi digitado.
  const [opened, setOpened] = useState(granted);
  if (granted && !opened) setOpened(true);
  if (opened) return <ScheduleForm followup={followup} onClose={onClose} />;
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader className="text-left">
          <DialogTitle className="pr-6 font-display text-xl leading-tight font-bold tracking-tight">Definir vencimentos</DialogTitle>
          <DialogDescription className="text-foreground-quiet">Combine com o paciente em quantas vezes e em que dias ele paga, e veja quem está em atraso.</DialogDescription>
        </DialogHeader>
        <StandardPlanNotice feature={INSTALLMENTS_FEATURE} upsell="Parcelas com vencimento estão disponíveis no Standard e no Pró." />
        <DialogFooter><Button type="button" variant="outline" onClick={onClose}>Fechar</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ScheduleForm({ followup, onClose }: { followup: Followup; onClose: () => void }) {
  const save = useSaveSchedule(explained);
  const id = useId();
  const total = followup.priceCents, received = followupBalance(followup)?.received ?? 0;
  const [saved] = useState(followup.installments ?? []);
  // Gerar de novo refaz só o que ainda está em aberto: não parte da data de uma parcela já paga.
  const [open] = useState(() => saved.filter(({ openCents }) => openCents > 0));
  const [parts, setParts] = useState(String(open.length || 3));
  const [first, setFirst] = useState<string | undefined>(() => open[0]?.dueOn ?? addMonths(clinicToday(), 1));
  const [rows, setRows] = useState<Row[]>(() => saved.map(rowOf));
  // O que já entrou vira a primeira parcela, quitada: as novas dividem só o que falta.
  const [paid, setPaid] = useState<Entry | null>(null);
  const [splitError, setSplitError] = useState<string | null>(null), [error, setError] = useState<string | null>(null);

  const cents = rows.map(({ amount }) => parseReais(amount));
  const unread = cents.some((value) => !value);
  const difference = total - (paid?.amountCents ?? 0) - cents.reduce<number>((sum, value) => sum + (value ?? 0), 0);
  const last = cents.at(-1) ?? 0, canFix = !unread && difference !== 0 && last + difference > 0;
  const change = (index: number, next: Partial<Row>) => { setError(null); setRows((current) => current.map((row, at) => at === index ? { ...row, ...next } : row)); };

  function split() {
    const amount = Number(parts), max = MAX_INSTALLMENTS - (received > 0 ? 1 : 0), left = total - received;
    if (!/^\d+$/.test(parts.trim()) || amount < 1 || amount > max) { setSplitError(`Digite de 1 a ${max} parcelas.`); return; }
    if (!first) { setSplitError('Escolha a data da primeira parcela.'); return; }
    if (left < amount) { setSplitError('O valor é pequeno demais para essa quantidade de parcelas.'); return; }
    setSplitError(null);
    setError(null);
    const lastPayment = (followup.payments ?? []).flatMap(({ receivedAt }) => receivedAt ? [clinicToday(new Date(receivedAt))] : []).sort().at(-1) ?? clinicToday();
    // Antes de todas, para os pagamentos quitarem esta primeiro.
    setPaid(received > 0 ? { dueOn: lastPayment < first ? lastPayment : first, amountCents: received } : null);
    setRows(splitMonthly(left, amount, first).map(rowOf));
  }

  function submit() {
    const problem = !rows.length ? 'Gere as parcelas antes de salvar.'
      : rows.some(({ dueOn }) => !dueOn) ? 'Escolha a data de todas as parcelas.'
        : unread ? 'Confira os valores: cada parcela precisa ser maior que zero, como 200,00.'
          : difference ? 'A soma das parcelas precisa ser igual ao valor total.' : null;
    setError(problem);
    if (problem) return;
    const entries = rows.map(({ dueOn }, index) => ({ dueOn: dueOn!, amountCents: cents[index]! }));
    save.mutate({ followupId: followup.id, expectedPriceCents: total, installments: paid ? [paid, ...entries] : entries }, {
      onSuccess: onClose,
      onError: (cause) => {
        if (!(cause instanceof ApiError) || !cause.code || !explained.includes(cause.code)) return;
        setError(cause.code === FOLLOWUP_PRICE_CHANGED ? 'O valor total mudou enquanto você editava. O que você digitou continua aqui: confira a soma com o valor novo e salve de novo.' : cause.message);
      },
    });
  }

  return (
    <CrmDialog
      title={saved.length ? 'Ajustar vencimentos' : 'Definir vencimentos'} submitLabel="Salvar vencimentos" pending={save.isPending} error={error} onSubmit={submit} onClose={onClose}
      description={<>{followup.offerName}, {currency(total)}. São as datas combinadas com o paciente. As parcelas do cartão você escolhe ao registrar o pagamento.</>}
    >
      <div className="schedule-split" role="group" aria-label="Dividir por mês">
        <div>
          <Label htmlFor={`${id}-parts`}>Parcelas</Label>
          <Input
            id={`${id}-parts`} inputMode="numeric" autoComplete="off" value={parts} aria-invalid={splitError ? true : undefined} aria-describedby={splitError ? `${id}-split` : undefined}
            onChange={(event) => { setParts(event.target.value); setSplitError(null); }} onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); split(); } }}
          />
        </div>
        <div>
          <Label htmlFor={`${id}-first`}>Primeira em</Label>
          <DatePicker id={`${id}-first`} value={first} onChange={(next) => { setFirst(next); setSplitError(null); }} />
        </div>
        <Button type="button" variant={rows.length ? 'outline' : 'default'} onClick={split}>{rows.length ? 'Gerar de novo' : 'Gerar'}</Button>
        {splitError && <p id={`${id}-split`} role="alert" className="text-destructive">{splitError}</p>}
      </div>
      {received > 0 && !rows.length && <p className="m-0 text-sm text-foreground-quiet">Já foram recebidos {currency(received)}. As parcelas dividem o que falta: {currency(total - received)}.</p>}
      {rows.length > 0 && (
        <>
          <ol className="schedule-rows" aria-label="Datas e valores">
            {paid && <li><span aria-hidden="true" /> <span>Já recebido</span> <span>{currency(paid.amountCents)}</span></li>}
            {rows.map((row, index) => (
              <li key={index}>
                <span aria-hidden="true">{index + 1}ª</span>
                <Label htmlFor={`${id}-due-${index}`} className="sr-only">Vencimento da {index + 1}ª parcela</Label>
                <DatePicker id={`${id}-due-${index}`} value={row.dueOn} onChange={(dueOn) => change(index, { dueOn })} placeholder="Escolha" />
                <Input aria-label={`Valor da ${index + 1}ª parcela (R$)`} inputMode="decimal" autoComplete="off" value={row.amount} aria-invalid={!cents[index] || undefined} onChange={(event) => change(index, { amount: event.target.value })} />
              </li>
            ))}
          </ol>
          <div className="schedule-sum" data-ok={(!unread && difference === 0) || undefined}>
            <p role="status">{unread ? 'Confira os valores digitados.' : difference === 0 ? `Soma ${currency(total)}, igual ao total.` : difference > 0 ? `Faltam ${currency(difference)} para o total de ${currency(total)}.` : `Passou ${currency(-difference)} do total de ${currency(total)}.`}</p>
            {canFix && <button type="button" className="text-button" onClick={() => change(rows.length - 1, { amount: reaisInput(last + difference) })}>Acertar na última</button>}
          </div>
        </>
      )}
    </CrmDialog>
  );
}
