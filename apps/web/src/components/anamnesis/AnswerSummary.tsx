import { TriangleAlert } from 'lucide-react';
import { useId } from 'react';
import { orderedPropertyEntries } from '@/lib/conditionalSchema';
import { kindOf, type SchemaField } from '@/lib/fieldKinds';
import { answerText, type FormStep } from '@/lib/anamnesisSteps';
import './anamnesis.css';

type Props = {
  schema: Record<string, unknown>;
  answers: Record<string, unknown>;
  steps: FormStep[];
  /** Perguntas cuja resposta avisa a equipe. Só nas telas da clínica. */
  alerts?: ReadonlySet<string>;
  onEdit?: (step: FormStep) => void;
};

/** As respostas em pares de pergunta e resposta, por etapa: a revisão do paciente e a leitura da clínica. */
export function AnswerSummary({ schema, answers, steps, alerts, onEdit }: Props) {
  const id = useId(), properties = new Map(orderedPropertyEntries(schema) as Array<[string, SchemaField]>);
  const parts = steps.map((step) => ({ step, questions: step.fields.filter((key) => kindOf(properties.get(key)!) !== 'notice') })).filter(({ questions }) => questions.length > 0);
  return (
    <div className="answer-summary">
      {parts.map(({ step, questions }, index) => {
        const title = step.title ?? (parts.length > 1 ? `Parte ${index + 1}` : 'Respostas');
        return (
          <section key={step.id} aria-labelledby={`${id}-${index}`}>
            <header>
              <h3 id={`${id}-${index}`}>{title}</h3>
              {onEdit && <button type="button" onClick={() => onEdit(step)}>Alterar{' '}<span className="sr-only">{title}</span></button>}
            </header>
            <dl>
              {questions.map((key) => {
                const field = properties.get(key)!, answer = answerText(field, answers[key]), alert = alerts?.has(key);
                return (
                  <div key={key} data-alert={alert || undefined}>
                    <dt>{field.title || key}</dt>
                    <dd data-empty={answer === null || undefined}>
                      {alert && <TriangleAlert aria-hidden="true" />}
                      <span>{answer ?? 'Não respondida'}{alert && <>{' '}<span className="sr-only">(alerta)</span></>}</span>
                    </dd>
                  </div>
                );
              })}
            </dl>
          </section>
        );
      })}
    </div>
  );
}
