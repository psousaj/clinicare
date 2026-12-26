import { anamnesisAlerts } from '@clinicare/config/anamnesis-alerts';
import { useQuery } from '@tanstack/react-query';
import { createFileRoute } from '@tanstack/react-router';
import { TriangleAlert } from 'lucide-react';
import { AnswerSummary } from '@/components/anamnesis/AnswerSummary';
import { PrintPage } from '@/components/finance/PrintPage';
import { usePatient } from '@/components/patient/record';
import { QueryError } from '@/components/QueryState';
import { sectionsOf, visibleSteps } from '@/lib/anamnesisSteps';
import { count } from '@/lib/finance';
import { dateAndTime } from '@/lib/format';
import { usePermissions } from '@/lib/permissions';
import { appliedAnamnesisQuery } from '@/lib/queries';

export const Route = createFileRoute('/_app/pacientes/$patientId/anamneses/$formId/respostas')({ staticData: { access: 'clinical' }, component: AnamnesisAnswers });

/** As respostas de uma anamnese enviada, para ler e imprimir: os alertas primeiro, depois tudo por seção. */
function AnamnesisAnswers() {
  const { patientId, formId } = Route.useParams();
  const detail = useQuery(appliedAnamnesisQuery(formId));
  const { patient } = usePatient(patientId), clinic = usePermissions().account.data?.tenant.name;
  const title = detail.data?.title ?? detail.data?.titleSnapshot ?? 'Anamnese', schema = detail.data?.schemaSnapshot, answers = detail.data?.answers ?? {};
  const alerts = schema ? anamnesisAlerts(schema, answers) : [];
  // A divisão automática é para quem responde: quem lê um formulário sem seções vê uma lista só.
  const steps = schema ? visibleSteps(schema, answers) : [], parts = !schema || sectionsOf(schema).length ? steps : [{ id: 'todas', title: null, fields: steps.flatMap(({ fields }) => fields) }];
  return (
    <PrintPage margin="14mm" title={patient && `${title} ${patient.fullName}`} back={{ to: '/pacientes/$patientId', search: { aba: 'prontuario' } }} backLabel={patient ? `Voltar para ${patient.fullName}` : 'Voltar ao paciente'} ready={!!schema}>
      {detail.isPending && <p role="status" className="m-0 text-sm text-foreground/75">Carregando respostas…</p>}
      {detail.isError && <section className="panel"><QueryError query={detail} /></section>}
      {detail.isSuccess && !schema && <section className="panel" role="status"><p className="m-0 text-sm">Esta anamnese não tem respostas para mostrar.</p></section>}
      {schema && (
        <article data-sheet="statement" aria-label={`Respostas de ${title}`} className="print-sheet paper grid min-w-0 gap-7 rounded-[14px] border border-solid border-border p-4 shadow-xs sm:p-8">
          <header className="grid gap-1">
            <h2 className="m-0 font-display text-2xl leading-tight font-extrabold tracking-tight">{title}</h2>
            {patient && <p className="m-0 text-[15px] font-semibold">{patient.fullName}</p>}
            {detail.data?.submittedAt && <p className="m-0 text-sm text-foreground/75">Respondida em {dateAndTime(detail.data.submittedAt)}{clinic && `, ${clinic}`}</p>}
          </header>
          {alerts.length > 0 && (
            <section aria-labelledby="alertas-titulo" className="answer-alerts keep-together">
              <h3 id="alertas-titulo"><TriangleAlert aria-hidden="true" /> {count(alerts.length, 'resposta pede', 'respostas pedem')} atenção</h3>
              <ul>{alerts.map(({ field, title: question, answer, label }) => <li key={field}>{label && <strong>{label}</strong>}<span>{question} <b>{answer}</b></span></li>)}</ul>
            </section>
          )}
          <AnswerSummary schema={schema} answers={answers} steps={parts} alerts={new Set(alerts.map(({ field }) => field))} />
        </article>
      )}
    </PrintPage>
  );
}
