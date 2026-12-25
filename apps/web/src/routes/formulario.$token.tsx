import { useQuery } from '@tanstack/react-query';
import { createFileRoute } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import { consentFailure, ConsentField } from '@/components/ConsentField';
import { SchemaForm } from '@/components/SchemaForm';
import { Button } from '@/components/ui/button';
import { ApiError, RATE_LIMITED } from '@/lib/api';
import { usePrivateLinkPage } from '@/lib/privateLink';
import { publicFormQuery, useSaveDraft, useSubmitAnamnesis } from '@/lib/queries';

export const Route = createFileRoute('/formulario/$token')({ component: PublicAnamnesis });

function PublicAnamnesis() {
  usePrivateLinkPage();
  const { token } = Route.useParams();
  const form = useQuery(publicFormQuery(token));
  return (
    <div className="mx-auto max-w-2xl px-5 py-10">
      {form.isPending && <p className="section-note">Carregando formulário…</p>}
      {form.isError && <p className="section-note" role="alert">{form.error.message}</p>}
      {form.isError && !(form.error instanceof ApiError && form.error.status === 404) && <Button type="button" variant="outline" disabled={form.isFetching} onClick={() => { void form.refetch(); }}>{form.isFetching ? 'Tentando…' : 'Tentar de novo'}</Button>}
      {form.data && <AnamnesisForm token={token} title={form.data.title} description={form.data.description ?? null} schema={form.data.schema} initialDraft={form.data.draft} branding={form.data.branding ?? { clinicName: 'Clínica', professionalName: null, professionalRegistration: null }} privacyPath={form.data.privacyPath} />}
    </div>
  );
}

function AnamnesisForm({ token, title, description, schema, initialDraft, branding, privacyPath }: { token: string; title: string; description: string | null; schema: Record<string, unknown>; initialDraft: Record<string, unknown>; branding: { clinicName: string; professionalName: string | null; professionalRegistration: string | null }; privacyPath: string }) {
  const [draft, setDraft] = useState(initialDraft), [submitted, setSubmitted] = useState(false);
  // Vale só para esta visita: quem volta pelo link autoriza de novo antes de rever o rascunho.
  const [consent, setConsent] = useState(false);
  const consentBox = useRef<HTMLButtonElement>(null);
  const saveDraft = useSaveDraft(token), submit = useSubmitAnamnesis(token);
  const error = saveDraft.error ?? submit.error;
  const refused = consentFailure(error);
  const limited = error instanceof ApiError && error.code === RATE_LIMITED;
  useEffect(() => { if (consentFailure(error)) consentBox.current?.focus(); }, [error]);

  function save() {
    submit.reset();
    saveDraft.mutate(draft);
  }
  async function send(answers: Record<string, unknown>) {
    saveDraft.reset();
    await submit.mutateAsync(answers);
    setSubmitted(true);
  }

  if (submitted) return <section className="public-form-card"><PublicIdentity branding={branding} /><h1>Anamnese enviada. Obrigado!</h1><p>Suas respostas foram registradas pela clínica.</p></section>;
  return (
    <section className="public-form-card">
      <PublicIdentity branding={branding} />
      <div className="section-kicker">SOLICITAÇÃO DE ANAMNESE</div>
      <h1>{title}</h1>
      <p>Este formulário ajuda a equipe da clínica a conhecer seu histórico e preparar seu atendimento com segurança. Responda com atenção; ao enviar, suas respostas ficam registradas de forma privada para a equipe responsável.</p>
      {description && <p className="public-form-description">{description}</p>}
      <div className="rounded-xl border border-solid border-border bg-background p-4 sm:p-5">
        <ConsentField ref={consentBox} context="anamnesis" clinicName={branding.clinicName} privacyPath={privacyPath} checked={consent} onCheckedChange={setConsent} failure={refused?.reload ? { ...refused, message: `${refused.message} As respostas que você não salvou se perdem ao recarregar.` } : refused} />
      </div>
      <p role="status" className={consent ? 'sr-only' : 'text-[15px] text-foreground'}>
        {consent ? 'As perguntas estão logo abaixo.' : Object.keys(draft).length > 0 ? 'Marque a caixa acima para ver as perguntas e as respostas que você já preencheu.' : 'Marque a caixa acima para ver as perguntas.'}
      </p>
      {consent && <SchemaForm
        schema={schema}
        value={draft}
        onChange={setDraft}
        onSubmit={(answers) => send(answers).catch(() => undefined)}
        actions={(
          <>
          {limited && <p role="alert" className="mt-6 text-[15px] text-destructive"><strong>{saveDraft.error ? 'O rascunho não foi salvo.' : 'A anamnese não foi enviada.'}</strong> Foram muitas tentativas seguidas. Suas respostas continuam nesta página: aguarde um minuto e tente de novo.</p>}
          <div className="mt-6 flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
            <Button type="button" variant="outline" className="w-full sm:w-auto" disabled={saveDraft.isPending} onClick={save}>Salvar rascunho</Button>
            <Button type="submit" className="w-full sm:w-auto" disabled={submit.isPending}>Enviar anamnese</Button>
          </div>
          </>
        )}
      />}
    </section>
  );
}

function PublicIdentity({ branding }: { branding: { clinicName: string; professionalName: string | null; professionalRegistration: string | null } }) {
  return <header className="public-clinic-identity">
    <div className="public-clinic-mark" aria-hidden="true">{branding.clinicName.slice(0, 1).toUpperCase()}</div>
    <div><strong>{branding.clinicName}</strong><span>{branding.professionalName ?? 'Equipe responsável pelo atendimento'}{branding.professionalRegistration ? ` · ${branding.professionalRegistration}` : ''}</span></div>
  </header>;
}
