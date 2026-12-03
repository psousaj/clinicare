import { Activity, ArrowLeft, Building2, Inbox, Layers, LogOut, Search } from 'lucide-react';
import { type FormEvent, type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import {
  type Admin, api, ApiError, type CatalogPlan, type ClinicDetail, type ClinicSummary, commercialStatus,
  formatDateTime, formatPrice, type PlanId, planNames, type PlanRequest, type SubscriptionStatus,
} from './api';
import { parsePriceToCents } from './price';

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

const PlanBadge = ({ plan }: { plan: PlanId }) => <span className={`badge plan-${plan}`}>{planNames[plan]}</span>;

function Clinics({ onUnauthorized }: { onUnauthorized: () => void }) {
  const clinics = useResource<ClinicSummary[]>('/api/clinics', onUnauthorized);
  const [search, setSearch] = useState('');
  const term = search.trim().toLowerCase();
  const visible = (clinics.data ?? []).filter((clinic) => !term || clinic.name.toLowerCase().includes(term) || clinic.administrators.some((admin) => admin.email.toLowerCase().includes(term)));
  return (
    <section>
      <div className="page-head">
        <div><h1>Clínicas</h1><p className="muted">{clinics.data ? `${clinics.data.length} cadastradas` : ' '}</p></div>
        <label className="search"><Search size={16} /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Buscar por clínica ou e-mail" aria-label="Buscar clínica" /></label>
      </div>
      <PageState loading={clinics.loading} error={clinics.error}>
        {clinics.data && <div className="card table-card">
          <table>
            <thead><tr><th>Clínica</th><th>Acesso atual</th><th>Situação comercial</th><th>Conta</th><th>Solicitação</th></tr></thead>
            <tbody>
              {visible.map((clinic) => (
                <tr key={clinic.id}>
                  <td><a className="row-link" href={`#/clinicas/${clinic.id}`}>{clinic.name}</a><small>{clinic.administrators.map((admin) => admin.email).join(', ') || 'Sem administrador'}</small></td>
                  <td><PlanBadge plan={clinic.effectivePlan} /></td>
                  <td>{commercialStatus(clinic.subscription)}</td>
                  <td>{clinic.active ? 'Ativa' : <span className="badge danger">Bloqueada</span>}</td>
                  <td>{clinic.pendingRequest ? <span className="badge warn">Quer {planNames[clinic.pendingRequest.requestedPlanId]}</span> : <span className="muted">—</span>}</td>
                </tr>
              ))}
              {visible.length === 0 && <tr><td colSpan={5} className="muted">Nenhuma clínica encontrada.</td></tr>}
            </tbody>
          </table>
        </div>}
      </PageState>
    </section>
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
  return { pending, error, run };
}

const statusNames: Record<SubscriptionStatus, string> = { active: 'ativo', paused: 'pausado', inactive: 'cancelado' };

function Clinic({ id, onUnauthorized }: { id: string; onUnauthorized: () => void }) {
  const clinic = useResource<ClinicDetail>(`/api/clinics/${id}`, onUnauthorized);
  const action = useAction(onUnauthorized);
  const [planChoice, setPlanChoice] = useState<'standard' | 'pro'>('standard');
  const data = clinic.data;
  const subscription = data?.subscription ?? null;
  const hasPaidLink = !!subscription && subscription.status !== 'inactive';

  const change = (planId: PlanId, status: SubscriptionStatus, confirmation?: string) => {
    if (confirmation && !window.confirm(confirmation)) return;
    void action.run(() => api<ClinicDetail>(`/api/clinics/${id}/subscription`, { method: 'POST', body: { planId, status } }), clinic.setData);
  };
  const setActive = (active: boolean) => {
    const question = active ? 'Liberar o acesso desta clínica novamente?' : 'Bloquear a clínica? As sessões abertas caem na hora; os dados são preservados.';
    if (!window.confirm(question)) return;
    void action.run(() => api<ClinicDetail>(`/api/clinics/${id}/active`, { method: 'POST', body: { active } }), clinic.setData);
  };
  const resolve = (request: PlanRequest, decision: 'approve' | 'reject') => {
    const body = confirmResolution(request, decision);
    if (body) void action.run(() => api(`/api/requests/${request.id}/resolve`, { method: 'POST', body }), () => void clinic.reload());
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
              <h3>Administradores</h3>
              <ul className="plain-list">
                {data.administrators.map((admin) => <li key={admin.email}><strong>{admin.name}</strong><small>{admin.email}{admin.emailVerified ? '' : ' · e-mail não confirmado'}</small></li>)}
                {data.administrators.length === 0 && <li className="muted">Nenhum administrador vinculado.</li>}
              </ul>
              <div className="action-row">
                <button className={`button ${data.active ? 'danger' : ''}`} type="button" disabled={action.pending} onClick={() => setActive(!data.active)}>{data.active ? 'Bloquear clínica' : 'Desbloquear clínica'}</button>
              </div>
            </article>
          </div>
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
  const resolve = (request: PlanRequest, decision: 'approve' | 'reject') => {
    const body = confirmResolution(request, decision);
    if (body) void action.run(() => api(`/api/requests/${request.id}/resolve`, { method: 'POST', body }), () => void requests.reload());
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
      <PageState loading={requests.loading} error={requests.error}>
        {requests.data && <div className="card"><RequestList requests={requests.data} pending={action.pending} onResolve={resolve} showClinic /></div>}
      </PageState>
    </section>
  );
}

function Plans({ onUnauthorized }: { onUnauthorized: () => void }) {
  const plans = useResource<CatalogPlan[]>('/api/plans', onUnauthorized);
  return (
    <section>
      <div className="page-head"><div><h1>Planos</h1><p className="muted">Preço, periodicidade e disponibilidade exibidos às clínicas. As funcionalidades de cada plano são fixas.</p></div></div>
      <PageState loading={plans.loading} error={plans.error}>
        <div className="grid-3">{(plans.data ?? []).map((plan) => <PlanEditor key={plan.id} plan={plan} onSaved={plans.setData} onUnauthorized={onUnauthorized} />)}</div>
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
