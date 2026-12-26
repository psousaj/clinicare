import { Activity, ArrowLeft, Building2, Copy, Inbox, KeyRound, Layers, LogOut, Plus, Search } from 'lucide-react';
import { type FormEvent, type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import {
  type Admin, api, ApiError, type CatalogPlan, type ClinicDetail, type ClinicFeature, type ClinicSummary, commercialStatus, type Feature,
  formatDateTime, formatPrice, type PlanEmail, planEmailMessages, type PlanId, planNames, type PlanRequest, type SubscriptionStatus,
  type CreatedClinic, type StorageUsage, type TemporaryCredential,
} from './api';
import { clinicFeatureActions } from './clinic-feature-actions';
import { type PlanMatrix as PlanMatrixState, planFeaturesViolation, planToSaveFirst } from './plan-matrix';
import { parsePriceToCents } from './price';
import { formatBytes, formatFileCount } from './storage-usage';

type Route = { view: 'clinics' } | { view: 'clinic'; id: string } | { view: 'requests' } | { view: 'plans' };

function parseRoute(hash: string): Route {
  const [, section, id] = hash.replace(/^#/, '').split('/');
  if (section === 'clinicas' && id) return { view: 'clinic', id };
  if (section === 'solicitacoes') return { view: 'requests' };
  if (section === 'planos') return { view: 'plans' };
  return { view: 'clinics' };
}

function useRoute() {
  const [route, setRoute] = useState(() => parseRoute(window.location.hash));
  useEffect(() => {
    const onChange = () => setRoute(parseRoute(window.location.hash));
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);
  return route;
}

/** Carrega um recurso do painel; `reload` refaz a consulta depois de uma ação. */
function useResource<T>(path: string, onUnauthorized: () => void) {
  const [state, setState] = useState<{ data: T | null; error: string | null; loading: boolean }>({ data: null, error: null, loading: true });
  // Só a consulta mais recente pode escrever no estado: uma resposta atrasada de outro filtro é descartada.
  const latest = useRef(0);
  const reload = useCallback(async () => {
    const ticket = ++latest.current;
    try {
      const data = await api<T>(path);
      if (ticket === latest.current) setState({ data, error: null, loading: false });
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) onUnauthorized();
      if (ticket === latest.current) setState((current) => ({ data: current.data, error: error instanceof Error ? error.message : 'Falha ao carregar.', loading: false }));
    }
  }, [path, onUnauthorized]);
  useEffect(() => { setState({ data: null, error: null, loading: true }); void reload(); }, [reload]);
  const setData = (data: T) => {
    latest.current += 1;
    setState({ data, error: null, loading: false });
  };
  return { ...state, reload, setData };
}

export function App() {
  const [session, setSession] = useState<{ status: 'loading' } | { status: 'unreachable' } | { status: 'anonymous' } | { status: 'ready'; admin: Admin }>({ status: 'loading' });
  const signOut = useCallback(() => setSession({ status: 'anonymous' }), []);
  const probe = useCallback(() => {
    setSession({ status: 'loading' });
    // Só um 401 significa "sem sessão"; servidor fora do ar não deve parecer logout.
    api<{ admin: Admin }>('/api/session').then(({ admin }) => setSession({ status: 'ready', admin }))
      .catch((error) => setSession({ status: error instanceof ApiError && error.status === 401 ? 'anonymous' : 'unreachable' }));
  }, []);
  useEffect(probe, [probe]);

  if (session.status === 'loading') return <p className="center-note" role="status">Carregando…</p>;
  if (session.status === 'unreachable') return <div className="center-note" role="alert"><p>Não foi possível falar com o servidor do painel.</p><button className="button" type="button" style={{ marginTop: 16 }} onClick={probe}>Tentar de novo</button></div>;
  if (session.status === 'anonymous') return <Login onSignedIn={(admin) => setSession({ status: 'ready', admin })} />;
  return <Shell admin={session.admin} onSignedOut={signOut} />;
}

function Login({ onSignedIn }: { onSignedIn: (admin: Admin) => void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setPending(true);
    setError(null);
    try {
      onSignedIn((await api<{ admin: Admin }>('/api/session', { method: 'POST', body: { email, password } })).admin);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Não foi possível entrar.');
      setPending(false);
    }
  };
  return (
    <main className="login">
      <form className="card login-card" onSubmit={submit}>
        <Brand />
        <h1>Painel da plataforma</h1>
        <p className="muted">Acesso restrito à operação da Clínicare.</p>
        <label>E-mail<input type="email" autoComplete="username" required value={email} onChange={(event) => setEmail(event.target.value)} /></label>
        <label>Senha<input type="password" autoComplete="current-password" required value={password} onChange={(event) => setPassword(event.target.value)} /></label>
        {error && <p className="error" role="alert">{error}</p>}
        <button className="button primary" type="submit" disabled={pending}>{pending ? 'Entrando…' : 'Entrar'}</button>
      </form>
    </main>
  );
}

const Brand = () => <span className="brand"><span className="brand-mark"><Activity size={18} /></span>clínicare<small>plataforma</small></span>;

function Shell({ admin, onSignedOut }: { admin: Admin; onSignedOut: () => void }) {
  const route = useRoute();
  const logout = async () => {
    await api('/api/session', { method: 'DELETE' }).catch(() => null);
    onSignedOut();
  };
  const section = route.view === 'clinic' ? 'clinics' : route.view;
  return (
    <div className="shell">
      <header className="topbar">
        <Brand />
        <nav aria-label="Seções do painel">
          <a href="#/clinicas" aria-current={section === 'clinics' ? 'page' : undefined}><Building2 size={16} /> Clínicas</a>
          <a href="#/solicitacoes" aria-current={section === 'requests' ? 'page' : undefined}><Inbox size={16} /> Solicitações</a>
          <a href="#/planos" aria-current={section === 'plans' ? 'page' : undefined}><Layers size={16} /> Planos</a>
        </nav>
        <div className="topbar-user">
          <span>{admin.name}</span>
          <button className="button ghost" type="button" onClick={logout}><LogOut size={15} /> Sair</button>
        </div>
      </header>
      <main className="content">
        {route.view === 'clinics' && <Clinics onUnauthorized={onSignedOut} />}
        {route.view === 'clinic' && <Clinic key={route.id} id={route.id} onUnauthorized={onSignedOut} />}
        {route.view === 'requests' && <Requests onUnauthorized={onSignedOut} />}
        {route.view === 'plans' && <Plans onUnauthorized={onSignedOut} />}
      </main>
    </div>
  );
}

function PageState({ loading, error, children }: { loading: boolean; error: string | null; children: ReactNode }) {
  return <>{loading && <p className="muted" role="status">Carregando…</p>}{error && <p className="error" role="alert">{error}</p>}{children}</>;
}

/** Aviso do e-mail de plano ativo: o plano já vale mesmo quando o aviso não saiu. */
function PlanEmailNotice({ outcome }: { outcome: PlanEmail }) {
  if (!outcome) return null;
  const message = planEmailMessages[outcome];
  return <p className={message.ok ? 'success' : 'notice warn'} role="status">{message.text}</p>;
}

/** Senha provisória: aparece uma única vez, para o operador repassar à clínica. */
function CredentialBox({ credential, onClose }: { credential: TemporaryCredential; onClose: () => void }) {
  const [copied, setCopied] = useState<'idle' | 'copied' | 'manual'>('idle');
  const box = useRef<HTMLDivElement>(null);
  // O foco vai para a caixa quando ela aparece, para o leitor de tela anunciar a senha nova.
  useEffect(() => { box.current?.focus(); }, [credential.temporaryPassword]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(credential.temporaryPassword);
      setCopied('copied');
    } catch {
      // Sem HTTPS (túnel simples) o navegador não libera a área de transferência.
      setCopied('manual');
    }
  };
  return (
    <div className="credential" role="group" aria-label={`Senha provisória de ${credential.administrator.name}`} tabIndex={-1} ref={box}>
      <strong>Senha provisória de {credential.administrator.name}</strong>
      <p>Acesso: {credential.administrator.email}</p>
      <div className="credential-secret"><code>{credential.temporaryPassword}</code><button className="button" type="button" onClick={copy}><Copy size={15} /> {copied === 'copied' ? 'Copiada' : 'Copiar'}</button></div>
      {copied === 'manual' && <p className="error" role="alert">Não foi possível copiar automaticamente: selecione a senha e copie manualmente.</p>}
      <p className="hint">Anote agora: ela não será mostrada de novo. No primeiro acesso a clínica é convidada a trocar a senha.</p>
      <button className="button ghost" type="button" onClick={onClose}>Já anotei</button>
    </div>
  );
}

const PlanBadge = ({ plan }: { plan: PlanId }) => <span className={`badge plan-${plan}`}>{planNames[plan]}</span>;

/** Espaço e quantidade de arquivos na lista: não medida e medida sem arquivos são situações diferentes. */
function StorageCell({ storage }: { storage: StorageUsage | null }) {
  if (!storage) return <span className="muted">Ainda não medido</span>;
  if (storage.files === 0) return <span className="muted">{formatFileCount(0)}</span>;
  return <><strong>{formatBytes(storage.bytes)}</strong><small>{formatFileCount(storage.files)}</small></>;
}

function Clinics({ onUnauthorized }: { onUnauthorized: () => void }) {
  const clinics = useResource<ClinicSummary[]>('/api/clinics', onUnauthorized);
  const [search, setSearch] = useState('');
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<(CreatedClinic) | null>(null);
  const term = search.trim().toLowerCase();
  const visible = (clinics.data ?? []).filter((clinic) => !term || clinic.name.toLowerCase().includes(term) || clinic.administrators.some((admin) => admin.email.toLowerCase().includes(term)));
  return (
    <section>
      <div className="page-head">
        <div><h1>Clínicas</h1><p className="muted">{clinics.data ? `${clinics.data.length} cadastradas` : ' '}</p></div>
        <div className="action-row tight">
          <label className="search"><Search size={16} /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Buscar por clínica ou e-mail" aria-label="Buscar clínica" /></label>
          <button className="button primary" type="button" onClick={() => { setCreating(true); setCreated(null); }}><Plus size={16} /> Nova clínica</button>
        </div>
      </div>
      {creating && <NewClinic onUnauthorized={onUnauthorized} onCancel={() => setCreating(false)} onCreated={(result) => { setCreating(false); setCreated(result); void clinics.reload(); }} />}
      {created && <div className="card">
        <h2>Clínica criada</h2>
        <p><a className="row-link" href={`#/clinicas/${created.clinic.id}`}>{created.clinic.name}</a> começa no Free. O administrador confirma o e-mail no primeiro acesso.</p>
        <CredentialBox credential={created} onClose={() => setCreated(null)} />
      </div>}
      <PageState loading={clinics.loading} error={clinics.error}>
        {clinics.data && <div className="card table-card">
          <table>
            <thead><tr><th>Clínica</th><th>Acesso atual</th><th>Situação comercial</th><th>Conta</th><th>Arquivos</th><th>Solicitação</th></tr></thead>
            <tbody>
              {visible.map((clinic) => (
                <tr key={clinic.id}>
                  <td><a className="row-link" href={`#/clinicas/${clinic.id}`}>{clinic.name}</a><small>{clinic.administrators.map((admin) => admin.email).join(', ') || 'Sem administrador'}</small></td>
                  <td><PlanBadge plan={clinic.effectivePlan} /></td>
                  <td>{commercialStatus(clinic.subscription)}</td>
                  <td>{clinic.active ? 'Ativa' : <span className="badge danger">Bloqueada</span>}</td>
                  <td><StorageCell storage={clinic.storage} /></td>
                  <td>{clinic.pendingRequest ? <span className="badge warn">Quer {planNames[clinic.pendingRequest.requestedPlanId]}</span> : <span className="muted">—</span>}</td>
                </tr>
              ))}
              {visible.length === 0 && <tr><td colSpan={6} className="muted">Nenhuma clínica encontrada.</td></tr>}
            </tbody>
          </table>
        </div>}
      </PageState>
    </section>
  );
}

function NewClinic({ onUnauthorized, onCancel, onCreated }: { onUnauthorized: () => void; onCancel: () => void; onCreated: (result: CreatedClinic) => void }) {
  const action = useAction(onUnauthorized);
  const [clinicName, setClinicName] = useState('');
  const [administratorName, setAdministratorName] = useState('');
  const [email, setEmail] = useState('');
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void action.run(() => api<CreatedClinic>('/api/clinics', { method: 'POST', body: { clinicName, administratorName, email } }), onCreated);
  };
  return (
    <form className="card" onSubmit={submit} aria-label="Nova clínica">
      <h2>Nova clínica</h2>
      <p className="muted">Cria a clínica no Free com o primeiro administrador. A senha provisória aparece ao salvar.</p>
      <div className="grid-3 form-grid">
        <label>Nome da clínica<input required minLength={2} maxLength={200} value={clinicName} onChange={(event) => setClinicName(event.target.value)} /></label>
        <label>Nome do administrador<input required maxLength={200} autoComplete="off" value={administratorName} onChange={(event) => setAdministratorName(event.target.value)} /></label>
        <label>E-mail do administrador<input required type="email" maxLength={320} autoComplete="off" value={email} onChange={(event) => setEmail(event.target.value)} /></label>
      </div>
      {action.error && <p className="error" role="alert">{action.error}</p>}
      <div className="action-row">
        <button className="button primary" type="submit" disabled={action.pending}>{action.pending ? 'Criando…' : 'Criar clínica'}</button>
        <button className="button" type="button" disabled={action.pending} onClick={onCancel}>Cancelar</button>
      </div>
    </form>
  );
}

function useAction(onUnauthorized: () => void) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async <T,>(action: () => Promise<T>, onDone: (result: T) => void) => {
    setPending(true);
    setError(null);
    try {
      onDone(await action());
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401) onUnauthorized();
      setError(failure instanceof Error ? failure.message : 'Não foi possível concluir.');
    } finally {
      setPending(false);
    }
  };
  return { pending, error, run, clearError: () => setError(null) };
}

const statusNames: Record<SubscriptionStatus, string> = { active: 'ativo', paused: 'pausado', inactive: 'cancelado' };

function Clinic({ id, onUnauthorized }: { id: string; onUnauthorized: () => void }) {
  const clinic = useResource<ClinicDetail>(`/api/clinics/${id}`, onUnauthorized);
  const action = useAction(onUnauthorized);
  const [planChoice, setPlanChoice] = useState<'standard' | 'pro'>('standard');
  const [planEmail, setPlanEmail] = useState<PlanEmail>(null);
  const [credential, setCredential] = useState<TemporaryCredential | null>(null);
  const data = clinic.data;
  const subscription = data?.subscription ?? null;
  const hasPaidLink = !!subscription && subscription.status !== 'inactive';

  const change = (planId: PlanId, status: SubscriptionStatus, confirmation?: string) => {
    if (confirmation && !window.confirm(confirmation)) return;
    setPlanEmail(null);
    void action.run(() => api<ClinicDetail & { planEmail: PlanEmail }>(`/api/clinics/${id}/subscription`, { method: 'POST', body: { planId, status } }), ({ planEmail: outcome, ...detail }) => {
      clinic.setData(detail);
      setPlanEmail(outcome);
    });
  };
  const resetPassword = (administrator: ClinicDetail['administrators'][number]) => {
    if (!window.confirm(`Redefinir a senha de ${administrator.name}? As sessões abertas dessa pessoa caem na hora e a senha atual deixa de valer.`)) return;
    setCredential(null);
    setPlanEmail(null);
    void action.run(() => api<TemporaryCredential>(`/api/clinics/${id}/administrators/password-reset`, { method: 'POST', body: { userId: administrator.id } }), setCredential);
  };
  const setActive = (active: boolean) => {
    const question = active ? 'Liberar o acesso desta clínica novamente?' : 'Bloquear a clínica? As sessões abertas caem na hora; os dados são preservados.';
    if (!window.confirm(question)) return;
    setPlanEmail(null);
    void action.run(() => api<ClinicDetail>(`/api/clinics/${id}/active`, { method: 'POST', body: { active } }), clinic.setData);
  };
  const resolve = (request: PlanRequest, decision: 'approve' | 'reject') => {
    const body = confirmResolution(request, decision);
    if (!body) return;
    setPlanEmail(null);
    void action.run(() => api<{ planEmail: PlanEmail }>(`/api/requests/${request.id}/resolve`, { method: 'POST', body }), ({ planEmail: outcome }) => {
      setPlanEmail(outcome);
      void clinic.reload();
    });
  };

  return (
    <section>
      <a className="back" href="#/clinicas"><ArrowLeft size={15} /> Clínicas</a>
      <PageState loading={clinic.loading} error={clinic.error}>
        {data && <>
          <div className="page-head">
            <div><h1>{data.name}</h1><p className="muted">Cadastrada em {formatDateTime(data.createdAt)}{data.cnpj ? ` · CNPJ ${data.cnpj}` : ''}</p></div>
            {!data.active && <span className="badge danger">Clínica bloqueada</span>}
          </div>
          {action.error && <p className="error" role="alert">{action.error}</p>}
          <PlanEmailNotice outcome={planEmail} />
          <div className="grid-2">
            <article className="card">
              <h2>Assinatura</h2>
              <dl className="facts">
                <div><dt>Acesso atual</dt><dd><PlanBadge plan={data.effectivePlan} /></dd></div>
                <div><dt>Situação comercial</dt><dd>{commercialStatus(subscription)}</dd></div>
                {subscription && <div><dt>{subscription.endedAt ? 'Encerrada em' : 'Desde'}</dt><dd>{formatDateTime(subscription.endedAt ?? subscription.startedAt)}</dd></div>}
              </dl>
              <div className="action-row">
                <label className="inline-field">Plano
                  <select value={planChoice} onChange={(event) => setPlanChoice(event.target.value as 'standard' | 'pro')}>
                    <option value="standard">Standard</option>
                    <option value="pro">Pró</option>
                  </select>
                </label>
                <button className="button primary" type="button" disabled={action.pending || (subscription?.status === 'active' && subscription.planId === planChoice)} onClick={() => change(planChoice, 'active', `Aplicar o plano ${planNames[planChoice]} a ${data.name}? O acesso da clínica muda na hora.`)}>
                  {subscription?.status === 'paused' && subscription.planId === planChoice ? 'Retomar plano' : `Ativar ${planNames[planChoice]}`}
                </button>
              </div>
              {hasPaidLink && <div className="action-row">
                {subscription.status === 'active' && <button className="button" type="button" disabled={action.pending} onClick={() => change(subscription.planId, 'paused', 'Pausar o plano? A clínica volta ao acesso Free e as funções pagas ficam congeladas.')}>Pausar plano</button>}
                <button className="button danger" type="button" disabled={action.pending} onClick={() => change(subscription.planId, 'inactive', 'Cancelar o plano pago? A clínica volta ao Free; o histórico é preservado.')}>Cancelar plano</button>
              </div>}
              <p className="hint">Ativar libera o plano na hora. Pausar e cancelar devolvem a clínica ao Free sem apagar dados.</p>
            </article>
            <article className="card">
              <h2>Conta da clínica</h2>
              <dl className="facts">
                <div><dt>Acesso ao sistema</dt><dd>{data.active ? 'Liberado' : 'Bloqueado'}</dd></div>
                {data.phone && <div><dt>Telefone</dt><dd>{data.phone}</dd></div>}
                {data.address && <div><dt>Endereço</dt><dd>{data.address}</dd></div>}
              </dl>
              <h3>Arquivos</h3>
              <dl className="facts">
                <div><dt>Espaço usado</dt><dd>{data.storage ? formatBytes(data.storage.bytes) : 'Ainda não medido'}</dd></div>
                {data.storage && <div><dt>Quantidade</dt><dd>{formatFileCount(data.storage.files)}</dd></div>}
                {data.storage && <div><dt>Medido em</dt><dd>{formatDateTime(data.storage.measuredAt)}</dd></div>}
              </dl>
              <p className="hint">Atualizado a cada 6 horas. Fotos de perfil e arquivos antigos sem dono identificado não entram.</p>
              <h3>Administradores</h3>
              <ul className="plain-list">
                {data.administrators.map((admin) => (
                  <li key={admin.id} className="admin-row">
                    <div><strong>{admin.name}</strong><small>{admin.email}{admin.emailVerified ? '' : ' · e-mail não confirmado'}</small></div>
                    <button className="button" type="button" disabled={action.pending} onClick={() => resetPassword(admin)} aria-label={`Redefinir senha de ${admin.name}`}><KeyRound size={15} /> Redefinir senha</button>
                  </li>
                ))}
                {data.administrators.length === 0 && <li className="muted">Nenhum administrador vinculado.</li>}
              </ul>
              {credential && <CredentialBox credential={credential} onClose={() => setCredential(null)} />}
              <div className="action-row">
                <button className={`button ${data.active ? 'danger' : ''}`} type="button" disabled={action.pending} onClick={() => setActive(!data.active)}>{data.active ? 'Bloquear clínica' : 'Desbloquear clínica'}</button>
              </div>
            </article>
          </div>
          <ClinicFeatures key={data.effectivePlan} id={id} onUnauthorized={onUnauthorized} />
          <article className="card">
            <h2>Solicitações de plano</h2>
            <RequestList requests={data.requests} pending={action.pending} onResolve={resolve} showClinic={false} />
          </article>
          <article className="card">
            <h2>Histórico comercial</h2>
            {data.events.length === 0 ? <p className="muted">Nenhuma mudança registrada.</p> : <ul className="timeline">
              {data.events.map((event) => (
                <li key={event.id}>
                  <strong>{event.toPlanId ? planNames[event.toPlanId] : 'Plano'} {statusNames[event.toStatus]}</strong>
                  <small>{event.fromStatus && event.fromPlanId ? `antes: ${planNames[event.fromPlanId]} ${statusNames[event.fromStatus]} · ` : ''}{formatDateTime(event.occurredAt)} · por {event.actorName}{event.actorKind === 'clinic' ? ' (clínica)' : ''}</small>
                </li>
              ))}
            </ul>}
          </article>
        </>}
      </PageState>
    </section>
  );
}

function featureOrigin(feature: ClinicFeature) {
  const override = feature.override && !feature.override.expired ? feature.override : null;
  if (override) return override.mode === 'grant' ? 'Liberada por exceção' : 'Bloqueada por exceção';
  return feature.inPlan ? 'Do plano' : 'Fora do plano';
}

/** Linha de detalhe da exceção: o que ela fazia, o motivo e o prazo (ou quando venceu). */
function overrideDetail(override: NonNullable<ClinicFeature['override']>) {
  const what = override.expired ? (override.mode === 'grant' ? 'Liberação vencida' : 'Bloqueio vencido') : null;
  const deadline = override.expiresAt ? `${override.expired ? 'venceu em' : 'até'} ${formatDateTime(override.expiresAt)}` : null;
  return [what, `“${override.reason}”`, deadline].filter(Boolean).join(' · ');
}

/** Funcionalidades efetivas da clínica: o que vem do plano e as exceções comerciais (liberar ou bloquear), cada uma com motivo e expiração opcional. */
function ClinicFeatures({ id, onUnauthorized }: { id: string; onUnauthorized: () => void }) {
  const features = useResource<{ features: ClinicFeature[] }>(`/api/clinics/${id}/entitlements`, onUnauthorized);
  const action = useAction(onUnauthorized);
  const [editing, setEditing] = useState<{ featureId: string; mode: 'grant' | 'revoke' } | null>(null);
  const [reason, setReason] = useState('');
  const [expiresOn, setExpiresOn] = useState('');
  const [reasonError, setReasonError] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const reasonInput = useRef<HTMLInputElement>(null);
  const rows = useRef(new Map<string, HTMLTableRowElement>());
  // Depois de salvar, cancelar ou herdar, o foco volta para a linha da funcionalidade (o botão clicado pode ter sumido).
  const [returnFocus, setReturnFocus] = useState<string | null>(null);
  useEffect(() => {
    if (!returnFocus || editing) return;
    rows.current.get(returnFocus)?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
    setReturnFocus(null);
  }, [returnFocus, editing, features.data, action.pending]);
  const start = (featureId: string, mode: 'grant' | 'revoke') => { setEditing({ featureId, mode }); setReason(''); setExpiresOn(''); setReasonError(false); setSaved(null); action.clearError(); };
  const close = (featureId: string) => { setEditing(null); setReturnFocus(featureId); action.clearError(); };
  const done = (feature: ClinicFeature, message: string) => (result: { features: ClinicFeature[] }) => {
    features.setData(result);
    setSaved(`${feature.name}: ${message}`);
    close(feature.id);
  };
  const submit = (feature: ClinicFeature) => (event: FormEvent) => {
    event.preventDefault();
    if (!editing) return;
    if (!reason.trim()) {
      setReasonError(true);
      reasonInput.current?.focus();
      return;
    }
    setSaved(null);
    // A data vale até o fim do dia escolhido, no fuso de quem opera o painel.
    const expiresAt = expiresOn ? new Date(`${expiresOn}T23:59:59`).toISOString() : null;
    const message = editing.mode === 'grant' ? 'liberada para esta clínica.' : 'bloqueada para esta clínica.';
    void action.run(() => api<{ features: ClinicFeature[] }>(`/api/clinics/${id}/entitlements/${encodeURIComponent(editing.featureId)}`, { method: 'PUT', body: { mode: editing.mode, reason, expiresAt } }), done(feature, message));
  };
  const inherit = (feature: ClinicFeature) => {
    if (!window.confirm(`Voltar a seguir o plano em "${feature.name}"? A exceção desta clínica é removida.`)) return;
    setSaved(null);
    void action.run(() => api<{ features: ClinicFeature[] }>(`/api/clinics/${id}/entitlements/${encodeURIComponent(feature.id)}`, { method: 'DELETE' }), done(feature, 'voltou a seguir o plano.'));
  };
  return (
    <article className="card">
      <h2>Funcionalidades</h2>
      <p className="muted">O que a clínica pode usar agora: as funcionalidades do plano, mais as exceções comerciais abaixo. Cada linha só oferece o que muda o acesso: Liberar o que está fora do plano, Bloquear o que o plano dá e Herdar do plano para remover a exceção. Exceção vencida deixa de valer; herdar apaga o registro.</p>
      {action.error && !editing && <p className="error" role="alert">{action.error}</p>}
      {saved && <p className="success" role="status">{saved}</p>}
      <PageState loading={features.loading} error={features.error}>
        {features.data && <div className="table-card">
          <table className="feature-table">
            <thead><tr><th scope="col">Funcionalidade</th><th scope="col">Origem</th><th scope="col">Situação</th><th scope="col">Ações</th></tr></thead>
            <tbody>
              {features.data.features.map((feature) => {
                const override = feature.override;
                const live = override && !override.expired ? override : null;
                const actions = clinicFeatureActions(feature);
                const reasonErrorId = `${feature.id}-reason-error`;
                return [
                  <tr key={feature.id} ref={(row) => { if (row) rows.current.set(feature.id, row); else rows.current.delete(feature.id); }}>
                    <td><strong>{feature.name}</strong><small>{feature.description}</small></td>
                    <td data-label="Origem">
                      <span className="badge-row">
                        <span className={`badge ${live ? (live.mode === 'grant' ? 'warn' : 'danger') : ''}`}>{featureOrigin(feature)}</span>
                        {override?.expired && <span className="badge expired">Exceção vencida</span>}
                      </span>
                      {override && <small>{overrideDetail(override)}</small>}
                    </td>
                    <td data-label="Situação">{feature.effective ? <span className="badge ok">Ativa</span> : <span className="badge">Inativa</span>}</td>
                    <td>
                      <div className="action-row tight feature-actions">
                        {actions.change === 'grant' && <button className="button" type="button" disabled={action.pending} onClick={() => start(feature.id, 'grant')} aria-label={`Liberar ${feature.name}`} aria-expanded={editing?.featureId === feature.id && editing.mode === 'grant'}>Liberar</button>}
                        {actions.change === 'revoke' && <button className="button danger" type="button" disabled={action.pending} onClick={() => start(feature.id, 'revoke')} aria-label={`Bloquear ${feature.name}`} aria-expanded={editing?.featureId === feature.id && editing.mode === 'revoke'}>Bloquear</button>}
                        {actions.inherit && <button className="button" type="button" disabled={action.pending} onClick={() => inherit(feature)} aria-label={`Herdar do plano: ${feature.name}`}>Herdar do plano</button>}
                      </div>
                    </td>
                  </tr>,
                  editing?.featureId === feature.id && <tr key={`${feature.id}-form`} className="feature-form-row">
                    <td colSpan={4}>
                      <form onSubmit={submit(feature)} noValidate aria-label={`${editing.mode === 'grant' ? 'Liberar' : 'Bloquear'} ${feature.name}`}>
                        <div className="grid-2 form-grid">
                          <label>Motivo (obrigatório, fica no histórico)
                            <input ref={reasonInput} required maxLength={500} value={reason} autoFocus aria-invalid={reasonError} aria-describedby={reasonError ? reasonErrorId : undefined}
                              onChange={(event) => { setReason(event.target.value); if (event.target.value.trim()) setReasonError(false); }} />
                          </label>
                          <label>Expira em (opcional, até o fim do dia)<input type="date" value={expiresOn} min={localDateInputValue(new Date())} onChange={(event) => setExpiresOn(event.target.value)} /></label>
                        </div>
                        {reasonError && <p className="error" role="alert" id={reasonErrorId}>Informe o motivo da exceção.</p>}
                        {action.error && <p className="error" role="alert">{action.error}</p>}
                        <div className="action-row">
                          <button className={`button ${editing.mode === 'grant' ? 'primary' : 'danger'}`} type="submit" disabled={action.pending}>{action.pending ? 'Salvando…' : editing.mode === 'grant' ? 'Liberar para esta clínica' : 'Bloquear para esta clínica'}</button>
                          <button className="button" type="button" disabled={action.pending} onClick={() => close(feature.id)}>Cancelar</button>
                        </div>
                      </form>
                    </td>
                  </tr>,
                ];
              })}
            </tbody>
          </table>
        </div>}
      </PageState>
    </article>
  );
}

/** Aprovar muda o acesso na hora, então pede confirmação; recusar aceita um motivo, que fica no histórico. */
function confirmResolution(request: PlanRequest, decision: 'approve' | 'reject'): { decision: 'approve' | 'reject'; note?: string } | null {
  const wanted = request.requestedPlanId === 'free' ? 'a volta ao Free' : `o plano ${planNames[request.requestedPlanId]}`;
  if (decision === 'approve') return window.confirm(`Aprovar ${wanted} para ${request.clinicName}? O acesso da clínica muda na hora.`) ? { decision } : null;
  const note = window.prompt(`Recusar ${wanted} de ${request.clinicName}. Motivo (opcional, fica no histórico):`, '');
  return note === null ? null : { decision, note };
}

const requestStatusNames: Record<PlanRequest['status'], string> = { pending: 'Aguardando', approved: 'Aprovada', rejected: 'Recusada', withdrawn: 'Retirada pela clínica' };

function RequestList({ requests, pending, onResolve, showClinic }: { requests: PlanRequest[]; pending: boolean; onResolve: (request: PlanRequest, decision: 'approve' | 'reject') => void; showClinic: boolean }) {
  if (requests.length === 0) return <p className="muted">Nenhuma solicitação.</p>;
  return (
    <ul className="request-list">
      {requests.map((request) => (
        <li key={request.id}>
          <div>
            <strong>{showClinic && <><a className="row-link" href={`#/clinicas/${request.tenantId}`}>{request.clinicName}</a> · </>}{request.requestedPlanId === 'free' ? 'Voltar ao Free' : `Quer o ${planNames[request.requestedPlanId]}`}</strong>
            <small>
              {request.requestedByName ?? 'Usuário removido'}{request.requestedByEmail ? ` (${request.requestedByEmail})` : ''} · {formatDateTime(request.createdAt)}
              {request.status !== 'pending' && ` · ${requestStatusNames[request.status]}${request.resolvedByName ? ` por ${request.resolvedByName}` : ''}${request.resolutionNote ? ` · “${request.resolutionNote}”` : ''}`}
            </small>
          </div>
          {request.status === 'pending'
            ? <div className="action-row tight">
                <button className="button primary" type="button" disabled={pending} onClick={() => onResolve(request, 'approve')}>Aprovar e aplicar</button>
                <button className="button" type="button" disabled={pending} onClick={() => onResolve(request, 'reject')}>Recusar</button>
              </div>
            : <span className={`badge ${request.status === 'approved' ? 'ok' : ''}`}>{requestStatusNames[request.status]}</span>}
        </li>
      ))}
    </ul>
  );
}

function Requests({ onUnauthorized }: { onUnauthorized: () => void }) {
  const [filter, setFilter] = useState<'pending' | 'all'>('pending');
  const requests = useResource<PlanRequest[]>(filter === 'pending' ? '/api/requests?status=pending' : '/api/requests', onUnauthorized);
  const action = useAction(onUnauthorized);
  const [planEmail, setPlanEmail] = useState<PlanEmail>(null);
  const resolve = (request: PlanRequest, decision: 'approve' | 'reject') => {
    const body = confirmResolution(request, decision);
    if (!body) return;
    setPlanEmail(null);
    void action.run(() => api<{ planEmail: PlanEmail }>(`/api/requests/${request.id}/resolve`, { method: 'POST', body }), ({ planEmail: outcome }) => {
      setPlanEmail(outcome);
      void requests.reload();
    });
  };
  return (
    <section>
      <div className="page-head">
        <div><h1>Solicitações</h1><p className="muted">Pedidos de mudança de plano feitos pelas clínicas. Aprovar aplica o plano na hora.</p></div>
        <div className="segmented" role="group" aria-label="Filtrar solicitações">
          <button type="button" aria-pressed={filter === 'pending'} onClick={() => setFilter('pending')}>Aguardando</button>
          <button type="button" aria-pressed={filter === 'all'} onClick={() => setFilter('all')}>Todas</button>
        </div>
      </div>
      {action.error && <p className="error" role="alert">{action.error}</p>}
      <PlanEmailNotice outcome={planEmail} />
      <PageState loading={requests.loading} error={requests.error}>
        {requests.data && <div className="card"><RequestList requests={requests.data} pending={action.pending} onResolve={resolve} showClinic /></div>}
      </PageState>
    </section>
  );
}

function Plans({ onUnauthorized }: { onUnauthorized: () => void }) {
  const plans = useResource<CatalogPlan[]>('/api/plans', onUnauthorized);
  const features = useResource<Feature[]>('/api/features', onUnauthorized);
  return (
    <section>
      <div className="page-head"><div><h1>Planos</h1><p className="muted">Preço, periodicidade, disponibilidade e funcionalidades de cada plano. Cada mudança é registrada com o autor.</p></div></div>
      <PageState loading={plans.loading || features.loading} error={plans.error ?? features.error}>
        <div className="grid-3">{(plans.data ?? []).map((plan) => <PlanEditor key={plan.id} plan={plan} onSaved={plans.setData} onUnauthorized={onUnauthorized} />)}</div>
        {plans.data && features.data && <PlanMatrix plans={plans.data} features={features.data} onSaved={plans.setData} onUnauthorized={onUnauthorized} />}
      </PageState>
    </section>
  );
}

function PlanEditor({ plan, onSaved, onUnauthorized }: { plan: CatalogPlan; onSaved: (plans: CatalogPlan[]) => void; onUnauthorized: () => void }) {
  const action = useAction(onUnauthorized);
  const [price, setPrice] = useState(plan.priceCents === null ? '' : (plan.priceCents / 100).toFixed(2).replace('.', ','));
  const [interval, setBillingInterval] = useState<'month' | 'year'>(plan.billingInterval ?? 'month');
  const [available, setAvailable] = useState(plan.available);
  const [saved, setSaved] = useState(false);
  const isFree = plan.id === 'free';
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setSaved(false);
    const priceCents = parsePriceToCents(price);
    if (priceCents === undefined) return void action.run(() => Promise.reject(new Error('Preço inválido. Use o formato 149,90.')), () => null);
    const body = { priceCents, billingInterval: priceCents === null ? null : interval, available };
    void action.run(() => api<CatalogPlan[]>(`/api/plans/${plan.id}`, { method: 'PUT', body }), (next) => { onSaved(next); setSaved(true); });
  };
  return (
    <form className="card" onSubmit={submit}>
      <h2>{plan.name}</h2>
      <p className="muted">{formatPrice(plan)} · {plan.capabilities.length} funcionalidades</p>
      {isFree ? <p className="hint">O Free é a base gratuita: sempre disponível e sem preço.</p> : <>
        <label>Preço (R$)<input inputMode="decimal" placeholder="Ex.: 149,90" value={price} onChange={(event) => setPrice(event.target.value)} /></label>
        <label>Periodicidade
          <select value={interval} onChange={(event) => setBillingInterval(event.target.value as 'month' | 'year')}>
            <option value="month">Mensal</option>
            <option value="year">Anual</option>
          </select>
        </label>
        <label className="check"><input type="checkbox" checked={available} onChange={(event) => setAvailable(event.target.checked)} /> Disponível para solicitação</label>
        {action.error && <p className="error" role="alert">{action.error}</p>}
        {saved && <p className="success" role="status">Salvo.</p>}
        <button className="button primary" type="submit" disabled={action.pending}>Salvar</button>
      </>}
    </form>
  );
}

/** Matriz de cada plano: o que está gravado ou, com `drafts`, o rascunho por cima. */
function planMatrixOf(plans: CatalogPlan[], drafts: Partial<Record<PlanId, string[]>> = {}): PlanMatrixState {
  const of = (id: PlanId) => drafts[id] ?? plans.find((plan) => plan.id === id)?.capabilities ?? [];
  return { free: of('free'), standard: of('standard'), pro: of('pro') };
}

/**
 * Matriz de funcionalidades por plano. Um plano superior inclui tudo do inferior e o Free não perde o que já oferece:
 * o painel confere isso antes de perguntar o impacto (com a mesma regra e mensagem da API, que segue como autoridade).
 * Antes de gravar, o operador vê quantas clínicas serão afetadas.
 */
function PlanMatrix({ plans, features, onSaved, onUnauthorized }: { plans: CatalogPlan[]; features: Feature[]; onSaved: (plans: CatalogPlan[]) => void; onUnauthorized: () => void }) {
  const action = useAction(onUnauthorized);
  const [drafts, setDrafts] = useState<Partial<Record<PlanId, string[]>>>({});
  const [saved, setSaved] = useState<PlanId | null>(null);
  const [invalid, setInvalid] = useState<string | null>(null);
  const current = (plan: CatalogPlan) => drafts[plan.id] ?? plan.capabilities;
  const changes = (plan: CatalogPlan) => {
    const draft = current(plan);
    return { added: draft.filter((feature) => !plan.capabilities.includes(feature)), removed: plan.capabilities.filter((feature) => !draft.includes(feature)) };
  };
  const toggle = (plan: CatalogPlan, featureId: string, checked: boolean) => {
    setSaved(null);
    setInvalid(null);
    setDrafts((all) => ({ ...all, [plan.id]: checked ? [...current(plan), featureId] : current(plan).filter((feature) => feature !== featureId) }));
  };
  const save = (plan: CatalogPlan) => {
    const { added, removed } = changes(plan);
    setSaved(null);
    // Mesma regra da API, contra o que está gravado nos outros planos: recusa na hora, sem confirmação nem requisição.
    const names = new Map(features.map((feature) => [feature.id, feature.name]));
    const savedMatrix = planMatrixOf(plans);
    const violation = planFeaturesViolation(plan.id, current(plan), savedMatrix, names);
    if (violation) {
      const first = planToSaveFirst(plan.id, planMatrixOf(plans, drafts), savedMatrix, names);
      action.clearError();
      setInvalid(first ? `${violation} Salve antes as funcionalidades do ${planNames[first]}: o rascunho dele resolve isso.` : violation);
      return;
    }
    setInvalid(null);
    void action.run(async () => {
      const { clinics } = await api<{ clinics: number }>(`/api/plans/${plan.id}/impact`);
      const affected = `${clinics} ${clinics === 1 ? 'clínica' : 'clínicas'}`;
      if (!window.confirm(`Esta mudança afeta ${affected} com este plano. ${plan.name}: ${added.length} funcionalidade(s) a incluir e ${removed.length} a retirar.${plan.id === 'free' && added.length > 0 ? ' Atenção: o que for incluído no Free não poderá ser retirado depois.' : ''} As clínicas passam a ter o novo acesso na hora. Salvar?`)) return null;
      return api<CatalogPlan[]>(`/api/plans/${plan.id}/features`, { method: 'PUT', body: { features: current(plan) } });
    }, (next) => {
      if (!next) return;
      setDrafts(({ [plan.id]: _discarded, ...rest }) => rest);
      setSaved(plan.id);
      onSaved(next);
    });
  };
  return (
    <article className="card matrix">
      <h2>Funcionalidades por plano</h2>
      <p className="muted" id="matrix-rule">Um plano superior inclui tudo do inferior, e o Free não perde o que já oferece. Para liberar algo a uma única clínica, use as exceções na página da clínica.</p>
      <div className="table-card">
        <table>
          <thead><tr><th scope="col">Funcionalidade</th>{plans.map((plan) => <th key={plan.id} scope="col" className="matrix-cell">{plan.name}</th>)}</tr></thead>
          <tbody>
            {features.map((feature) => (
              <tr key={feature.id}>
                <th scope="row" className="feature-name"><span>{feature.name}</span><small>{feature.description}</small></th>
                {plans.map((plan) => {
                  const locked = plan.id === 'free' && plan.capabilities.includes(feature.id);
                  const checked = current(plan).includes(feature.id);
                  // Célula alterada e ainda não salva fica marcada, para o operador ver o rascunho antes de salvar.
                  const dirty = checked !== plan.capabilities.includes(feature.id);
                  return <td key={plan.id} className={`matrix-cell${dirty ? ' dirty' : ''}`} data-label={plan.name}>
                    <input type="checkbox" aria-label={`${feature.name} no ${plan.name}`} checked={checked} disabled={action.pending || locked}
                      aria-describedby={locked ? 'matrix-rule' : undefined} title={locked ? 'O Free não perde o que já oferece.' : undefined}
                      onChange={(event) => toggle(plan, feature.id, event.target.checked)} />
                  </td>;
                })}
              </tr>
            ))}
          </tbody>
          <tfoot><tr><td />{plans.map((plan) => {
            const { added, removed } = changes(plan);
            return <td key={plan.id} className="matrix-cell" data-label={plan.name}><button className="button primary" type="button" disabled={action.pending || (!added.length && !removed.length)} onClick={() => save(plan)} aria-label={`Salvar funcionalidades do ${plan.name}`}>Salvar</button></td>;
          })}</tr></tfoot>
        </table>
      </div>
      {/* O resultado aparece junto dos botões de salvar: a matriz é longa e o topo do cartão fica fora da tela. */}
      {(invalid ?? action.error) && <p className="error" role="alert">{invalid ?? action.error}</p>}
      {saved && <p className="success" role="status">Funcionalidades do plano {planNames[saved]} salvas.</p>}
      {plans.some((plan) => { const { added, removed } = changes(plan); return added.length + removed.length > 0; }) && <div className="action-row">
        <button className="button" type="button" disabled={action.pending} onClick={() => { setDrafts({}); setInvalid(null); action.clearError(); }}>Descartar alterações</button>
      </div>}
    </article>
  );
}

function localDateInputValue(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}
