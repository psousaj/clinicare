import Form from '@rjsf/core';
import type { ErrorSchema } from '@rjsf/utils';
import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { AnswerSummary } from '@/components/anamnesis/AnswerSummary';
import { Button } from '@/components/ui/button';
import { answeredOnly, answerProblems, isAnswered, visibleSteps, type FormStep } from '@/lib/anamnesisSteps';
import { answersForSchema, answersForWidgets, answersFromWidgets, schemaForWidgets } from '@/lib/conditionalSchema';
import { schemaFormProps } from '@/lib/schemaUi';
import './anamnesis.css';

/** Onde a pessoa está: numa etapa ou, com `null`, na revisão. `reviewing`: veio da revisão e volta para ela. */
export type FormPlace = { step: string | null; reviewing?: boolean };

type Props = {
  schema: Record<string, unknown>;
  answers: Record<string, unknown>;
  onChange: (answers: Record<string, unknown>) => void;
  place: FormPlace;
  onPlace: (place: FormPlace) => void;
  /** Sem ele, é uma prévia: a revisão mostra tudo e não envia. */
  onSubmit?: (answers: Record<string, unknown>) => void;
  submitLabel?: string;
  pending?: boolean;
  /** Dentro de outro formulário da página, ou numa prévia: sem `<form>` próprio e sem rolar a página. */
  embedded?: boolean;
  /** Só no aparelho do paciente: na clínica, o navegador sugeriria os dados de quem trabalha nela. */
  autofill?: boolean;
  /** Aviso no começo da etapa em que o rascunho foi retomado. */
  resumed?: boolean;
  /** Avisos acima dos botões. */
  notice?: ReactNode;
  /** Ação secundária, abaixo dos botões. */
  extra?: ReactNode;
};

const noSubmit = <></>;

/** Um formulário de anamnese em etapas curtas, com validação por etapa e revisão no fim. */
export function SteppedForm({ schema, answers, onChange, place, onPlace, onSubmit, submitLabel = 'Enviar', pending, embedded, autofill = false, resumed, notice, extra }: Props) {
  const steps = visibleSteps(schema, answers), root = useRef<HTMLDivElement & HTMLFormElement>(null), heading = useRef<HTMLHeadingElement>(null);
  const reviewing = place.step === null;
  const index = reviewing ? steps.length : Math.max(0, steps.findIndex(({ id }) => id === place.step)), step = steps[index];
  const [errors, setErrors] = useState<Record<string, string>>({});
  // Só navegar por aqui move o foco: uma mudança de fora (a prévia do editor) não pode tirá-lo de quem digita.
  const [focus, setFocus] = useState<{ field: string | null } | null>(null);
  const prefix = `q${useId().replace(/[^\w-]/g, '')}`, progressId = `${prefix}-progresso`;

  useEffect(() => {
    if (!focus) return;
    const question = focus.field === null ? null : [...root.current?.querySelectorAll<HTMLElement>('[data-question]') ?? []].find(({ dataset }) => dataset.question === `${prefix}_${focus.field}`);
    const control = question?.querySelector<HTMLElement>('input:checked, input, textarea, select') ?? heading.current;
    control?.focus({ preventScroll: true });
    if (embedded) {
      const scroller = root.current?.closest<HTMLElement>('[data-form-scroller]');
      if (scroller) scroller.scrollTop = question ? question.offsetTop - 24 : root.current!.offsetTop - 16;
    } else (question ?? root.current)?.scrollIntoView?.({ block: question ? 'center' : 'start' });
  }, [focus, embedded, prefix]);

  function go(next: FormPlace, field: string | null = null) {
    onPlace(next);
    setFocus({ field });
  }
  /** Tudo certo? Senão, leva à primeira etapa com problema. */
  function settle(problems: Record<string, string>, reviewingNext: boolean) {
    setErrors(problems);
    const pendingStep = steps.find(({ fields }) => fields.some((key) => key in problems));
    if (!pendingStep) return true;
    go({ step: pendingStep.id, reviewing: reviewingNext }, pendingStep.fields.find((key) => key in problems)!);
    return false;
  }
  function advance() {
    if (pending) return;
    const problems = answerProblems(schema, answers);
    if (reviewing) {
      if (settle(problems, true)) onSubmit?.(answeredOnly(schema, answers));
      return;
    }
    const here = Object.fromEntries(Object.entries(problems).filter(([key]) => step?.fields.includes(key)));
    if (Object.keys(here).length) {
      setErrors(here);
      setFocus({ field: step!.fields.find((key) => key in here)! });
      return;
    }
    const next = steps[index + 1];
    if (next && !place.reviewing) {
      setErrors({});
      return go({ step: next.id });
    }
    if (settle(problems, !!place.reviewing)) go({ step: null });
  }
  function back() {
    setErrors({});
    go({ step: steps[index - 1]!.id });
  }
  function change(formData: Record<string, unknown> | undefined) {
    const typed = answersFromWidgets(schema, formData ?? {}), next = { ...answers };
    for (const key of step!.fields) {
      // O RJSF devolve lista vazia para múltipla escolha intocada: não é resposta.
      if (typed[key] === undefined || (Array.isArray(typed[key]) && !isAnswered(typed[key]))) delete next[key];
      else next[key] = typed[key];
    }
    const kept = answersForSchema(schema, next), changed = step!.fields.filter((key) => JSON.stringify(kept[key]) !== JSON.stringify(answers[key]));
    if (!changed.length) return;
    setErrors((current) => Object.fromEntries(Object.entries(current).filter(([key]) => !changed.includes(key))));
    onChange(kept);
  }

  if (!steps.length) return <p className="step-empty">Este formulário não tem perguntas.</p>;
  const Shell = embedded ? 'div' : 'form', problemCount = step ? step.fields.filter((key) => key in errors).length : 0;
  return (
    <Shell ref={root} className="stepped-form" {...(embedded ? {} : { noValidate: true, onSubmit: (event: FormEvent) => { event.preventDefault(); advance(); } })}>
      <header className="step-header">
        {steps.length > 1 && <div className="step-track" aria-hidden="true">{steps.map(({ id }, position) => <span key={id} data-done={position <= index || undefined} />)}</div>}
        {reviewing ? (
          <>
            <h2 ref={heading} tabIndex={-1}>Confira suas respostas</h2>
            <p>{onSubmit ? 'Está tudo certo? Para mudar algo, toque em Alterar.' : 'O paciente confere tudo aqui antes de enviar.'}</p>
          </>
        ) : <StepHeading step={step!} position={index + 1} total={steps.length} progressId={progressId} heading={heading} />}
      </header>
      {resumed && !reviewing && <p role="status" className="step-resumed">Você parou nesta parte. O que já respondeu está guardado.</p>}
      {reviewing
        ? <AnswerSummary schema={schema} answers={answers} steps={steps} onEdit={(target) => { setErrors({}); go({ step: target.id, reviewing: true }); }} />
        : <Questions key={step!.id} schema={schema} answers={answers} step={step!} errors={errors} idPrefix={prefix} autofill={autofill} disabled={pending} onChange={change} />}
      {notice}
      <p role="status" className="step-problems">{problemCount > 0 && (problemCount === 1 ? 'Falta corrigir 1 resposta nesta parte.' : `Falta corrigir ${problemCount} respostas nesta parte.`)}</p>
      <div className="step-actions">
        {index > 0 && !place.reviewing && <Button type="button" variant="outline" disabled={pending} onClick={back}>Voltar</Button>}
        {(!reviewing || onSubmit) && (
          <Button type={embedded ? 'button' : 'submit'} data-main disabled={pending} onClick={embedded ? advance : undefined}>
            {reviewing ? submitLabel : place.reviewing ? 'Voltar à revisão' : index === steps.length - 1 ? 'Revisar respostas' : 'Continuar'}
          </Button>
        )}
      </div>
      {extra && <div className="step-extra">{extra}</div>}
    </Shell>
  );
}

function StepHeading({ step, position, total, progressId, heading }: { step: FormStep; position: number; total: number; progressId: string; heading: React.Ref<HTMLHeadingElement> }) {
  // Sem nome de seção, a posição é o próprio título; numa etapa só, não há o que anunciar na tela.
  if (!step.title) return <h2 ref={heading} tabIndex={-1} className={total > 1 ? undefined : 'sr-only'}>{total > 1 ? `Parte ${position} de ${total}` : 'Perguntas'}</h2>;
  return (
    <>
      {total > 1 && <p id={progressId} className="step-position">{position} de {total}</p>}
      <h2 ref={heading} tabIndex={-1} aria-describedby={total > 1 ? progressId : undefined}>{step.title}</h2>
      {step.description && <p>{step.description}</p>}
    </>
  );
}

function Questions({ schema, answers, step, errors, idPrefix, autofill, disabled, onChange }: { schema: Record<string, unknown>; answers: Record<string, unknown>; step: FormStep; errors: Record<string, string>; idPrefix: string; autofill: boolean; disabled?: boolean; onChange: (formData: Record<string, unknown> | undefined) => void }) {
  const properties = schema.properties as Record<string, Record<string, unknown>>, required = Array.isArray(schema.required) ? schema.required as string[] : [];
  const part = { type: 'object', properties: Object.fromEntries(step.fields.map((key) => [key, properties[key]!])), required: required.filter((key) => step.fields.includes(key)), 'x-propertyOrder': step.fields };
  // Quem valida é a etapa; o RJSF só mostra. Referências estáveis: sem elas ele se recalcula a cada letra.
  const extraErrors = useMemo(() => Object.fromEntries(Object.entries(errors).map(([key, message]) => [key, { __errors: [message] }])) as ErrorSchema, [errors]);
  const formContext = useMemo(() => ({ autofill }), [autofill]);
  const values = Object.fromEntries(step.fields.filter((key) => answers[key] !== undefined).map((key) => [key, answers[key]]));
  return (
    <>
      {part.required.length > 0 && <p className="step-required"><span aria-hidden="true">*</span> resposta obrigatória</p>}
      <Form tagName="div" {...schemaFormProps(schemaForWidgets(part))} idPrefix={idPrefix} formData={answersForWidgets(part, values)} formContext={formContext} extraErrors={extraErrors} noValidate disabled={disabled} onChange={({ formData }) => onChange(formData as Record<string, unknown> | undefined)}>
        {noSubmit}
      </Form>
    </>
  );
}
