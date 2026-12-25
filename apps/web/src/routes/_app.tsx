import { createFileRoute, Link, Outlet, redirect, useMatches, useNavigate, useRouter, useRouterState } from '@tanstack/react-router';
import { Activity, BadgeCheck, CalendarDays, ChevronDown, ChevronRight, ClipboardList, FileSignature, FileText, Globe, Layers, LayoutDashboard, LogOut, Menu, PartyPopper, Plus, Radar, Settings2, Sparkles, SquareKanban, UsersRound, WalletCards, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { BlockedAccess, type BlockedState } from '@/components/BlockedAccess';
import { ClinicLogo } from '@/components/ClinicLogo';
import { NoAccess } from '@/components/NoAccess';
import { QueryError } from '@/components/QueryState';
import { QuickActions } from '@/components/QuickActions';
import { Button } from '@/components/ui/button';
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { UserAvatar } from '@/components/UserAvatar';
import { onAccessBlocked, onPermissionRequired } from '@/lib/api';
import { fullDate } from '@/lib/civilDate';
import { capitalize, clinicToday } from '@/lib/finance';
import { useEntitlements, useSaasSubscriptionPolling } from '@/lib/entitlements';
import { usePermissions, type AccessRequirement } from '@/lib/permissions';
import { useSignOut } from '@/lib/session';
import { accountQuery, professionalProfileQuery, saasSubscriptionQuery, useUpdateInitialPasswordChoice } from '@/lib/queries';

// O que se usa todo dia vem primeiro e sem título; o que se arruma de vez em quando fica embaixo, em grupos.
const navigationGroups = { day: null, catalog: 'Cadastros', clinic: 'Clínica' } as const;
const navigation = [
  { to: '/', label: 'Visão geral', title: 'Hoje', icon: LayoutDashboard, access: 'patients.read', group: 'day' },
  { to: '/pacientes', label: 'Pacientes', title: 'Pacientes', icon: UsersRound, access: 'patients.read', group: 'day' },
  { to: '/agenda', label: 'Agenda', title: 'Agenda semanal', icon: CalendarDays, access: 'schedule', group: 'day' },
  { to: '/oportunidades', label: 'Oportunidades', title: 'Oportunidades', icon: SquareKanban, access: 'crm', group: 'day' },
  { to: '/radar', label: 'Radar', title: 'Radar de recuperação', icon: Radar, access: 'crm', group: 'day' },
  { to: '/financeiro', label: 'Financeiro', title: 'Financeiro', icon: WalletCards, access: 'payments', group: 'day' },
  { to: '/documentos', label: 'Documentos', title: 'Assinaturas do representante', icon: FileSignature, access: 'documents', group: 'day' },
  { to: '/procedimentos', label: 'Procedimentos', title: 'Procedimentos e combos', icon: Sparkles, access: 'catalog.read', group: 'catalog' },
  { to: '/planos', label: 'Planos', title: 'Planos', icon: Layers, access: 'catalog.read', group: 'catalog' },
  { to: '/eventos', label: 'Eventos', title: 'Eventos da clínica', icon: PartyPopper, access: 'catalog.read', group: 'catalog' },
  { to: '/formularios-anamnese', label: 'Formulários de anamnese', title: 'Formulários de anamnese', icon: ClipboardList, access: 'catalog.read', group: 'catalog' },
  { to: '/contratos', label: 'Contratos', title: 'Contratos da clínica', icon: FileText, access: 'catalog.read', group: 'catalog' },
  { to: '/site-da-clinica', label: 'Site da clínica', title: 'Site da clínica', icon: Globe, access: 'clinic.manage', group: 'clinic' },
  { to: '/planos-saas', label: 'Planos Clínicare', title: 'Assinatura e planos', icon: BadgeCheck, access: 'clinic.manage', group: 'clinic' },
] as const satisfies ReadonlyArray<{ to: string; label: string; title: string; icon: unknown; access: AccessRequirement; group: keyof typeof navigationGroups }>;
// Atalhos do rodapé no celular, em ordem de prioridade: cabem cinco. Oportunidades só ocupa lugar se o plano a inclui; quem
// não recebe pagamentos fica com documentos. O resto, incluindo o Radar, está no menu ao lado e no painel do dia.
const mobileShortcuts = ['/', '/pacientes', '/agenda', '/oportunidades', '/financeiro', '/documentos'];
const MOBILE_SHORTCUTS_LIMIT = 5;
const settingsEntry = { to: '/configuracoes', label: 'Configurações', title: 'Preferências da conta e da clínica.' } as const;
const planLabel = (id: 'free' | 'standard' | 'pro') => ({ free: 'Free', standard: 'Standard', pro: 'Pró' })[id];

type AccountState = { kind?: string; tenant?: { name?: string } };

export const Route = createFileRoute('/_app')({
  beforeLoad: async (): Promise<{ blocked: BlockedState | null }> => {
    const response = await fetch('/api/account/state', { credentials: 'include' });
    if (response.status === 401) throw redirect({ to: '/login' });
    const state = response.ok ? await response.json() as AccountState : null;
    if (state?.kind === 'onboarding') throw redirect({ to: '/onboarding' });
    // Logado e vinculado, mas sem entrada: a tela própria aparece aqui mesmo. Redirecionar ao login ou ao onboarding daria volta.
    if (state?.kind === 'member-inactive') return { blocked: { kind: 'member-inactive' } };
    if (state?.kind === 'team-plan-required') return { blocked: { kind: 'team-plan-required', clinicName: state.tenant?.name ?? null } };
    if (state?.kind !== 'clinic') throw redirect({ to: '/login' });
    return { blocked: null };
  },
  component: AuthenticatedArea,
});

function AuthenticatedArea() {
  const { blocked } = Route.useRouteContext();
  return blocked ? <BlockedAccess state={blocked} /> : <AppLayout />;
}

/** Reage aos 403 de acesso no meio do uso: relê o estado da conta (tela de bloqueio) ou as permissões (menu e telas). */
function useAccessChanges() {
  const router = useRouter();
  const queryClient = useQueryClient();
  useEffect(() => {
    let checking = false;
    // Várias consultas podem recusar juntas: uma releitura por vez basta.
    const offBlocked = onAccessBlocked(() => {
      if (checking) return;
      checking = true;
      void router.invalidate().finally(() => { checking = false; });
    });
    const offPermission = onPermissionRequired(() => {
      if (queryClient.isFetching({ queryKey: accountQuery.queryKey }) === 0) void queryClient.invalidateQueries({ queryKey: accountQuery.queryKey });
    });
    return () => { offBlocked(); offPermission(); };
  }, [router, queryClient]);
}

/** Página nova começa do topo: sem isto, tocar num item do fim do painel abria a tela seguinte já rolada. O Voltar não mexe. */
function useScrollTopOnNewPage() {
  const router = useRouter();
  useEffect(() => {
    let forward = false;
    const offHistory = router.history.subscribe(({ action }) => { forward = action.type === 'PUSH' || action.type === 'REPLACE'; });
    const offResolved = router.subscribe('onResolved', ({ pathChanged }) => { if (pathChanged && forward) document.documentElement.scrollTop = 0; });
    return () => { offHistory(); offResolved(); };
  }, [router]);
}

function NavigationPanelContent({ onNavigate, mobile = false }: { onNavigate: () => void; mobile?: boolean }) {
  const { account, can } = usePermissions();
  const profile = useQuery({ ...professionalProfileQuery, enabled: can('professional.self') });
  const saas = useQuery(saasSubscriptionQuery);
  const { has } = useEntitlements();
  const { signOut, signingOut, error: signOutError } = useSignOut(onNavigate);
  const userName = account.data?.user.name ?? '…';
  const tenantName = account.data?.tenant.name ?? '…';
  const council = profile.data?.registrationType && profile.data?.registrationNumber
    ? `${profile.data.registrationType} ${profile.data.registrationNumber}${profile.data.registrationState ? `/${profile.data.registrationState}` : ''}`
    : null;

  return (
    <>
      <div className="mobile-drawer-header">
        <Link className="brand" to="/" onClick={onNavigate}>
          <span className="brand-mark"><Activity size={19} /></span>
          <span>clínicare<span className="brand-dot">.</span></span>
        </Link>
        {mobile && <SheetClose asChild><button type="button" className="mobile-drawer-close" aria-label="Fechar menu"><X size={18} /></button></SheetClose>}
      </div>
      <div className="clinic-switch">
        <ClinicLogo name={tenantName} src={account.data?.tenant.logoUrl} />
        <span className="clinic-label"><strong>{tenantName}</strong><small>{saas.data ? `${planLabel(saas.data.effectivePlan)} · ${council ?? account.data?.user.email ?? ''}` : council ?? account.data?.user.email ?? '…'}</small></span>
        <ChevronDown size={15} />
      </div>
      <nav aria-label="Menu principal">
        {(Object.keys(navigationGroups) as Array<keyof typeof navigationGroups>).map((group) => {
          const items = navigation.filter(({ to, access, group: own }) => own === group && can(access) && (to !== '/eventos' || has('events')));
          const caption = navigationGroups[group];
          if (!items.length && group !== 'clinic') return null;
          return (
            <div key={group} className="nav-group" role={caption ? 'group' : undefined} aria-label={caption ?? undefined}>
              {caption && <div className="nav-caption" aria-hidden="true">{caption}</div>}
              {items.map(({ to, label, icon: Icon }) => (
                <Link key={to} to={to} className="nav-link" activeProps={{ className: 'active' }} activeOptions={{ exact: to === '/' }} onClick={onNavigate}>
                  <Icon size={18} />
                  <span>{label}</span>
                </Link>
              ))}
              {group === 'clinic' && <Link to="/configuracoes" className="nav-link" activeProps={{ className: 'active' }} onClick={onNavigate}><Settings2 size={18} /><span>Configurações</span></Link>}
            </div>
          );
        })}
      </nav>
      <div className="sidebar-bottom">
        <button type="button" className="nav-link w-full text-left" onClick={() => { void signOut(); }} disabled={signingOut}>
          <LogOut size={18} aria-hidden="true" />
          <span>{signingOut ? 'Saindo…' : 'Sair'}</span>
        </button>
        {signOutError && <p role="alert" className="m-0 px-3 text-xs text-destructive">{signOutError}</p>}
        <div className="profile-row">
          <UserAvatar name={userName} src={account.data?.user.photoUrl} />
          <div className="profile-copy"><strong>{userName}</strong><small>{tenantName}</small></div>
        </div>
      </div>
    </>
  );
}

function AppLayout() {
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const { account, can } = usePermissions();
  const { has } = useEntitlements();
  useSaasSubscriptionPolling();
  useAccessChanges();
  useScrollTopOnNewPage();
  const matches = useMatches();
  const initialPasswordChoice = useUpdateInitialPasswordChoice();
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const visibleNavigation = navigation.filter(({ to }) => to !== '/eventos' || has('events'));
  const current = pathname.startsWith('/configuracoes')
    ? settingsEntry
    : (visibleNavigation.find(({ to }) => (pathname === to || (to !== '/' && pathname.startsWith(`${to}/`)))) ?? navigation[0]);
  const path = pathname.replace(/(.)\/$/, '$1');
  const subtitle = path === '/' ? capitalize(fullDate(clinicToday()))
    : current.to === '/financeiro' ? can('finance') ? 'Recebimentos, visão do mês, despesas e repasse da equipe.' : 'Pagamentos de acompanhamentos e avulsos, com recibo.'
      : current.to === '/radar' ? 'Quem chamar hoje, e por quê.'
        : current.to === '/site-da-clinica' ? 'A página pública para divulgar no WhatsApp e no Instagram.'
          : 'Gestão de pacientes, procedimentos e cuidados.';
  const showNewPatient = path === '/pacientes' && can('patients.write');
  const allowed = matches.every(({ staticData }) => staticData.access === undefined || can(staticData.access));
  const dockNavigation = mobileShortcuts.flatMap((path) => navigation.filter(({ to, access }) => to === path && can(access) && (to !== '/oportunidades' || has('crm.pipeline')))).slice(0, MOBILE_SHORTCUTS_LIMIT);
  const isSigning = pathname.includes('/assinar');
  const ownHeader = matches.some(({ staticData }) => staticData.ownHeader);

  async function chooseInitialPassword(choice: 'accepted' | 'declined') {
    await initialPasswordChoice.mutateAsync(choice);
    if (choice === 'accepted') await navigate({ to: '/configuracoes', search: { tab: 'account' } });
  }

  return (
    <div className="app-shell">
      <Sheet open={mobileNavOpen} onOpenChange={setMobileNavOpen}>
        <aside className="sidebar desktop-sidebar" aria-label="Navegação principal">
          <NavigationPanelContent onNavigate={() => {}} />
        </aside>
        <main className="main-area">
          <header className="topbar">
            <div className="breadcrumb">{account.data?.tenant.name ?? '…'} <ChevronRight size={14} /> <strong>{current.label}</strong></div>
            <div className="topbar-right">
              <span className="date-chip"><CalendarDays size={15} /> {new Intl.DateTimeFormat('pt-BR', { dateStyle: 'full' }).format(new Date())}</span>
            </div>
          </header>
          <div className="content-wrap">
            {!(isSigning && allowed) && !ownHeader && <section className="welcome-row">
              <div>
                <h1>{current.title}</h1>
                <p className={path === '/' ? 'welcome-subtitle home-date' : 'welcome-subtitle'}>{subtitle}</p>
              </div>
              {path === '/' && <QuickActions />}
              {showNewPatient && <Button asChild><Link to="/pacientes/novo"><Plus size={17} /> Novo paciente</Link></Button>}
            </section>}
            {account.data?.user.initialPasswordChoice === 'pending' && (
              <section className="panel mb-4 grid gap-3 sm:grid-cols-[1fr_auto_auto]" aria-labelledby="initial-password-title">
                <div>
                  <h2 id="initial-password-title" className="m-0 text-base font-semibold">Proteja sua conta</h2>
                  <p className="m-0 mt-1 text-sm text-muted-foreground">Você está usando a senha inicial da clínica. Recomendamos criar uma senha própria; essa troca é opcional.</p>
                </div>
                <Button type="button" disabled={initialPasswordChoice.isPending} onClick={() => { void chooseInitialPassword('accepted').catch(() => undefined); }}>Quero trocar a senha</Button>
                <Button type="button" variant="ghost" disabled={initialPasswordChoice.isPending} onClick={() => { void chooseInitialPassword('declined').catch(() => undefined); }}>Manter por enquanto</Button>
              </section>
            )}
            {/* A tela só monta com as permissões conhecidas: assim nenhuma consulta que daria 403 chega a sair. */}
            {account.data
              ? allowed ? <Outlet /> : <NoAccess />
              : account.isError ? <section className="panel"><QueryError query={account} /></section>
                : <p className="text-sm text-muted-foreground" role="status">Carregando sua conta…</p>}
            {!(isSigning && allowed) && <footer className="page-footer">
              <span>Clínicare <span className="brand-dot">.</span> Gestão feita com cuidado.</span>
            </footer>}
          </div>
        </main>
        <nav className="mobile-dock" aria-label="Atalhos principais">
          <div className="mobile-dock-links">
            {dockNavigation.map(({ to, label, icon: Icon }) => (
              <Link key={to} to={to} className="mobile-dock-link" aria-label={label} title={label} activeProps={{ className: 'active' }} activeOptions={{ exact: to === '/' }} onClick={() => setMobileNavOpen(false)}>
                <Icon size={20} aria-hidden="true" />
              </Link>
            ))}
          </div>
          <SheetTrigger asChild>
            <button type="button" className="mobile-menu-trigger" aria-label="Abrir menu">
              <Menu size={21} aria-hidden="true" />
            </button>
          </SheetTrigger>
        </nav>
        <SheetContent
          id="mobile-navigation"
          side="left"
          showCloseButton={false}
          className="sidebar mobile-navigation-sheet gap-0"
          style={{ inset: 'max(12px, env(safe-area-inset-top)) auto max(12px, env(safe-area-inset-bottom)) 16px', width: 'min(320px, calc(100vw - 32px))', height: 'auto', maxWidth: 'none', padding: '18px 14px 14px', border: '1px solid rgb(233 237 232 / 90%)', borderRadius: 24, boxShadow: '0 24px 70px rgb(24 35 31 / 24%)' }}
        >
          <SheetHeader className="sr-only">
            <SheetTitle>Menu principal</SheetTitle>
            <SheetDescription>Navegue pelas áreas da clínica.</SheetDescription>
          </SheetHeader>
          <NavigationPanelContent mobile onNavigate={() => setMobileNavOpen(false)} />
        </SheetContent>
      </Sheet>
    </div>
  );
}
