import { useState, type FormEvent, type ReactNode } from 'react';
import { FormField, useFieldErrors } from '@/components/FormField';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Textarea } from '@/components/ui/textarea';
import { Checkbox } from '@/components/ui/checkbox';
import { clinicMonth, clinicToday, expenseCategories, monthName } from '@/lib/finance';
import { currency } from '@/lib/format';
import { parseReais, reaisInput } from '@/lib/money';
import { useDeleteExpense, useSaveExpense, useSetExpensePayment } from '@/lib/queries';
import type { Expense } from '@/lib/schemas';

const MAX_CENTS = 2_147_483_647;

/** Casca dos diálogos do financeiro: título, formulário com erros por campo e ações. */
export function FinanceDialog({ title, description, submitLabel, pending, destructive, form, onSubmit, onClose, children }: {
  title: string; description?: ReactNode; submitLabel: string; pending: boolean; destructive?: boolean;
  form?: React.Ref<HTMLFormElement>; onSubmit: () => void; onClose: () => void; children: ReactNode;
}) {
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto max-sm:p-5">
        <form ref={form} noValidate className="grid min-w-0 gap-5" onSubmit={(event: FormEvent) => { event.preventDefault(); if (!pending) onSubmit(); }}>
          <DialogHeader>
            <DialogTitle className="font-display text-xl font-bold tracking-tight">{title}</DialogTitle>
            <DialogDescription className={description ? 'text-foreground-quiet wrap-anywhere' : 'sr-only'}>{description ?? title}</DialogDescription>
          </DialogHeader>
          {children}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Cancelar</Button>
            <Button type="submit" variant={destructive ? 'destructive' : 'default'} disabled={pending}>{pending ? 'Salvando…' : submitLabel}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Dia do pagamento: obrigatório e nunca no futuro, porque pagamento é um fato. */
const paidOnProblem = (date: string) => !date ? 'Informe o dia do pagamento.' : date > clinicToday() ? 'O dia do pagamento não pode ser no futuro.' : undefined;

/** Cria ou edita. `month`: o mês à vista, de onde sai o vencimento sugerido. */
export function ExpenseFormDialog({ expense, month, onClose }: { expense?: Expense; month?: string; onClose: () => void }) {
  const save = useSaveExpense();
  const [values, setValues] = useState(() => ({
    description: expense?.description ?? '', category: expense?.category as string ?? '', amount: expense ? reaisInput(expense.amountCents) : '',
    dueOn: expense?.dueOn ?? (month && month !== clinicMonth() ? `${month}-01` : clinicToday()), paidOn: clinicToday(),
  }));
  const [paid, setPaid] = useState(false);
  const { form, errors, clear, show } = useFieldErrors(['description', 'category', 'amount', 'dueOn', 'paidOn'] as const);
  const set = (field: keyof typeof values) => (event: { target: { value: string } }) => { setValues({ ...values, [field]: event.target.value }); clear(field); };

  function submit() {
    const cents = parseReais(values.amount);
    if (show({
      description: values.description.trim() ? undefined : 'Diga o que é a despesa.',
      category: values.category ? undefined : 'Escolha a categoria.',
      amount: !cents ? 'Informe um valor maior que zero, como 1.250,00.' : cents > MAX_CENTS ? `O valor vai até ${currency(MAX_CENTS)}.` : undefined,
      dueOn: values.dueOn ? undefined : 'Informe o vencimento.',
      paidOn: paid ? paidOnProblem(values.paidOn) : undefined,
    })) return;
    save.mutate({ id: expense?.id, description: values.description.trim(), category: values.category, amountCents: cents!, dueOn: values.dueOn, paidOn: paid ? values.paidOn : null }, { onSuccess: onClose });
  }

  return (
    <FinanceDialog title={expense ? 'Editar despesa' : 'Nova despesa'} submitLabel={expense ? 'Salvar alterações' : 'Registrar despesa'} pending={save.isPending} form={form} onSubmit={submit} onClose={onClose}>
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField label="Descrição" name="description" error={errors.description} className="sm:col-span-2">
          {(control) => <Input {...control} value={values.description} maxLength={200} autoComplete="off" placeholder="Ex.: Aluguel da sala" onChange={set('description')} />}
        </FormField>
        <FormField label="Categoria" name="category" error={errors.category}>
          {(control) => (
            <NativeSelect {...control} className="[font-family:inherit]" value={values.category} onChange={set('category')}>
              <NativeSelectOption value="">Selecione…</NativeSelectOption>
              {Object.entries(expenseCategories).map(([value, label]) => <NativeSelectOption key={value} value={value}>{label}</NativeSelectOption>)}
            </NativeSelect>
          )}
        </FormField>
        <FormField label="Valor (R$)" name="amount" error={errors.amount}>
          {(control) => <Input {...control} value={values.amount} inputMode="decimal" autoComplete="off" placeholder="0,00" className="tabular-nums" onChange={set('amount')} />}
        </FormField>
        <FormField label="Vencimento" name="dueOn" error={errors.dueOn}>
          {(control) => <Input {...control} type="date" min="2000-01-01" max="2099-12-31" value={values.dueOn} onChange={set('dueOn')} />}
        </FormField>
        {!expense && (
          <div className="grid content-start gap-4 sm:col-span-2 sm:grid-cols-2">
            <Label className="min-h-9 items-center gap-2 self-end"><Checkbox checked={paid} onCheckedChange={(checked) => setPaid(checked === true)} /> Já foi paga</Label>
            {paid && (
              <FormField label="Paga em" name="paidOn" error={errors.paidOn}>
                {(control) => <Input {...control} type="date" min="2000-01-01" max={clinicToday()} value={values.paidOn} onChange={set('paidOn')} />}
              </FormField>
            )}
          </div>
        )}
      </div>
    </FinanceDialog>
  );
}

export function PayExpenseDialog({ expense, onClose }: { expense: Expense; onClose: () => void }) {
  const setPayment = useSetExpensePayment();
  const [paidOn, setPaidOn] = useState(clinicToday);
  const { form, errors, clear, show } = useFieldErrors(['paidOn'] as const);
  return (
    <FinanceDialog
      title="Marcar como paga" description={`${expense.description}, ${currency(expense.amountCents)}`} submitLabel="Marcar como paga" pending={setPayment.isPending} form={form} onClose={onClose}
      onSubmit={() => { if (!show({ paidOn: paidOnProblem(paidOn) })) setPayment.mutate({ id: expense.id, paidOn }, { onSuccess: onClose }); }}
    >
      <FormField label="Paga em" name="paidOn" error={errors.paidOn} hint={paidOn && !paidOnProblem(paidOn) ? `Entra nas despesas pagas de ${monthName(paidOn.slice(0, 7))}.` : undefined}>
        {(control) => <Input {...control} type="date" min="2000-01-01" max={clinicToday()} value={paidOn} onChange={(event) => { setPaidOn(event.target.value); clear('paidOn'); }} />}
      </FormField>
    </FinanceDialog>
  );
}

export function DeleteExpenseDialog({ expense, onClose }: { expense: Expense; onClose: () => void }) {
  const remove = useDeleteExpense();
  const [reason, setReason] = useState('');
  const { form, errors, clear, show } = useFieldErrors(['reason'] as const);
  return (
    <FinanceDialog
      title="Excluir despesa" destructive submitLabel="Excluir despesa" pending={remove.isPending} form={form} onClose={onClose}
      description={`${expense.description}, ${currency(expense.amountCents)}, sai da lista e dos totais${expense.paidOn ? `, inclusive das despesas pagas de ${monthName(expense.paidOn.slice(0, 7))}` : ''}.`}
      onSubmit={() => { if (!show({ reason: reason.trim() ? undefined : 'Diga por que está excluindo.' })) remove.mutate({ id: expense.id, reason: reason.trim() }, { onSuccess: onClose }); }}
    >
      <FormField label="Motivo" name="reason" error={errors.reason}>
        {(control) => <Textarea {...control} rows={3} maxLength={500} value={reason} placeholder="Ex.: lançada em duplicidade" onChange={(event) => { setReason(event.target.value); clear('reason'); }} />}
      </FormField>
    </FinanceDialog>
  );
}
