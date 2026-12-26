import { Plus, Trash2 } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOptGroup, NativeSelectOption } from '@/components/ui/native-select';
import { Textarea } from '@/components/ui/textarea';
import { isExclusiveOption } from '@/lib/exclusiveOptions';
import { conditionOf, conditionWouldCycle, type VisibilityCondition } from '@/lib/conditionalSchema';
import { fieldKindGroups, fieldKinds, hasOptions, kindOf, optionsOf, type FieldKind, type SchemaField } from '@/lib/fieldKinds';
import { alertOf, canAlert, canControlVisibility, fieldsOf, requiredOf, type FieldPatch } from '@/lib/formBuilder';
import { ANAMNESIS_ALERT_LABEL_MAX, type AnamnesisAlertRule } from '@clinicare/config/anamnesis-alerts';

type Props = { fieldKey: string; field: SchemaField; schema: Record<string, unknown>; nameId: string; alerts: boolean; onChange: (patch: FieldPatch) => void };

/** O que se ajusta num campo aberto: nome, tipo, opções, alerta e quando aparece. */
export function FieldSettings({ fieldKey, field, schema, nameId, alerts, onChange }: Props) {
  const kind = kindOf(field), name = field.title || fieldKey, options = optionsOf(field);
  const exclusive = kind === 'multi' ? options.filter(isExclusiveOption).map((option) => `“${option.trim()}”`) : [];
  return (
    <div className="builder-settings">
      <Label className="flex-col items-stretch gap-1.5">
        Nome
        <Input id={nameId} value={field.title ?? ''} onChange={(event) => onChange({ title: event.target.value })} className="h-11 bg-card" />
      </Label>
      <Label className="flex-col items-stretch gap-1.5">
        Tipo
        <NativeSelect className="h-11 bg-card" value={kind} onChange={(event) => onChange({ kind: event.target.value as FieldKind })}>
          {fieldKindGroups.map(({ label, kinds }) => (
            <NativeSelectOptGroup key={label} label={label}>
              {fieldKinds.filter((entry) => kinds.includes(entry.kind)).map((entry) => <NativeSelectOption key={entry.kind} value={entry.kind}>{entry.label}</NativeSelectOption>)}
            </NativeSelectOptGroup>
          ))}
        </NativeSelect>
      </Label>
      {kind === 'notice' && (
        <Label className="col-span-full flex-col items-stretch gap-1.5">
          Texto exibido
          <span className="text-[13px] leading-normal font-normal text-foreground/75">Quebras de linha separam parágrafos. Use **assim** para negrito.</span>
          <Textarea aria-label={`Texto de ${name}`} className="min-h-28 bg-card" value={typeof field.description === 'string' ? field.description : ''} onChange={(event) => onChange({ description: event.target.value })} placeholder="Ex.: Após o preenchimento desta ficha, **será enviado o link de pagamento**." />
        </Label>
      )}
      {hasOptions(kind) && (
        <div className="col-span-full grid gap-2" role="group" aria-label={`Opções de ${name}`}>
          <span className="text-sm font-medium">Opções</span>
          {options.map((option, index) => (
            <div key={`${index}-${option}`} className="flex items-center gap-1">
              <OptionInput label={`Opção ${index + 1}`} option={option} others={options.filter((_, position) => position !== index)} onRename={(text) => onChange({ options: options.map((current, position) => position === index ? text : current) })} />
              <Button type="button" variant="ghost" size="icon" className="size-11" aria-label={`Remover opção ${index + 1}`} disabled={options.length <= 2} onClick={() => onChange({ options: options.filter((_, position) => position !== index) })}><Trash2 aria-hidden="true" /></Button>
            </div>
          ))}
          {exclusive.length > 0 && <p className="m-0 text-[13px] leading-normal text-foreground/75 [overflow-wrap:anywhere]">Quem marcar {exclusive.join(' ou ')} não marca as outras.</p>}
          <Button type="button" variant="outline" className="h-11 justify-self-start" onClick={() => onChange({ options: [...options, newOption(options)] })}><Plus aria-hidden="true" /> Adicionar opção</Button>
        </div>
      )}
      {alerts && canAlert(kind) && <AlertRule field={field} name={name} onChange={(alert) => onChange({ alert })} />}
      <VisibilityRule fieldKey={fieldKey} field={field} schema={schema} onChange={(visibleWhen) => onChange({ visibleWhen })} />
      {kind !== 'notice' && (
        <Label className="col-span-full min-h-11 cursor-pointer">
          <Checkbox checked={requiredOf(schema).includes(fieldKey)} onCheckedChange={(checked) => onChange({ required: checked === true })} /> Obrigatório
        </Label>
      )}
    </div>
  );
}

/** Só vale ao sair do campo: no meio da digitação, um texto igual ao de outra opção trocaria a regra ou o alerta de lugar. */
function OptionInput({ label, option, others, onRename }: { label: string; option: string; others: string[]; onRename: (text: string) => void }) {
  const [text, setText] = useState(option);
  function commit() {
    const next = text.trim();
    if (next === option) return setText(option);
    if (next && !others.includes(next)) return onRename(next);
    toast.error(next ? `Já existe a opção “${next}”.` : 'A opção não pode ficar sem texto.');
    setText(option);
  }
  return <Input aria-label={label} value={text} className="h-11 bg-card" onChange={(event) => setText(event.target.value)} onBlur={commit} />;
}

function newOption(options: string[]) {
  let position = options.length + 1;
  while (options.includes(`Opção ${position}`)) position++;
  return `Opção ${position}`;
}

function Rule({ label, title, children }: { label: string; title: string; children: ReactNode }) {
  return <div className="builder-rule" role="group" aria-label={label}><strong>{title}</strong>{children}</div>;
}

function AlertRule({ field, name, onChange }: { field: SchemaField; name: string; onChange: (rule: AnamnesisAlertRule | null) => void }) {
  const rule = alertOf(field), kind = kindOf(field), label = rule?.label;
  const withLabel = (next: AnamnesisAlertRule) => onChange(label ? { ...next, label } : next);
  const choices = kind === 'boolean' ? [{ label: 'Sim', value: true }, { label: 'Não', value: false }] : optionsOf(field).map((option) => ({ label: option, value: option }));
  const when: Array<string | number | boolean> = rule?.when ?? [], low = Number(field.minimum ?? 0), high = Number(field.maximum ?? 10);
  return (
    <Rule label={`Alerta de ${name}`} title={kind === 'scale' ? 'Avisar a equipe quando a nota for' : 'Avisar a equipe quando a resposta for'}>
      {kind === 'scale' ? (
        <NativeSelect className="h-11 bg-card" aria-label={`Nota que avisa a equipe em ${name}`} value={rule?.min ?? ''} onChange={(event) => event.target.value === '' ? onChange(null) : withLabel({ min: Number(event.target.value) })}>
          <NativeSelectOption value="">Não avisar</NativeSelectOption>
          {Array.from({ length: high - low + 1 }, (_, index) => low + index).map((value) => <NativeSelectOption key={value} value={value}>{value === high ? value : `${value} ou mais`}</NativeSelectOption>)}
        </NativeSelect>
      ) : (
        <div className="builder-checks">
          {choices.map((choice) => (
            <Label key={String(choice.value)} className="min-h-11 cursor-pointer font-normal">
              <Checkbox checked={when.includes(choice.value)} onCheckedChange={(checked) => {
                const next = choices.map(({ value }) => value).filter((value) => value === choice.value ? checked === true : when.includes(value));
                if (next.length) withLabel({ when: next }); else onChange(null);
              }} />
              <span className="min-w-0 leading-snug [overflow-wrap:anywhere]">{choice.label}</span>
            </Label>
          ))}
        </div>
      )}
      {rule
        ? (
          <Label className="flex-col items-stretch gap-1.5">
            Como aparece na ficha (opcional)
            <Input className="h-11 bg-card" maxLength={ANAMNESIS_ALERT_LABEL_MAX} value={label ?? ''} placeholder="Ex.: Gestante" onChange={(event) => { const { label: _previous, ...rest } = rule; onChange(event.target.value ? { ...rest, label: event.target.value } : rest); }} />
          </Label>
        )
        : <p>O aviso aparece no topo da ficha e ao registrar o atendimento. O paciente não vê.</p>}
    </Rule>
  );
}

function VisibilityRule({ fieldKey, field, schema, onChange }: { fieldKey: string; field: SchemaField; schema: Record<string, unknown>; onChange: (condition: VisibilityCondition | null) => void }) {
  const fields = fieldsOf(schema), current = conditionOf(field), name = field.title || fieldKey;
  const candidates = fields.filter(([key, source]) => key !== fieldKey && canControlVisibility(source) && !conditionWouldCycle(schema, fieldKey, key));
  const source = fields.find(([key]) => key === current?.field)?.[1];
  const choices = source ? answersOf(source) : [];

  function selectSource(nextKey: string) {
    const nextSource = fields.find(([key]) => key === nextKey)?.[1];
    onChange(nextSource ? { field: nextKey, equals: answersOf(nextSource)[0]?.value ?? '' } : null);
  }

  return (
    <Rule label={`Visibilidade de ${name}`} title="Mostrar só se">
      {!candidates.length && !current
        ? <p>Para mostrar este campo só em alguns casos, adicione antes um campo Sim/não ou Escolha única.</p>
        : (
          <div className="builder-condition">
            <NativeSelect className="h-11 bg-card" aria-label={`Pergunta que exibe ${name}`} value={current?.field ?? ''} onChange={(event) => selectSource(event.target.value)}>
              <NativeSelectOption value="">Sempre mostrar</NativeSelectOption>
              {candidates.map(([key, candidate]) => <NativeSelectOption key={key} value={key}>{candidate.title || key}</NativeSelectOption>)}
              {source && !candidates.some(([key]) => key === current?.field) && <NativeSelectOption value={current!.field}>{source.title || current!.field}</NativeSelectOption>}
            </NativeSelect>
            {current && source && (
              <>
                <span>for</span>
                <NativeSelect
                  className="h-11 bg-card" aria-label={`Resposta que exibe ${name}`} value={String(current.equals)}
                  onChange={(event) => { const choice = choices.find(({ value }) => String(value) === event.target.value); if (choice) onChange({ field: current.field, equals: choice.value }); }}
                >
                  {choices.map(({ label, value }) => <NativeSelectOption key={label} value={String(value)}>{label}</NativeSelectOption>)}
                </NativeSelect>
              </>
            )}
          </div>
        )}
    </Rule>
  );
}

const answersOf = (source: SchemaField): Array<{ label: string; value: string | boolean }> => kindOf(source) === 'boolean'
  ? [{ label: 'Sim', value: true }, { label: 'Não', value: false }]
  : optionsOf(source).map((option) => ({ label: option, value: option }));

/** A condição em palavras, para o campo fechado. */
export function conditionText(field: SchemaField, schema: Record<string, unknown>): string | null {
  const condition = conditionOf(field), source = fieldsOf(schema).find(([key]) => key === condition?.field)?.[1];
  if (!condition || !source) return null;
  return `Só se “${source.title}” for ${answersOf(source).find(({ value }) => value === condition.equals)?.label ?? String(condition.equals)}`;
}
