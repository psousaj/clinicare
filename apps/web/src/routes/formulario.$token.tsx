import { useQuery } from '@tanstack/react-query';
import { createFileRoute } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import { consentFailure, ConsentField } from '@/components/ConsentField';
import { SchemaForm } from '@/components/SchemaForm';
import { Button } from '@/components/ui/button';
import { ApiError, RATE_LIMITED } from '@/lib/api';
import { createDraftAutosave, type DraftStatus } from '@/lib/draftAutosave';
import { usePrivateLinkPage } from '@/lib/privateLink';
import { publicFormQuery, putAnamnesisDraft, useSaveDraft, useSubmitAnamnesis } from '@/lib/queries';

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

  if (submitted) return <section className="public-form-card"><PublicIdentity branding={branding} /><h1>Anamnese enviada. Obrigado!</h1><p>Suas respostas foram registradas pela clínica.</p></section>;
  return (
    <section className="public-form-card">
      <PublicIdentity branding={branding} />
      <div className="section-kicker">SOLICITAÇÃO DE ANAMNESE</div>
      <h1>{title}</h1>
      <p>Este formulário ajuda a equipe da clínica a conhecer seu histórico e preparar seu atendimento com segurança. Responda com atenção; ao enviar, suas respostas ficam registradas de forma privada para a equipe responsável. Enquanto você preenche, o que já respondeu fica salvo como rascunho, para continuar depois por este mesmo link.</p>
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
        onChange={(next) => { setDraft(next); autosave.update(next); }}
        onSubmit={(answers) => send(answers).catch(() => undefined)}
        actions={(
          <>
          {limited && <p role="alert" className="mt-6 text-[15px] text-destructive"><strong>{draftError ? 'O rascunho não foi salvo.' : 'A anamnese não foi enviada.'}</strong> Foram muitas tentativas seguidas. Suas respostas continuam nesta página: aguarde um minuto e tente de novo.</p>}
          <div className="mt-6 flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
            <Button type="button" variant="outline" className="w-full sm:w-auto" disabled={saveDraft.isPending || submit.isPending} onClick={save}>Salvar rascunho</Button>
            <Button type="submit" className="w-full sm:w-auto" disabled={submit.isPending || saveDraft.isPending}>Enviar anamnese</Button>
          </div>
          </>
        )}
      />}
      {consent && <SavingStatus status={saving} onShowNotice={() => consentBox.current?.focus()} />}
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

function PublicIdentity({ branding }: { branding: { clinicName: string; professionalName: string | null; professionalRegistration: string | null } }) {
  return <header className="public-clinic-identity">
    <div className="public-clinic-mark" aria-hidden="true">{branding.clinicName.slice(0, 1).toUpperCase()}</div>
    <div><strong>{branding.clinicName}</strong><span>{branding.professionalName ?? 'Equipe responsável pelo atendimento'}{branding.professionalRegistration ? ` · ${branding.professionalRegistration}` : ''}</span></div>
  </header>;
}
