import '@/components/anamnesis/questions.css';
import type { FieldTemplateProps, ObjectFieldTemplateProps, RJSFSchema, RJSFValidationError, UiSchema, WidgetProps } from '@rjsf/utils';
import type { FormProps } from '@rjsf/core';
import validator from '@rjsf/validator-ajv8';
import { Check } from 'lucide-react';
import { Fragment, useState, type InputHTMLAttributes, type ReactNode } from 'react';
import { isExclusiveOption, toggleOption } from '@/lib/exclusiveOptions';
import { formatCpf, formatDigits, formatPhone, isValidCpf, kindOf, optionsOf, type FieldKind, type FormSchema, type SchemaField } from '@/lib/fieldKinds';

const masks: Partial<Record<FieldKind, (text: string) => string>> = { digits: formatDigits, phone: formatPhone, cpf: formatCpf };
/** Tipo do campo e teclado do celular para cada tipo de pergunta. */
const inputs: Partial<Record<FieldKind, InputHTMLAttributes<HTMLInputElement>>> = {
  number: { type: 'number', inputMode: 'decimal', step: 'any' },
  digits: { inputMode: 'numeric' },
  phone: { type: 'tel', inputMode: 'tel', placeholder: '(11) 99999-9999' },
  cpf: { inputMode: 'numeric', placeholder: '000.000.000-00' },
  email: { type: 'email', inputMode: 'email', autoCapitalize: 'none', spellCheck: false },
  date: { type: 'date', min: '1900-01-01', max: '2199-12-31' },
  time: { type: 'time' },
};
/** Perguntas com mais opções do que isto viram lista suspensa. */
const CARDS_LIMIT = 12;

/**
 * O que o aparelho do paciente pode sugerir. Só quando a pergunta é claramente sobre ele: "Telefone de emergência" não
 * recebe o número da própria pessoa.
 */
export function autofillFor(field: SchemaField): string {
  const title = (field.title ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
  if (/\b(emergencia|responsavel|mae|pai|conjuge|acompanhante|outr[ao]|medic[ao])\b/.test(title)) return 'off';
  switch (kindOf(field)) {
    case 'phone': return 'tel-national';
    case 'email': return 'email';
    case 'date': return /nascimento/.test(title) ? 'bday' : 'off';
    case 'text': return /^(seu )?nome( completo)?$/.test(title) ? 'name' : /^profissao$/.test(title) ? 'organization-title' : /^endereco( completo)?$/.test(title) ? 'street-address' : 'off';
    default: return /^cep$/.test(title) ? 'postal-code' : 'off';
  }
}

const errorId = (id: string) => `${id}-erro`, helpId = (id: string) => `${id}-ajuda`;
const helpOf = (schema: RJSFSchema) => typeof schema.description === 'string' && schema.description.trim() ? schema.description.trim() : null;
const describedBy = (id: string, schema: RJSFSchema, errors?: string[]) => [helpOf(schema) && helpId(id), errors?.length && errorId(id)].filter(Boolean).join(' ') || undefined;

function InputWidget({ id, value, schema, disabled, readonly, required, rawErrors, options, registry, onChange }: WidgetProps) {
  const kind = kindOf(schema as SchemaField), mask = masks[kind];
  const autofill = (registry.formContext as { autofill?: boolean } | undefined)?.autofill;
  const shared = {
    id, value: value ?? '', disabled: disabled || readonly, className: 'question-input',
    autoComplete: autofill ? autofillFor(schema as SchemaField) : 'off',
    'aria-required': required || undefined, 'aria-invalid': rawErrors?.length ? true as const : undefined, 'aria-describedby': describedBy(id, schema, rawErrors),
  };
  if (kind === 'longtext') return <textarea {...shared} rows={3} onChange={(event) => onChange(event.target.value || options.emptyValue)} />;
  return <input type="text" {...inputs[kind]} {...shared} onChange={(event) => onChange((mask ? mask(event.target.value) : event.target.value) || options.emptyValue)} />;
}

function SelectWidget({ id, value, schema, disabled, readonly, required, rawErrors, options, onChange }: WidgetProps) {
  return (
    <select id={id} className="question-input" value={value ?? ''} disabled={disabled || readonly} aria-required={required || undefined} aria-invalid={rawErrors?.length ? true : undefined} aria-describedby={describedBy(id, schema, rawErrors)} onChange={(event) => onChange(event.target.value || options.emptyValue)}>
      <option value="">Escolha uma opção</option>
      {optionsOf(schema as SchemaField).map((option) => <option key={option} value={option}>{option}</option>)}
    </select>
  );
}

/** Uma resposta entre várias: Sim/Não, escolha única e escala. O cartão inteiro é o alvo do toque. */
function RadioWidget({ id, value, schema, disabled, readonly, required, onChange, options }: WidgetProps) {
  const field = schema as SchemaField, kind = kindOf(field), unavailable = disabled || readonly;
  const low = Number(field.minimum ?? 0), high = Number(field.maximum ?? 10);
  const answers: Array<string | number> = kind === 'scale' ? Array.from({ length: high - low + 1 }, (_, index) => low + index) : optionsOf(field);
  return (
    <>
      <div className="question-options" data-kind={kind}>
        {answers.map((answer, index) => (
          <label key={answer} className="question-option">
            {/* O nome do grupo leva o id: a prévia e o formulário podem estar na mesma página. */}
            <input id={`${id}-${index}`} type="radio" name={id} value={answer} checked={value === answer} disabled={unavailable} onChange={() => onChange(answer)} />
            {kind !== 'scale' && <span className="question-mark" aria-hidden="true" />}
            <span>{answer}</span>
          </label>
        ))}
      </div>
      {kind === 'scale' && <p className="question-scale-ends"><span>{low} é o mínimo</span> <span>{high} é o máximo</span></p>}
      {!required && !unavailable && value !== undefined && <button type="button" className="question-clear" onClick={() => onChange(options.emptyValue)}>Limpar resposta</button>}
    </>
  );
}

/** Para quem não vê as marcas saírem sozinhas. */
const clearedText = (cleared: string[]) => cleared.length === 0 ? '' : cleared.length === 1 ? `“${cleared[0]}” foi desmarcada.` : 'As outras opções foram desmarcadas.';

/** Marcar "Nenhum destes" tira as outras, e marcar outra tira "Nenhum destes". */
function CheckboxesWidget({ id, value, schema, disabled, readonly, onChange }: WidgetProps) {
  const selected: unknown[] = Array.isArray(value) ? value : [], answers = optionsOf(schema as SchemaField);
  const [announcement, setAnnouncement] = useState('');
  function toggle(answer: string, checked: boolean) {
    const next = toggleOption(answers, selected, answer, checked);
    setAnnouncement(clearedText(next.cleared));
    onChange(next.selected);
  }
  return (
    <>
      <div className="question-options" data-kind="multi">
        {answers.map((answer, index) => (
          <label key={answer} className="question-option">
            <input id={`${id}-${index}`} type="checkbox" value={answer} checked={selected.includes(answer)} disabled={disabled || readonly} onChange={(event) => toggle(answer, event.target.checked)} />
            <span className="question-mark" data-square aria-hidden="true"><Check /></span>
            <span>{answer}</span>
          </label>
        ))}
      </div>
      {answers.some(isExclusiveOption) && <span className="sr-only" aria-live="polite">{announcement}</span>}
    </>
  );
}

function renderInline(text: string, keyPrefix: string): ReactNode {
  return text.split(/(\*\*[^*]+\*\*)/g).map((part, index) => {
    const bold = /^\*\*(.+)\*\*$/.exec(part);
    return bold ? <strong key={`${keyPrefix}-${index}`}>{bold[1]}</strong> : <Fragment key={`${keyPrefix}-${index}`}>{part}</Fragment>;
  });
}

/** Bloco de texto livre posicionável no formulário (avisos, declarações).
 * Não responde, não valida e nunca entra nas respostas enviadas. */
export function RichText({ text }: { text: string }) {
  const paragraphs = text.split(/\n\s*\n/).map((paragraph) => paragraph.trim()).filter(Boolean);
  if (!paragraphs.length) return null;
  return (
    <>
      {paragraphs.map((paragraph, index) => (
        <p key={index}>
          {paragraph.split('\n').map((line, lineIndex) => (
            <Fragment key={lineIndex}>
              {lineIndex > 0 && <br />}
              {renderInline(line.trim(), `${index}-${lineIndex}`)}
            </Fragment>
          ))}
        </p>
      ))}
    </>
  );
}

function NoticeWidget({ schema }: WidgetProps) {
  const content = typeof schema.description === 'string' ? schema.description.trim() : '';
  if (!content) return null;
  return <div className="question-notice" role="note"><RichText text={content} /></div>;
}

const groupKinds: readonly FieldKind[] = ['boolean', 'choice', 'multi', 'scale'];
const isSelect = (field: SchemaField) => kindOf(field) === 'choice' && optionsOf(field).length > CARDS_LIMIT;

/** Pergunta, ajuda, resposta e erro, ligados para o leitor de tela. Opções vão num `fieldset` com a pergunta de legenda. */
function QuestionTemplate({ id, label, required, hidden, schema, rawErrors, children }: FieldTemplateProps) {
  const field = schema as SchemaField, kind = kindOf(field);
  if (hidden) return <div hidden>{children}</div>;
  if (schema.type === 'object' || kind === 'notice') return children;
  const title = <>{label}{required && <span className="question-required" aria-hidden="true">*</span>}</>;
  const help = helpOf(schema), error = rawErrors?.[0];
  const details = help && <p id={helpId(id)} className="question-help">{help}</p>;
  const problem = error && <p id={errorId(id)} className="question-error">{error}</p>;
  if (groupKinds.includes(kind) && !isSelect(field)) {
    const single = kind !== 'multi';
    return (
      <fieldset className="question" data-question={id} data-invalid={error ? true : undefined} role={single ? 'radiogroup' : undefined} aria-required={single && required ? true : undefined} aria-invalid={single && error ? true : undefined} aria-describedby={describedBy(id, schema, rawErrors)}>
        <legend>{title}{!single && required && <span className="sr-only"> (obrigatória)</span>}</legend>
        {details}{children}{problem}
      </fieldset>
    );
  }
  return (
    <div className="question" data-question={id} data-invalid={error ? true : undefined}>
      <label htmlFor={id}>{title}</label>
      {details}{children}{problem}
    </div>
  );
}

const QuestionList = ({ properties }: ObjectFieldTemplateProps) => <div className="question-list">{properties.map(({ content }) => content)}</div>;

const messages: Record<string, string> = {
  required: 'Campo obrigatório.',
  pattern: 'Formato inválido.',
  format: 'Valor inválido.',
  enum: 'Escolha uma das opções.',
  minimum: 'Valor abaixo do permitido.',
  maximum: 'Valor acima do permitido.',
  type: 'Valor inválido.',
};
/** O que fazer, quando o tipo da pergunta permite dizer. */
const kindMessages: Partial<Record<FieldKind, string>> = {
  phone: 'Digite o telefone com DDD, como (11) 99999-9999.',
  cpf: 'Digite os 11 números do CPF.',
  email: 'Digite um e-mail completo, como nome@exemplo.com.',
  date: 'Escolha uma data válida.',
  digits: 'Digite só números.',
};

function widgetFor(field: SchemaField): string {
  const kind = kindOf(field);
  if (kind === 'notice') return 'notice';
  if (kind === 'multi') return 'answerCheckboxes';
  if (isSelect(field)) return 'answerSelect';
  return groupKinds.includes(kind) ? 'answerRadio' : 'answerInput';
}

function uiSchemaFor(schema: FormSchema): UiSchema {
  const ui: UiSchema = Object.fromEntries(Object.entries(schema.properties ?? {}).map(([key, field]) => [key, { 'ui:widget': widgetFor(field) }]));
  // Ordem visual documentada do RJSF. O array vive no schema porque o `jsonb`
  // reordena as chaves de `properties` ao persistir; chaves fora do array
  // (schemas antigos) caem no `*` na ordem do objeto.
  const order = (schema as Record<string, unknown>)['x-propertyOrder'];
  if (Array.isArray(order)) {
    const known = new Set(Object.keys(schema.properties ?? {}));
    ui['ui:order'] = [...order.filter((key): key is string => typeof key === 'string' && known.has(key)), '*'];
  }
  return ui;
}

function customValidate(schema: FormSchema): NonNullable<FormProps['customValidate']> {
  return (formData, errors) => {
    for (const [key, field] of Object.entries(schema.properties ?? {})) {
      const value = (formData as Record<string, unknown> | undefined)?.[key];
      if (kindOf(field) === 'cpf' && typeof value === 'string' && /^\d{3}\.\d{3}\.\d{3}-\d{2}$/.test(value) && !isValidCpf(value)) {
        (errors as Record<string, { addError: (message: string) => void }>)[key]?.addError('CPF inválido.');
      }
    }
    return errors;
  };
}

// Renderização e validação em português compartilhadas por prévia, formulário público e registro de sessão.
export function schemaFormProps(schema: Record<string, unknown>) {
  const typed = schema as FormSchema;
  return {
    schema: schema as RJSFSchema,
    validator,
    uiSchema: uiSchemaFor(typed),
    widgets: { answerInput: InputWidget, answerSelect: SelectWidget, answerRadio: RadioWidget, answerCheckboxes: CheckboxesWidget, notice: NoticeWidget },
    templates: { FieldTemplate: QuestionTemplate, ObjectFieldTemplate: QuestionList },
    customValidate: customValidate(typed),
    showErrorList: false as const,
    noHtml5Validate: true,
    transformErrors: (errors: RJSFValidationError[]) => errors.map((error) => {
      const field = typed.properties?.[error.property?.replace(/^\./, '') ?? ''];
      const specific = field && ['pattern', 'format'].includes(error.name ?? '') ? kindMessages[kindOf(field)] : undefined;
      return { ...error, message: specific ?? messages[error.name ?? ''] ?? error.message };
    }),
  };
}

export function validateAnswers(schema: Record<string, unknown>, answers: Record<string, unknown>) {
  const props = schemaFormProps(schema);
  return validator.validateFormData(answers, props.schema, props.customValidate, props.transformErrors).errors;
}
