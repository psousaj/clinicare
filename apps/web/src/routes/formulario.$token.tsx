import { useQuery } from '@tanstack/react-query';
import { createFileRoute } from '@tanstack/react-router';
import { Check } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { consentFailure, ConsentField } from '@/components/ConsentField';
import { FormIntro, PublicIdentity, type FormBranding } from '@/components/anamnesis/FormIntro';
import { SteppedForm, type FormPlace } from '@/components/anamnesis/SteppedForm';
import { Button } from '@/components/ui/button';
import { ApiError, RATE_LIMITED } from '@/lib/api';
import { isAnswered, resumeStep, visibleSteps } from '@/lib/anamnesisSteps';
import { createDraftAutosave, type DraftStatus } from '@/lib/draftAutosave';
import { usePrivateLinkPage } from '@/lib/privateLink';
import { publicFormQuery, putAnamnesisDraft, useSaveDraft, useSubmitAnamnesis } from '@/lib/queries';

export const Route = createFileRoute('/formulario/$token')({ component: PublicAnamnesis });

function PublicAnamnesis() {
  usePrivateLinkPage();
  const { token } = Route.useParams();
  const form = useQuery(publicFormQuery(token));
  return (
    <div className="anamnesis-page">
      {form.isPending && <p className="section-note">Carregando formulário…</p>}
      {form.isError && <p className="section-note" role="alert">{form.error.message}</p>}
      {form.isError && !(form.error instanceof ApiError && form.error.status === 404) && <Button type="button" variant="outline" disabled={form.isFetching} onClick={() => { void form.refetch(); }}>{form.isFetching ? 'Tentando…' : 'Tentar de novo'}</Button>}
      {form.data && <AnamnesisForm token={token} title={form.data.title} description={form.data.description ?? null} schema={form.data.schema} initialDraft={form.data.draft} branding={form.data.branding ?? { clinicName: 'Clínica', professionalName: null, professionalRegistration: null }} privacyPath={form.data.privacyPath} />}
    </div>
  );
}

function AnamnesisForm({ token, title, description, schema, initialDraft, branding, privacyPath }: { token: string; title: string; description: string | null; schema: Record<string, unknown>; initialDraft: Record<string, unknown>; branding: FormBranding; privacyPath: string }) {
  const [draft, setDraft] = useState(initialDraft), [submitted, setSubmitted] = useState(false);
  // O rascunho guarda só as respostas: a etapa em que a pessoa parou sai delas.
  const [start] = useState<FormPlace>(() => ({ step: resumeStep(schema, initialDraft) ?? '' })), [place, setPlace] = useState(start);
  const steps = visibleSteps(schema, draft), atStart = place.step !== null && !steps.slice(1).some(({ id }) => id === place.step);
  const [consentOpen, setConsentOpen] = useState(false);
  // Vale só para esta visita: quem volta pelo link autoriza de novo antes de rever o rascunho.
  const [consent, setConsent] = useState(false);
  const consentBox = useRef<HTMLButtonElement>(null);
  const [saving, setSaving] = useState<DraftStatus>({ kind: 'idle' });
  const [autosave] = useState(() => createDraftAutosave({ initial: initialDraft, send: (answers, options) => putAnamnesisDraft(token, answers, options), onStatus: setSaving }));
  const saveDraft = useSaveDraft(autosave.saveNow), submit = useSubmitAnamnesis(token);
  // A falha do botão deixa de valer quando o rascunho se salva sozinho depois.
  const draftError = saving.kind === 'saved' ? null : saveDraft.error;
  const error = draftError ?? submit.error;
  const refused = consentFailure(error ?? (saving.kind === 'stopped' ? saving.error : null));
  const limited = error instanceof ApiError && error.code === RATE_LIMITED;
  // Só depois de um botão: o salvamento sozinho não tira o foco de quem digita.
  useEffect(() => { if (consentFailure(error)) consentBox.current?.focus(); }, [error]);
  useEffect(() => {
    autosave.setEnabled(consent && !submitted);
    return () => autosave.setEnabled(false);
  }, [autosave, consent, submitted]);
  useEffect(() => {
    const hidden = () => { if (document.visibilityState === 'hidden') autosave.flush(); };
    document.addEventListener('visibilitychange', hidden);
    window.addEventListener('pagehide', autosave.flush);
    window.addEventListener('online', autosave.online);
    return () => {
      document.removeEventListener('visibilitychange', hidden);
      window.removeEventListener('pagehide', autosave.flush);
      window.removeEventListener('online', autosave.online);
    };
  }, [autosave]);

  function save() {
    submit.reset();
    saveDraft.mutate(undefined);
  }
  async function send(answers: Record<string, unknown>) {
    saveDraft.reset();
    autosave.pause();
    try {
      await submit.mutateAsync(answers);
      setSubmitted(true);
    } finally {
      autosave.resume();
    }
  }

  if (submitted) return <Sent branding={branding} />;
  const showConsent = !consent || atStart || consentOpen || !!refused;
  return (
    <section className="anamnesis-card" onFocus={keepAboveSaving}>
      <PublicIdentity branding={branding} />
      <FormIntro title={title} description={description} brief={consent && !atStart} />
      {showConsent ? (
        <div className="anamnesis-consent">
          <ConsentField ref={consentBox} context="anamnesis" clinicName={branding.clinicName} privacyPath={privacyPath} checked={consent} onCheckedChange={setConsent} failure={refused?.reload ? { ...refused, message: `${refused.message} As respostas que você não salvou se perdem ao recarregar.` } : refused} />
        </div>
      ) : <p className="anamnesis-consented"><Check aria-hidden="true" /><span>Você autorizou o uso das suas respostas.</span> <button type="button" onClick={() => setConsentOpen(true)}>Rever</button></p>}
      <p role="status" className={consent ? 'sr-only' : 'anamnesis-hint'}>
        {consent ? 'As perguntas estão logo abaixo.' : Object.values(draft).some(isAnswered) ? 'Marque a caixa acima para ver as perguntas e as respostas que você já preencheu.' : 'Marque a caixa acima para ver as perguntas.'}
      </p>
      {consent && <SteppedForm
        schema={schema}
        answers={draft}
        onChange={(next) => { setDraft(next); autosave.update(next); }}
        place={place}
        onPlace={setPlace}
        autofill
        resumed={place === start && !atStart}
        onSubmit={(answers) => { send(answers).catch(() => undefined); }}
        pending={submit.isPending}
        submitLabel={submit.isPending ? 'Enviando…' : 'Enviar anamnese'}
        notice={limited && <p role="alert" className="anamnesis-limited"><strong>{draftError ? 'O rascunho não foi salvo.' : 'A anamnese não foi enviada.'}</strong> Foram muitas tentativas seguidas. Suas respostas continuam nesta página: aguarde um minuto e tente de novo.</p>}
        extra={<Button type="button" variant="ghost" disabled={saveDraft.isPending || submit.isPending} onClick={save}>Salvar rascunho</Button>}
      />}
      {consent && <SavingStatus status={saving} onShowNotice={() => consentBox.current?.focus()} />}
    </section>
  );
}

function Sent({ branding }: { branding: FormBranding }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); window.scrollTo?.(0, 0); }, []);
  return (
    <section className="anamnesis-card">
      <PublicIdentity branding={branding} />
      <div className="anamnesis-sent">
        <span aria-hidden="true"><Check /></span>
        <h1 ref={heading} tabIndex={-1}>Anamnese enviada. Obrigado!</h1>
        <p>Suas respostas já estão com a equipe de {branding.clinicName} e ajudam a preparar o seu atendimento.</p>
        <p>Lembrou de algo ou quer corrigir uma resposta? Fale com a clínica. Pode fechar esta página.</p>
      </div>
    </section>
  );
}

const savingText = (status: Exclude<DraftStatus, { kind: 'stopped' }>) => {
  switch (status.kind) {
    case 'idle': return 'Suas respostas são salvas sozinhas.';
    case 'saving': return 'Salvando…';
    case 'saved': return `Rascunho salvo às ${status.at.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`;
    case 'retrying': return status.reason === 'offline' ? 'Sem conexão: vamos tentar de novo' : 'Ainda não deu para salvar: vamos tentar de novo';
  }
};

/** Numa resposta longa, o navegador só garante que o cursor apareça, e a barra de salvamento cobriria o resto do campo. */
const keepAboveSaving = ({ target }: { target: Element }) => { if (target.matches('textarea')) target.scrollIntoView?.({ block: 'nearest' }); };

/** Linha discreta no pé da tela. O leitor de tela ouve só quando a situação muda, sem a hora, e não a cada envio. */
function SavingStatus({ status, onShowNotice }: { status: DraftStatus; onShowNotice: () => void }) {
  const [spoken, setSpoken] = useState('');
  useEffect(() => {
    if (status.kind === 'saved') setSpoken('Rascunho salvo.');
    else if (status.kind === 'retrying') setSpoken(savingText(status));
    else if (status.kind === 'stopped') setSpoken('');
  }, [status]);
  const changedText = status.kind === 'stopped' && consentFailure(status.error);
  return (
    <div className="public-form-saving">
      <span role="status" data-testid="draft-announcement" className="sr-only">{spoken}</span>
      {status.kind !== 'stopped' && <span data-problem={status.kind === 'retrying' || undefined}>{savingText(status)}</span>}
      {status.kind === 'stopped' && (
        <div role="alert" data-problem className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span>
            O que você preencher agora não será salvo. {changedText
              ? 'A Política de Privacidade mudou e é preciso recarregar a página.'
              : status.error.status === 404 ? 'Este formulário já foi enviado, o link expirou ou a clínica gerou outro. Fale com a clínica.' : status.error.message}
          </span>
          {changedText && <Button type="button" variant="outline" size="sm" onClick={onShowNotice}>Ver o aviso</Button>}
        </div>
      )}
    </div>
  );
}
