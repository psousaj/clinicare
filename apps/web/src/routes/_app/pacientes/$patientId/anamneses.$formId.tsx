import { useQuery } from '@tanstack/react-query';
import { createFileRoute, Link, Outlet, useMatch, useNavigate } from '@tanstack/react-router';
import { ArrowLeft, BookOpenText } from 'lucide-react';
import { useState } from 'react';
import { ARCHIVED_TEXT } from '@/components/patient/ArchivedPatient';
import { usePatient } from '@/components/patient/record';
import { QueryError } from '@/components/QueryState';
import { SteppedForm, type FormPlace } from '@/components/anamnesis/SteppedForm';
import { Button } from '@/components/ui/button';
import { patientHistoryQuery, useAnswerAnamnesis } from '@/lib/queries';

export const Route = createFileRoute('/_app/pacientes/$patientId/anamneses/$formId')({ staticData: { access: 'clinical' }, component: FillAnamnesis });

function FillAnamnesis() {
  const { patientId, formId } = Route.useParams();
  const navigate = useNavigate();
  const history = useQuery(patientHistoryQuery(patientId));
  const { patient, archived } = usePatient(patientId);
  const answer = useAnswerAnamnesis();
  const [answers, setAnswers] = useState<Record<string, unknown>>({}), [place, setPlace] = useState<FormPlace>({ step: '' });
  // A página de respostas é rota filha: quando ativa, o pai só cede o lugar.
  const respostasActive = !!useMatch({ from: '/_app/pacientes/$patientId/anamneses/$formId/respostas', shouldThrow: false });
  if (respostasActive) return <Outlet />;
  const form = history.data?.events.find((event) => event.type === 'anamnesis' && event.details?.id === formId)?.details as {
    id: string; title?: string; titleSnapshot?: string; schemaSnapshot?: Record<string, unknown>; submittedAt?: string | null;
  } | undefined;
  async function submit(value: Record<string, unknown>) {
    await answer.mutateAsync({ id: formId, answers: value });
    await navigate({ to: '/pacientes/$patientId', params: { patientId } });
  }

  return (
    <section className="panel grid gap-4">
      <div className="panel-header">
        <div>
          <Link to="/pacientes/$patientId" params={{ patientId }} className="text-button mb-2"><ArrowLeft size={14} /> {patient?.fullName ?? 'Paciente'}</Link>
          <h2>{form ? form.titleSnapshot ?? form.title : 'Anamnese'}</h2>
          <p className="section-note m-0">Preenchimento na clínica{patient ? ` · ${patient.fullName}` : ''}</p>
        </div>
      </div>
      <QueryError query={history} />
      {history.isSuccess && !form && <p className="section-note" role="alert">Anamnese não encontrada.</p>}
      {form?.submittedAt && (
        <div className="grid gap-2">
          <p className="section-note m-0" role="status">Esta anamnese já foi respondida.</p>
          <div>
            <Button size="sm" asChild>
              <Link to="/pacientes/$patientId/anamneses/$formId/respostas" params={{ patientId, formId: form.id }}>
                <BookOpenText /> Ver respostas
              </Link>
            </Button>
          </div>
        </div>
      )}
      {form && !form.submittedAt && archived && <p className="m-0 text-sm text-foreground-quiet" role="status">{ARCHIVED_TEXT}</p>}
      {form && !form.submittedAt && !archived && form.schemaSnapshot && (
        <div className="max-w-2xl">
          <SteppedForm
            schema={form.schemaSnapshot}
            answers={answers}
            onChange={setAnswers}
            place={place}
            onPlace={setPlace}
            onSubmit={(value) => { submit(value).catch(() => undefined); }}
            pending={answer.isPending}
            submitLabel={answer.isPending ? 'Salvando…' : 'Salvar respostas'}
          />
        </div>
      )}
    </section>
  );
}
