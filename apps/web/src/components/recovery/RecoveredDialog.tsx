import { useState } from 'react';
import { CrmDialog } from '@/components/crm/CrmDialog';
import { FormField, useFieldErrors } from '@/components/FormField';
import { Input } from '@/components/ui/input';
import { ApiError } from '@/lib/api';
import { parseReais, reaisInput } from '@/lib/money';
import { RECOVERY_ALREADY_RECOVERED } from '@/lib/queries';
import type { RecoveryItem } from '@/lib/schemas';

const MAX_CENTS = 2_147_483_647;

/** Quanto voltou. O valor em jogo já vem preenchido, e a equipe corrige para o que de fato entrou. */
export function RecoveredDialog({ item, pending, onConfirm, onClose, onCloseAutoFocus }: { item: RecoveryItem; pending: boolean; onConfirm: (valueCents: number) => Promise<unknown>; onClose: () => void; onCloseAutoFocus: (event: Event) => void }) {
  const [value, setValue] = useState(item.valueCents ? reaisInput(item.valueCents) : '');
  const [refusal, setRefusal] = useState<string | null>(null);
  const { form, errors, clear, show } = useFieldErrors(['value'] as const);
  async function submit() {
    const cents = parseReais(value);
    if (show({ value: !cents || cents > MAX_CENTS ? 'Escreva o valor em reais, maior que zero, como 350,00.' : undefined })) return;
    setRefusal(null);
    try {
      await onConfirm(cents!);
      onClose();
    } catch (error) {
      setRefusal(error instanceof ApiError && error.code === RECOVERY_ALREADY_RECOVERED
        ? `Alguém já marcou este item como recuperado, com outro valor, e é esse que conta no mês. Para corrigir, quem marcou precisa desfazer em “Feito agora”, no Radar, e marcar de novo.`
        : (error as Error).message);
    }
  }
  return (
    <CrmDialog
      title={`Quanto voltou com ${item.person.name}?`} description="O valor entra no recuperado do mês. Não é um pagamento: o que foi recebido continua sendo registrado no Financeiro."
      submitLabel="Marcar recuperado" pending={pending} error={refusal} form={form} onSubmit={() => void submit()} onClose={onClose} onCloseAutoFocus={onCloseAutoFocus}
    >
      <FormField label="Valor recuperado (R$)" name="value" error={errors.value}>
        {(control) => <Input {...control} inputMode="decimal" autoComplete="off" placeholder="0,00" value={value} onChange={(event) => { setValue(event.target.value); clear('value'); }} />}
      </FormField>
    </CrmDialog>
  );
}
