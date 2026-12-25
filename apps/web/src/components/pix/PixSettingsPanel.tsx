import { normalizePixKey, PixError, pixMerchantCity, pixMerchantName, type PixKeyType } from '@clinicare/config/pix';
import { useQuery } from '@tanstack/react-query';
import { useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { PixQr } from '@/components/pix/PixQr';
import { QueryError } from '@/components/QueryState';
import { StandardPlanNotice } from '@/components/StandardPlanNotice';
import { StatusBadge } from '@/components/StatusBadge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { ApiError } from '@/lib/api';
import { PIX_FIELD_ERRORS, pixSettingsQuery, useRemovePixSettings, useSavePixSettings, type PixSettingsInput } from '@/lib/queries';
import type { PixSettings } from '@/lib/schemas';

const keyTypes: Record<PixKeyType, { label: string; example: string; inputMode?: 'numeric' | 'tel' | 'email' }> = {
  cpf: { label: 'CPF', example: '000.000.000-00', inputMode: 'numeric' },
  cnpj: { label: 'CNPJ', example: '00.000.000/0000-00' },
  email: { label: 'E-mail', example: 'contato@clinica.com.br', inputMode: 'email' },
  phone: { label: 'Celular', example: '(85) 91234-5678', inputMode: 'tel' },
  random: { label: 'Chave aleatória', example: '00000000-0000-0000-0000-000000000000' },
};
const NAME_LIMIT = 25, CITY_LIMIT = 15;
type FieldName = keyof PixSettingsInput;
type FieldErrors = Partial<Record<FieldName, string>>;
const fieldOf = (code: string | undefined): FieldName | undefined => PIX_FIELD_ERRORS[code as keyof typeof PIX_FIELD_ERRORS];

/** A mesma conferência da API, campo a campo, para mostrar tudo o que falta de uma vez. */
function validate(form: PixSettingsInput): FieldErrors {
  const errors: FieldErrors = {};
  if (!form.key.trim()) errors.key = 'Informe a chave Pix.';
  else {
    try {
      normalizePixKey(form.keyType as PixKeyType, form.key);
    } catch (error) {
      errors.key = error instanceof PixError ? error.message : 'Chave Pix inválida.';
    }
  }
  if (!pixMerchantName(form.merchantName)) errors.merchantName = 'Informe o nome do recebedor.';
  if (!pixMerchantCity(form.merchantCity)) errors.merchantCity = 'Informe a cidade do recebedor.';
  return errors;
}

// Configurações > Pix. A chave pode ser cadastrada em qualquer plano; cobrar com ela exige `finance.pix_charge`.
export function PixSettingsPanel() {
  const settings = useQuery(pixSettingsQuery);
  // Aqui, e não no formulário: na primeira chave ele sai da tela antes de a gravação avisar que terminou.
  const save = useSavePixSettings(), remove = useRemovePixSettings();
  const [editing, setEditing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const change = useRef<HTMLButtonElement>(null), panel = useRef<HTMLElement>(null);
  const saved = settings.data?.configured ? settings.data : null;
  // O botão que abriu o formulário ou a remoção pode ter sumido: o foco volta para o painel.
  const focusPanel = () => requestAnimationFrame(() => (change.current ?? panel.current)?.focus());

  return (
    <section ref={panel} tabIndex={-1} className="panel grid gap-4 outline-none" aria-label="Pix">
      <div className="panel-header mb-0">
        <div><div className="section-kicker">PIX</div><h2>Chave que recebe as cobranças</h2></div>
        {settings.data && <StatusBadge tone={saved ? 'success' : 'warning'}>{saved ? 'Cadastrada' : 'Não cadastrada'}</StatusBadge>}
      </div>
      <StandardPlanNotice feature="finance.pix_charge" upsell="Cobrar no Pix com QR está disponível no Standard e no Pró. A chave cadastrada aqui fica guardada até lá." />
      <QueryError query={settings} />
      {settings.isPending && <p role="status" className="m-0 text-sm text-muted-foreground">Carregando a chave Pix…</p>}
      {settings.data && (editing || !saved) && <PixForm saved={saved} save={save} onCancel={saved ? () => { setEditing(false); focusPanel(); } : undefined} onSaved={() => { setEditing(false); focusPanel(); }} />}
      {saved && !editing && (
        <div className="grid items-start gap-6 lg:grid-cols-2">
          <div className="grid gap-4">
            <dl className="m-0 grid gap-3">
              <Detail term={`Chave (${keyTypes[saved.keyType!].label})`}>{saved.key}</Detail>
              <Detail term="Nome no QR">{saved.qrMerchantName}</Detail>
              <Detail term="Cidade no QR">{saved.qrMerchantCity}</Detail>
            </dl>
            <div className="flex flex-wrap gap-2">
              <Button ref={change} type="button" variant="outline" onClick={() => setEditing(true)}>Trocar chave ou dados</Button>
              <Button type="button" variant="ghost" className="text-destructive" onClick={() => setRemoving(true)}>Remover chave</Button>
            </div>
          </div>
          {saved.testPayload && (
            <section aria-label="QR de teste" className="grid gap-3 rounded-lg border border-border p-4">
              <h3 className="m-0 text-sm font-semibold">Teste antes de cobrar</h3>
              <ol className="m-0 grid gap-1 pl-5 text-sm">
                <li>Abra o app do seu banco e leia este QR, que está sem valor.</li>
                <li>Confira se o nome que aparece é o de quem deve receber.</li>
                <li><strong>Não pague.</strong> Feche o app depois de conferir.</li>
              </ol>
              <PixQr payload={saved.testPayload} label={`QR de teste, sem valor, para ${saved.qrMerchantName}`} />
            </section>
          )}
        </div>
      )}
      {removing && (
        <ConfirmDialog
          title="Remover a chave Pix?" confirmLabel="Remover chave" pendingLabel="Removendo…" destructive pending={remove.isPending} onClose={() => setRemoving(false)}
          onConfirm={() => remove.mutate(undefined, { onSuccess: () => setRemoving(false) })}
          onCloseAutoFocus={(event) => { if (!change.current) { event.preventDefault(); panel.current?.focus(); } }}
        >
          Ninguém da equipe consegue gerar novas cobranças até você cadastrar outra. Os QR já enviados continuam válidos no banco e pagam para a chave atual.
        </ConfirmDialog>
      )}
    </section>
  );
}

const Detail = ({ term, children }: { term: string; children: ReactNode }) => (
  <div className="min-w-0"><dt className="text-xs font-medium text-muted-foreground">{term}</dt><dd className="m-0 mt-0.5 text-sm font-semibold break-all">{children}</dd></div>
);

function PixForm({ saved, save, onCancel, onSaved }: { saved: PixSettings | null; save: ReturnType<typeof useSavePixSettings>; onCancel?: () => void; onSaved: () => void }) {
  const [form, setForm] = useState<PixSettingsInput>({ keyType: saved?.keyType ?? 'cnpj', key: saved?.key ?? '', merchantName: saved?.merchantName ?? '', merchantCity: saved?.merchantCity ?? '' });
  const [errors, setErrors] = useState<FieldErrors>({});
  const [confirming, setConfirming] = useState(false);
  const id = useId();
  const formElement = useRef<HTMLFormElement>(null);
  const type = keyTypes[form.keyType as PixKeyType];

  const set = (field: FieldName, value: string) => {
    setForm((current) => ({ ...current, [field]: value }));
    setErrors(({ [field]: _cleared, ...others }) => others);
  };
  function show(next: FieldErrors) {
    setErrors(next);
    const first = (['keyType', 'key', 'merchantName', 'merchantCity'] as const).find((field) => next[field]);
    if (first) requestAnimationFrame(() => (formElement.current?.elements.namedItem(first) as HTMLElement | null)?.focus());
  }
  const send = () => save.mutate(form, {
    onSuccess: onSaved,
    onError: (error) => {
      const field = error instanceof ApiError ? fieldOf(error.code) : undefined;
      setConfirming(false);
      if (field) show({ [field]: error.message });
    },
  });
  function submit(event: FormEvent) {
    event.preventDefault();
    const problems = validate(form);
    show(problems);
    if (Object.keys(problems).length) return;
    // A primeira chave não troca nada; daí em diante, a mudança muda para onde vai o dinheiro.
    if (saved) setConfirming(true);
    else send();
  }
  const describe = (field: FieldName, hint = false) => ({
    id: `${id}-${field}`, name: field, 'aria-invalid': errors[field] ? true : undefined,
    'aria-describedby': [hint && `${id}-${field}-hint`, errors[field] && `${id}-${field}-error`].filter(Boolean).join(' ') || undefined,
  });
  const problem = (field: FieldName) => errors[field] && <p id={`${id}-${field}-error`} className="m-0 text-sm text-destructive">{errors[field]}</p>;
  const asPrinted = (field: 'merchantName' | 'merchantCity', printed: string, limit: number) => (
    <p id={`${id}-${field}-hint`} className="m-0 text-xs text-muted-foreground">
      {printed ? <>No QR: <strong className="text-foreground">{printed}</strong> ({printed.length} de {limit})</> : `Sai sem acento e com até ${limit} caracteres.`}
    </p>
  );

  return (
    <form ref={formElement} onSubmit={submit} noValidate className="grid gap-4">
      <div className="grid gap-4 sm:grid-cols-[180px_minmax(0,1fr)]">
        <div className="grid content-start gap-1.5">
          <Label htmlFor={`${id}-keyType`}>Tipo da chave</Label>
          <NativeSelect {...describe('keyType')} value={form.keyType} onChange={(event) => { set('keyType', event.target.value); setErrors(({ key: _key, ...others }) => others); }}>
            {Object.entries(keyTypes).map(([value, { label }]) => <NativeSelectOption key={value} value={value}>{label}</NativeSelectOption>)}
          </NativeSelect>
          {problem('keyType')}
        </div>
        <div className="grid content-start gap-1.5">
          <Label htmlFor={`${id}-key`}>Chave Pix</Label>
          <Input {...describe('key')} value={form.key} placeholder={type.example} inputMode={type.inputMode} autoComplete="off" autoCapitalize="none" spellCheck={false} onChange={(event) => set('key', event.target.value)} />
          {problem('key')}
        </div>
        <div className="grid content-start gap-1.5 sm:col-span-2">
          <Label htmlFor={`${id}-merchantName`}>Nome do recebedor</Label>
          <Input {...describe('merchantName', true)} value={form.merchantName} maxLength={100} autoComplete="off" placeholder="Como está na conta do banco" onChange={(event) => set('merchantName', event.target.value)} />
          {asPrinted('merchantName', pixMerchantName(form.merchantName), NAME_LIMIT)}
          {problem('merchantName')}
        </div>
        <div className="grid content-start gap-1.5 sm:col-span-2">
          <Label htmlFor={`${id}-merchantCity`}>Cidade do recebedor</Label>
          <Input {...describe('merchantCity', true)} value={form.merchantCity} maxLength={100} autoComplete="off" placeholder="Ex.: Juazeiro do Norte" onChange={(event) => set('merchantCity', event.target.value)} />
          {asPrinted('merchantCity', pixMerchantCity(form.merchantCity), CITY_LIMIT)}
          {problem('merchantCity')}
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={save.isPending}>{save.isPending ? 'Salvando…' : 'Salvar chave Pix'}</Button>
        {onCancel && <Button type="button" variant="outline" disabled={save.isPending} onClick={onCancel}>Cancelar</Button>}
      </div>
      {confirming && (
        <ConfirmDialog title="Trocar os dados do Pix?" confirmLabel="Trocar" pendingLabel="Salvando…" pending={save.isPending} onClose={() => setConfirming(false)} onConfirm={send}>
          As próximas cobranças da clínica passam a ir para <strong className="break-all">{form.key.trim()}</strong>, em nome de {pixMerchantName(form.merchantName)}. Os QR já enviados continuam pagando para a chave atual.
        </ConfirmDialog>
      )}
    </form>
  );
}
