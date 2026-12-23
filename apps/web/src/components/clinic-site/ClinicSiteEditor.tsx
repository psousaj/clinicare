import './clinic-site.css';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useBlocker } from '@tanstack/react-router';
import { ExternalLink } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { ClinicLogo } from '@/components/ClinicLogo';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { CopyButton } from '@/components/CopyButton';
import { FormField, useFieldErrors } from '@/components/FormField';
import { QueryError } from '@/components/QueryState';
import { StatusBadge } from '@/components/StatusBadge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { ApiError } from '@/lib/api';
import { cleanSlug, contentOf, differences, displayWhatsapp, formOf, previewContent, sameSite, SITE_FIELD_LABELS, SITE_FIELDS, SITE_LIMITS, SITE_THEMES, siteBase, siteErrors, slugError, starterForm, typeSlug, withoutProtocol, type SiteErrors, type SiteForm } from '@/lib/clinicSite';
import { CLINIC_SITE_FEATURE, useEntitlements } from '@/lib/entitlements';
import { measurePlate, type LogoPlate } from '@/lib/logoPlate';
import { clinicProfileQuery, clinicSiteQuery, proceduresQuery, siteSlugQuery, usePublishClinicSite, useSaveClinicSite } from '@/lib/queries';
import type { ClinicProfile, ClinicSite, Procedure } from '@/lib/schemas';
import { ClinicSiteNotice } from './ClinicSiteNotice';
import { SitePhotos } from './SitePhotos';
import { SitePreview, useDebounced, type SiteSection } from './SitePreview';
import { SiteServices, type CatalogItem } from './SiteServices';

export function ClinicSitePage() {
  const allowed = useEntitlements().has(CLINIC_SITE_FEATURE);
  // Se o plano mudar no meio da edição, o que foi escrito continua à vista.
  const [edited, setEdited] = useState(false);
  return allowed || edited ? <SiteLoader locked={!allowed} onEdited={setEdited} /> : <ClinicSiteNotice />;
}

function SiteLoader({ locked, onEdited }: { locked: boolean; onEdited: (edited: boolean) => void }) {
  const site = useQuery({ ...clinicSiteQuery, enabled: !locked });
  const starting = site.data?.saved === false;
  const profile = useQuery({ ...clinicProfileQuery, enabled: starting });
  const procedures = useQuery(proceduresQuery);
  // Se o cadastro ou o catálogo falhar, o editor abre sem eles.
  const waiting = (procedures.isPending && !procedures.failureCount) || (starting && profile.isPending && !profile.failureCount);
  if (!site.data || waiting) return <section className="panel site-notice">{site.isError ? <QueryError query={site} /> : <p role="status" className="site-hint">Carregando o site da clínica…</p>}</section>;
  return (
    <>
      <QueryError query={procedures} />
      {starting && <QueryError query={profile} />}
      <SiteEditor saved={site.data} profile={profile.data} procedures={procedures.data} locked={locked} onEdited={onEdited} />
    </>
  );
}

/** Fundo em que a logo continua legível. `undefined` enquanto mede; `null` sem logo ou se ela não abrir. */
function useLogoPlate(src: string | null) {
  const [measured, setMeasured] = useState<{ src: string; plate: LogoPlate | null }>();
  useEffect(() => {
    if (!src) return;
    const image = new Image();
    image.onload = () => setMeasured({ src, plate: measurePlate(image) });
    image.onerror = () => setMeasured({ src, plate: null });
    image.src = src;
    return () => { image.onload = null; image.onerror = null; };
  }, [src]);
  return src ? (measured?.src === src ? measured.plate : undefined) : null;
}

/** `base` é o site salvo de onde a edição partiu; `start`, o que estava na tela. */
type Draft = { base: SiteForm; start: SiteForm; form: SiteForm };
type DialogName = 'publish' | 'unpublish' | 'slug' | 'conflict';
const ERROR_FIELDS = [...SITE_FIELDS, 'services', 'theme'] as const;

function SiteEditor({ saved, profile, procedures = [], locked, onEdited }: { saved: ClinicSite; profile?: ClinicProfile; procedures?: Procedure[]; locked: boolean; onEdited: (edited: boolean) => void }) {
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<Draft>();
  const [tab, setTab] = useState('edit');
  const [section, setSection] = useState<SiteSection>();
  // No celular, Ver começa com a prévia inteira na tela, e voltar a Editar devolve o lugar em que se estava.
  const root = useRef<HTMLDivElement>(null), place = useRef(0);
  function changeTab(next: string) {
    if (next === tab) return;
    if (next === 'view') place.current = window.scrollY;
    setTab(next);
  }
  useLayoutEffect(() => {
    if (tab === 'view') window.scrollTo({ top: root.current!.getBoundingClientRect().top + window.scrollY, behavior: 'instant' });
    else if (place.current) window.scrollTo({ top: place.current, behavior: 'instant' });
  }, [tab]);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [failure, setFailure] = useState('');
  const [dialog, setDialog] = useState<DialogName>();
  const saveSite = useSaveClinicSite(), publishSite = usePublishClinicSite();
  /** O que foi escrito depois de mandar salvar; `null` fora de um salvamento. */
  const typed = useRef<Partial<SiteForm> | null>(null);
  const { form: formRef, errors, clear, show } = useFieldErrors(ERROR_FIELDS);

  const server = useMemo(() => formOf(saved), [saved]);
  const initial = useMemo(() => saved.saved ? server : starterForm(saved, profile, procedures), [saved, server, profile, procedures]);
  const same = !!draft && sameSite(draft.form, initial);
  const edited = draft && !same && !sameSite(draft.form, draft.start) ? draft : undefined;
  const form = draft && (same || edited) ? draft.form : initial;
  const conflict = !!edited && saved.saved && !sameSite(edited.base, server);

  const plate = useLogoPlate(saved.clinic.logoUrl);
  const logoPlate = plate === undefined ? saved.site.logoPlate : plate;
  // A logo é trocada em Configurações: o fundo guardado com o site pode ter ficado para trás.
  const logoChanged = saved.saved && logoPlate !== saved.site.logoPlate;
  const unsaved = !!edited || !saved.saved || logoChanged;
  const slugChanged = saved.saved && cleanSlug(form.slug) !== saved.site.slug;
  const busy = saving || saveSite.isPending || publishSite.isPending;

  useEffect(() => { onEdited(!!edited); }, [edited, onEdited]);
  const blocker = useBlocker({
    shouldBlockFn: ({ current, next }) => (!!edited || uploading) && current.pathname !== next.pathname,
    enableBeforeUnload: () => !!edited || uploading,
    withResolver: true,
  });

  function change(next: Partial<SiteForm>) {
    if (typed.current) Object.assign(typed.current, next);
    setDraft({ ...(edited ?? { base: server, start: initial }), form: { ...form, ...next } });
    if (failure) setFailure('');
    for (const field of Object.keys(next) as Array<keyof SiteForm>) if (errors[field]) clear(field);
  }
  /** Mostra os erros no formulário e leva até o primeiro. `true` se está tudo certo. */
  function valid(found: SiteErrors) {
    if (!Object.keys(found).length) return true;
    setTab('edit');
    show(found);
    setFailure('Confira os campos marcados.');
    return false;
  }
  function explain(error: unknown) {
    const fields = error instanceof ApiError ? (error.body as { fields?: SiteErrors } | null)?.fields : undefined;
    if (!fields || valid(fields)) setFailure(error instanceof Error ? error.message : 'Não foi possível salvar.');
  }

  /** `true` quando o servidor guardou o que estava na tela ao salvar. Em qualquer falha, tudo continua nela. */
  async function save(overwrite = false) {
    setDialog(undefined);
    setFailure('');
    setSaving(true);
    typed.current = {};
    try {
      if (!overwrite) {
        // A API não recusa a edição de outra tela: conferimos antes de gravar por cima.
        const latest = await queryClient.fetchQuery({ ...clinicSiteQuery, staleTime: 0 });
        const theirs = formOf(latest);
        if (latest.saved && !sameSite(edited?.base ?? server, theirs) && !sameSite(form, theirs)) {
          if (!edited) setFailure('O site foi salvo em outra tela. Este é o que ficou guardado; confira antes de continuar.');
          return false;
        }
      }
      const stored = formOf(await saveSite.mutateAsync({ ...contentOf(form), logoPlate }));
      // O que foi escrito durante o salvamento fica, agora sobre a versão que o servidor guardou.
      const since = typed.current;
      setDraft(Object.keys(since).length ? { base: stored, start: stored, form: { ...stored, ...since } } : undefined);
      return true;
    } catch (error) {
      explain(error);
      return false;
    } finally {
      typed.current = null;
      setSaving(false);
    }
  }
  function askToSave() {
    if (busy || !unsaved || !valid(siteErrors(form, saved.published))) return;
    if (saved.published && slugChanged) setDialog('slug');
    else void save();
  }
  async function publish() {
    setDialog(undefined);
    if (unsaved && !(await save())) return;
    try {
      await publishSite.mutateAsync(true);
      toast.success('O site está no ar.');
    } catch (error) { explain(error); }
  }
  async function unpublish() {
    setDialog(undefined);
    setFailure('');
    try { await publishSite.mutateAsync(false); } catch (error) { setFailure(error instanceof Error ? error.message : 'Não foi possível tirar o site do ar.'); }
  }
  function discard() { setDraft(undefined); setDialog(undefined); setFailure(''); show({}); }

  const catalog = useMemo<CatalogItem[]>(() => {
    const items = procedures.map(({ id, name, durationMinutes, priceCents, active }) => ({ id, name, durationMinutes, priceCents, active: active !== false }));
    const known = new Set(items.map(({ id }) => id));
    return [...items, ...saved.site.services.filter(({ procedureId }) => !known.has(procedureId)).map(({ procedureId, ...item }) => ({ ...item, id: procedureId }))];
  }, [procedures, saved.site.services]);

  const status = saving ? 'Salvando…' : publishSite.isPending ? 'Um momento…'
    : edited ? saved.published ? 'Alterações não salvas. Ao salvar, elas aparecem na hora para quem abrir o site.' : 'Alterações não salvas.'
      : !saved.saved ? 'Este começo ainda não foi salvo.'
        : logoChanged ? 'A logo da clínica mudou. Salve para ajustar o fundo dela no site.'
          : saved.published ? 'Tudo salvo. Quem abre o site já vê esta versão.' : 'Tudo salvo. Ninguém vê o site até você publicar.';
  const step = (name: SiteSection | undefined, title: string, children: ReactNode) => (
    <section className="panel site-step" aria-label={title} onFocusCapture={() => { if (name) setSection(name); }}><h2>{title}</h2>{children}</section>
  );
  const count = (field: 'title' | 'description' | 'about' | 'hours') => `${form[field].trim().length} de ${SITE_LIMITS[field]}`;

  return (
    <Tabs ref={root} value={tab} onValueChange={changeTab} className="site-editor">
      <div className="site-bar">
        <TabsList className="site-tabs" aria-label="Editar ou ver o site"><TabsTrigger value="edit">Editar</TabsTrigger><TabsTrigger value="view">Ver como fica</TabsTrigger></TabsList>
        <StatusBadge tone={saved.published && !locked ? 'success' : saved.saved ? 'warning' : 'neutral'}>{locked ? 'Fora do ar' : saved.published ? 'No ar' : saved.saved ? 'Fora do ar' : 'Não criado'}</StatusBadge>
        {locked
          ? <p role="alert" className="site-state"><strong>O plano da clínica mudou e o site não pode mais ser alterado.</strong> O que você escreveu continua aqui para copiar, mas se perde ao sair desta página.</p>
          : conflict
            ? <p role="alert" className="site-state"><strong>O site foi salvo em outra tela enquanto você editava.</strong> O que você escreveu continua aqui. Compare e escolha qual fica.{failure && ` A última tentativa falhou: ${failure}`}</p>
            : failure
              ? <p role="alert" className="site-state"><strong>Não deu certo ainda.</strong> {failure} Nada do que você escreveu se perdeu.</p>
              : <p role="status" className="site-state">{status}</p>}
        {!locked && (
          <div className="site-actions">
            {conflict ? <Button type="button" onClick={() => setDialog('conflict')}>Comparar</Button>
              : saved.published ? <Button type="button" aria-disabled={busy || !unsaved} onClick={askToSave}>Salvar no site</Button>
                : <>
                  <Button type="button" variant="outline" aria-disabled={busy || !unsaved} onClick={askToSave}>Salvar</Button>
                  <Button type="button" aria-disabled={busy} onClick={() => { if (!busy && valid(siteErrors(form, true))) { setFailure(''); setDialog('publish'); } }}>Publicar site</Button>
                </>}
          </div>
        )}
      </div>

      <TabsContent value="edit" forceMount className="site-pane">
        <form ref={formRef} noValidate className="site-steps" onSubmit={(event) => { event.preventDefault(); if (!locked && !conflict) askToSave(); }}>
          <section className="panel site-step" aria-label="Situação do site">
            {saved.published && !locked ? (
              <>
                <h2>Seu site está no ar</h2>
                <p className="site-link">{withoutProtocol(saved.publicUrl)}</p>
                <div className="site-link-actions">
                  <CopyButton text={saved.publicUrl} label="Copiar link" />
                  <Button asChild variant="outline"><a href={saved.publicUrl} target="_blank" rel="noopener"><ExternalLink aria-hidden="true" /> Abrir o site</a></Button>
                  <Button type="button" variant="ghost" className="text-destructive" disabled={busy} onClick={() => setDialog('unpublish')}>Tirar do ar</Button>
                </div>
              </>
            ) : saved.saved ? (
              <><h2>Seu site está fora do ar</h2><p className="site-hint">Quem abrir o link vê uma página não encontrada. Quando estiver do seu jeito, toque em Publicar site.</p></>
            ) : (
              <><h2>Já deixamos um começo pronto</h2><p className="site-hint">Usamos o que a clínica já tem no cadastro. Confira cada parte, mude o que quiser e publique. Ninguém vê o site antes disso.</p></>
            )}
          </section>

          {step('opening', '1. Abertura', (
            <>
              <div className="site-identity">
                <ClinicLogo name={saved.clinic.name} src={saved.clinic.logoUrl} />
                <p><strong>{saved.clinic.name}</strong> Nome e logo vêm do cadastro da clínica. Para mudar, abra <Link to="/configuracoes" search={{ tab: 'clinic' }} className="underline">Dados da clínica</Link> ou <Link to="/configuracoes" search={{ tab: 'account' }} className="underline">Logo</Link>.</p>
              </div>
              <FormField label="Frase de destaque" name="title" error={errors.title} hint={`Aparece grande, logo abaixo do nome. ${count('title')}.`}>{(control) => <Input {...control} value={form.title} onChange={(event) => change({ title: event.target.value })} />}</FormField>
              <FormField label="Apresentação" name="description" error={errors.description} hint={`Uma ou duas frases. Também aparece quando o link é enviado no WhatsApp. ${count('description')}.`}>{(control) => <Textarea {...control} rows={3} value={form.description} onChange={(event) => change({ description: event.target.value })} />}</FormField>
            </>
          ))}
          {step('photos', '2. Fotos', <SitePhotos photos={saved.photos} published={saved.published} disabled={locked} onBusy={setUploading} onReload={() => void queryClient.invalidateQueries({ queryKey: clinicSiteQuery.queryKey })} />)}
          {step('services', '3. Procedimentos', <SiteServices value={form.services} catalog={catalog} error={errors.services} disabled={locked} onChange={(services) => change({ services })} />)}
          {step('about', '4. Sobre a clínica', (
            <FormField label="Sobre a clínica (opcional)" name="about" error={errors.about} hint={`Quem atende, a formação e o jeito de cuidar. Deixe uma linha em branco para separar parágrafos. ${count('about')}.`}>{(control) => <Textarea {...control} rows={6} value={form.about} onChange={(event) => change({ about: event.target.value })} />}</FormField>
          ))}
          {step('contact', '5. Contato', (
            <>
              <FormField label="WhatsApp" name="whatsapp" error={errors.whatsapp} hint={!saved.saved && initial.whatsapp && form.whatsapp === initial.whatsapp ? 'É o telefone do cadastro da clínica. Confira se ele recebe WhatsApp.' : 'É para onde vai quem tocar em Chamar no WhatsApp.'}>{(control) => <Input {...control} type="tel" inputMode="tel" autoComplete="tel" placeholder="(88) 99999-0000" value={form.whatsapp} onChange={(event) => change({ whatsapp: event.target.value })} onBlur={() => { const shown = displayWhatsapp(form.whatsapp); if (shown !== form.whatsapp) change({ whatsapp: shown }); }} />}</FormField>
              <FormField label="Horários (opcional)" name="hours" error={errors.hours} hint="Um por linha.">{(control) => <Textarea {...control} rows={3} placeholder={'Segunda a sexta, das 8h às 18h\nSábado, das 8h às 12h'} value={form.hours} onChange={(event) => change({ hours: event.target.value })} />}</FormField>
              <FormField label="Endereço da clínica (opcional)" name="address" error={errors.address} hint={`${!saved.saved && initial.address ? 'Veio do cadastro da clínica. ' : ''}No site, abre o mapa. Mudar aqui não muda o cadastro nem os recibos.`}>{(control) => <Input {...control} autoComplete="street-address" value={form.address} onChange={(event) => change({ address: event.target.value })} />}</FormField>
              <FormField label="Instagram (opcional)" name="instagram" error={errors.instagram} hint="Só o usuário, como clinica.exemplo.">{(control) => <Input {...control} autoCapitalize="none" autoCorrect="off" spellCheck={false} value={form.instagram} onChange={(event) => change({ instagram: event.target.value })} />}</FormField>
              <p className="site-note">{saved.interestForm
                ? <>O site também tem o formulário Tenho interesse. Quem preencher aparece em <Link to="/oportunidades" search={{ origem: 'site' }} className="underline">Oportunidades</Link>, na etapa Novo, com nome e telefone.</>
                : 'O formulário de interesse não aparece no site porque a clínica está sem o recurso Oportunidades. O contato fica pelo WhatsApp.'}</p>
            </>
          ))}
          {step('opening', '6. Cores', (
            <fieldset className="site-themes">
              <legend className="sr-only">Cores do site</legend>
              {SITE_THEMES.map(({ id, name, wall, ink, accent }) => (
                <label key={id}>
                  <input type="radio" name="theme" value={id} checked={form.theme === id} onChange={() => change({ theme: id })} />
                  <span className="site-swatch" style={{ background: wall, color: ink }} aria-hidden="true">Aa<i style={{ background: accent }} /></span>
                  {name}
                </label>
              ))}
              {errors.theme && <p role="alert" className="site-error">{errors.theme}</p>}
            </fieldset>
          ))}
          {step(undefined, '7. Endereço do site', <SlugField saved={saved} slug={form.slug} changed={slugChanged} error={errors.slug} locked={locked} onChange={(slug) => change({ slug })} />)}
        </form>
      </TabsContent>

      <TabsContent value="view" forceMount className="site-pane site-pane--view">
        <SitePreview content={JSON.stringify(previewContent(form, logoPlate))} rest={JSON.stringify([saved.photos, saved.clinic])} section={section} enabled={!locked} />
      </TabsContent>

      {dialog === 'publish' && (
        <ConfirmDialog title="Colocar o site no ar?" confirmLabel="Publicar" pendingLabel="Publicando…" pending={busy} onClose={() => setDialog(undefined)} onConfirm={() => void publish()}>
          Qualquer pessoa com o link <strong className="site-break">{withoutProtocol(siteBase(saved) + cleanSlug(form.slug))}</strong> poderá abrir. Daí em diante, tudo o que você salvar aparece no site na hora.
        </ConfirmDialog>
      )}
      {dialog === 'unpublish' && (
        <ConfirmDialog title="Tirar o site do ar?" confirmLabel="Tirar do ar" pendingLabel="Tirando…" destructive pending={busy} onClose={() => setDialog(undefined)} onConfirm={() => void unpublish()}>
          Quem abrir o link verá uma página não encontrada, inclusive nas mensagens já enviadas. Textos e fotos ficam guardados, e você pode publicar de novo com o mesmo endereço.
        </ConfirmDialog>
      )}
      {dialog === 'slug' && (
        <ConfirmDialog title="Trocar o endereço do site?" confirmLabel="Trocar e salvar" pendingLabel="Salvando…" pending={busy} onClose={() => setDialog(undefined)} onConfirm={() => void save()}>
          <strong className="site-break">{withoutProtocol(saved.publicUrl)}</strong> para de abrir na hora e não leva ao novo. Links já enviados e impressos deixam de funcionar. O endereço antigo continua reservado para a clínica, e você pode voltar a ele.
        </ConfirmDialog>
      )}
      {dialog === 'conflict' && conflict && <ConflictDialog theirs={server} mine={form} catalog={catalog} published={saved.published} onKeepSaved={discard} onKeepMine={() => { if (valid(siteErrors(form, saved.published))) void save(true); else setDialog(undefined); }} onClose={() => setDialog(undefined)} />}
      {blocker.status === 'blocked' && (
        <Dialog open onOpenChange={(open) => !open && blocker.reset()}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle className="font-[Manrope] text-xl font-bold tracking-tight">{edited ? 'Sair sem salvar o site?' : 'Há fotos sendo enviadas'}</DialogTitle>
              <DialogDescription>{edited ? `O que você mudou ainda não foi salvo e se perde se você sair.${saved.published ? ' Salvar publica as mudanças na hora.' : ''}` : 'Se você sair agora, não verá se alguma falhar.'}</DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => blocker.reset()}>Continuar aqui</Button>
              <Button type="button" variant="outline" className="text-destructive" disabled={busy} onClick={() => blocker.proceed()}>{edited ? 'Sair sem salvar' : 'Sair'}</Button>
              {edited && !locked && !conflict && !(saved.published && slugChanged) && (
                <Button type="button" disabled={busy} onClick={async () => { if (valid(siteErrors(form, saved.published)) && await save()) blocker.proceed(); else blocker.reset(); }}>{busy ? 'Salvando…' : 'Salvar e sair'}</Button>
              )}
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </Tabs>
  );
}

function SlugField({ saved, slug, changed, error, locked, onChange }: { saved: ClinicSite; slug: string; changed: boolean; error?: string; locked: boolean; onChange: (slug: string) => void }) {
  const typed = cleanSlug(slug), settled = useDebounced(typed, 400), local = slugError(typed);
  const check = useQuery({ ...siteSlugQuery(settled), enabled: !locked && !local && settled === typed && typed !== saved.site.slug });
  const answer = check.data?.value === typed ? check.data : undefined;
  const refused = answer?.problem && (answer.problem === 'taken' ? 'Este endereço já é de outra clínica.' : answer.problem === 'reserved' ? 'Este endereço não pode ser usado.' : 'Use letras sem acento, números e hífen.');
  return (
    <>
      <FormField
        label="Endereço do site" name="slug" error={error ?? (slug !== saved.site.slug ? local : undefined) ?? (refused || undefined)}
        hint={<span className="site-break">Fica assim: {withoutProtocol(siteBase(saved))}<strong>{typed}</strong>{answer?.available && changed ? '. Está livre.' : ''}</span>}
      >{(control) => <Input {...control} autoCapitalize="none" autoCorrect="off" autoComplete="off" spellCheck={false} value={slug} onChange={(event) => onChange(typeSlug(event.target.value))} />}</FormField>
      {refused && answer.suggestion && <Button type="button" variant="outline" className="justify-self-start" onClick={() => onChange(answer.suggestion!)}>Usar {answer.suggestion}</Button>}
      {changed && saved.published
        ? <p className="site-warning" role="note"><strong>O endereço atual vai parar de abrir.</strong> Ao salvar, {withoutProtocol(saved.publicUrl)} deixa de funcionar e não leva ao novo. Ele continua reservado para a clínica.</p>
        : <p className="site-hint">{saved.saved ? 'Se você já divulgou este endereço, evite trocar: o antigo para de abrir e não leva ao novo.' : 'Escolha com calma: depois de divulgado, trocar faz o antigo parar de abrir.'}</p>}
    </>
  );
}

function ConflictDialog({ theirs, mine, catalog, published, onKeepSaved, onKeepMine, onClose }: { theirs: SiteForm; mine: SiteForm; catalog: CatalogItem[]; published: boolean; onKeepSaved: () => void; onKeepMine: () => void; onClose: () => void }) {
  const text = (form: SiteForm, field: keyof SiteForm) => {
    if (field === 'services') return form.services.map(({ procedureId, showPrice }) => `${catalog.find(({ id }) => id === procedureId)?.name ?? 'Procedimento'}${showPrice ? ' (com preço)' : ''}`).join(', ') || 'Nenhum';
    if (field === 'theme') return SITE_THEMES.find(({ id }) => id === form.theme)?.name ?? form.theme;
    return form[field].trim() || 'Vazio';
  };
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="site-conflict">
        <DialogHeader>
          <DialogTitle className="font-[Manrope] text-xl font-bold tracking-tight">Qual versão fica?</DialogTitle>
          <DialogDescription>Outra tela salvou o site enquanto você editava. Escolha uma; a outra se perde. Para aproveitar as duas, volte e copie o que faltar.</DialogDescription>
        </DialogHeader>
        <div className="site-conflict-list" tabIndex={0} role="group" aria-label="O que está diferente">
          {differences(theirs, mine).map((field) => (
            <section key={field} aria-label={SITE_FIELD_LABELS[field]}>
              <h3>{SITE_FIELD_LABELS[field]}</h3>
              <dl><div><dt>Salvo na outra tela</dt><dd>{text(theirs, field)}</dd></div><div><dt>O seu</dt><dd>{text(mine, field)}</dd></div></dl>
            </section>
          ))}
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>Voltar a editar</Button>
          <Button type="button" variant="outline" onClick={onKeepSaved}>Ficar com o salvo</Button>
          <Button type="button" onClick={onKeepMine}>{published ? 'Publicar o meu no lugar' : 'Salvar o meu no lugar'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
