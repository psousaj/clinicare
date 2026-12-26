import { useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { BadgeCheck, Building2, FileText, History, MessageCircle, PenLine, QrCode, Settings2, Smartphone, Stamp, UserRound, UsersRound } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { z } from 'zod';
import { QueryError } from '@/components/QueryState';
import { StatusBadge } from '@/components/StatusBadge';
import { AppearancePanel } from '@/components/AppearancePanel';
import { ClinicProfilePanel } from '@/components/ClinicProfilePanel';
import { ClinicSiteShortcut } from '@/components/clinic-site/ClinicSiteShortcut';
import { Field } from '@/components/Field';
import { IdentityImages } from '@/components/IdentityImages';
import { PixSettingsPanel } from '@/components/pix/PixSettingsPanel';
import { MessageTemplatesPanel } from '@/components/whatsapp/MessageTemplatesPanel';
import { WhatsAppConnectionPanel } from '@/components/whatsapp/WhatsAppConnectionPanel';
import { Button } from '@/components/ui/button';
import { SignaturePadField, type SignaturePadHandle } from '@/components/signing/SignaturePadField';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { TeamPanel } from '@/components/team/TeamPanel';
import { useEntitlements } from '@/lib/entitlements';
import { usePermissions } from '@/lib/permissions';
import { defaultSignatureQuery, professionalProfileQuery, sessionQuery, useChangeAccountEmail, useChangeAccountPassword, useSaveDefaultSignature, useSaveProfessionalProfile, useUpdateAccount } from '@/lib/queries';

const settingsTabs = ['account', 'clinic', 'identity', 'signature', 'team', 'pix', 'messages', 'whatsapp'] as const;
type SettingsTab = (typeof settingsTabs)[number];

export const Route = createFileRoute('/_app/configuracoes')({
  staticData: { access: 'member' },
  validateSearch: z.object({
    tab: z.enum(settingsTabs).optional().catch(undefined),
    emailChange: z.enum(['done']).optional().catch(undefined),
    error: z.string().optional().catch(undefined),
  }),
  component: Settings,
});

const emailChangeErrors: Record<string, string> = {
  TOKEN_EXPIRED: 'O link de confirmação expirou. Peça um novo em “E-mail de acesso”.',
  INVALID_TOKEN: 'Este link de confirmação não é válido ou já foi usado. Peça um novo em “E-mail de acesso”.',
};

type EmailChangeNotice = { kind: 'success' | 'error'; message: string };

const COUNCILS = ['CRM', 'CRO', 'CREFITO', 'CRF', 'COREN', 'CRBM', 'CRBio', 'OUTRO'] as const;
const STATES = ['AC', 'AL', 'AP', 'AM', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA', 'MT', 'MS', 'MG', 'PA', 'PB', 'PR', 'PE', 'PI', 'RJ', 'RN', 'RS', 'RO', 'RR', 'SC', 'SP', 'SE', 'TO'] as const;

// Configurações da clínica: identidade profissional do usuário logado.
// O registro aqui é o carimbo que a materialização grava nos contratos
// (placeholders professional.*) — sem ele, a geração do DOCX falha.
function Settings() {
  const { tab, emailChange, error: emailChangeError } = Route.useSearch();
  const navigate = Route.useNavigate();
  const queryClient = useQueryClient();
  const [emailChangeNotice] = useState<EmailChangeNotice | null>(() => {
    if (emailChangeError) return { kind: 'error', message: emailChangeErrors[emailChangeError] ?? 'Não foi possível confirmar o novo e-mail. Tente novamente.' };
    if (emailChange === 'done') return { kind: 'success', message: 'E-mail de acesso alterado. Use o novo endereço no próximo login.' };
    return null;
  });
  const { can } = usePermissions();
  // Registro no conselho e assinatura padrão só existem para quem atende (a API recusa a recepção).
  const hasIdentity = can('professional.self'), canManageClinic = can('clinic.manage');
  const hasSignatures = useEntitlements().has('contracts.patient_signatures');
  const canSign = hasIdentity && hasSignatures;
  const profile = useQuery({ ...professionalProfileQuery, enabled: hasIdentity });
  const session = useQuery(sessionQuery);
  const defaultSignature = useQuery({ ...defaultSignatureQuery, enabled: canSign });
  const saveDefaultSignature = useSaveDefaultSignature();
  const signaturePad = useRef<SignaturePadHandle>(null);
  const [signaturePng, setSignaturePng] = useState<string | null>(null);
  const save = useSaveProfessionalProfile();
  const [council, setCouncil] = useState('');
  const [number, setNumber] = useState('');
  const [state, setState] = useState('');

  useEffect(() => {
    if (!emailChange && !emailChangeError) return;
    void queryClient.invalidateQueries({ queryKey: ['account'] });
    void queryClient.invalidateQueries({ queryKey: sessionQuery.queryKey });
    void navigate({ search: { tab: 'account' }, replace: true });
  }, [emailChange, emailChangeError, navigate, queryClient]);

  useEffect(() => {
    if (!profile.data) return;
    setCouncil(profile.data.registrationType ?? '');
    setNumber(profile.data.registrationNumber ?? '');
    setState(profile.data.registrationState ?? '');
  }, [profile.data]);

  useEffect(() => {
    if (defaultSignature.data) setSignaturePng(defaultSignature.data.signaturePng);
  }, [defaultSignature.data]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await save.mutateAsync({ registrationType: council, registrationNumber: number.trim(), registrationState: state || null });
  }

  const stampLine = council && number.trim() ? `${council} ${number.trim()}${state ? `/${state}` : ''}` : null;
  const visibleTabs: Record<SettingsTab, boolean> = { account: true, clinic: canManageClinic, identity: hasIdentity, signature: canSign, team: canManageClinic, pix: canManageClinic, messages: canManageClinic, whatsapp: canManageClinic };
  const defaultTab: SettingsTab = hasIdentity ? 'identity' : 'account';
  const activeTab = tab && visibleTabs[tab] ? tab : defaultTab;
  // No celular a lista de abas rola na horizontal: a ativa precisa estar à vista ao abrir por link.
  const tabsList = useRef<HTMLDivElement>(null);
  useEffect(() => {
    tabsList.current?.querySelector('[data-state=active]')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [activeTab, canSign]);

  return (
    <Tabs value={activeTab} onValueChange={(value) => { void navigate({ search: { tab: value as SettingsTab } }); }} className="items-stretch">
      <TabsList ref={tabsList} aria-label="Seções de configurações">
        <TabsTrigger value="account"><Settings2 aria-hidden="true" /> {canManageClinic ? 'Clínica e conta' : 'Minha conta'}</TabsTrigger>
        {canManageClinic && <TabsTrigger value="clinic"><Building2 aria-hidden="true" /> Dados da clínica</TabsTrigger>}
        {hasIdentity && <TabsTrigger value="identity"><UserRound aria-hidden="true" /> Identidade profissional</TabsTrigger>}
        {canSign && <TabsTrigger value="signature"><PenLine aria-hidden="true" /> Assinatura</TabsTrigger>}
        {canManageClinic && <TabsTrigger value="team"><UsersRound aria-hidden="true" /> Equipe</TabsTrigger>}
        {canManageClinic && <TabsTrigger value="pix"><QrCode aria-hidden="true" /> Pix</TabsTrigger>}
        {canManageClinic && <TabsTrigger value="messages"><MessageCircle aria-hidden="true" /> Mensagens</TabsTrigger>}
        {canManageClinic && <TabsTrigger value="whatsapp"><Smartphone aria-hidden="true" /> WhatsApp</TabsTrigger>}
      </TabsList>

      <TabsContent value="account">
        <div className="grid gap-4">
          <IdentityImages />
          <AppearancePanel />
          <ClinicAccountPanel emailChangeNotice={emailChangeNotice} />
        </div>
      </TabsContent>

      {canSign && <TabsContent value="signature">
      <section className="panel grid gap-4" aria-label="Assinatura padrão">
        <div className="panel-header">
          <div><div className="section-kicker">ASSINATURA PADRÃO</div><h2>Desenhe uma vez</h2></div>
          <StatusBadge tone={signaturePng ? 'success' : 'warning'}>{signaturePng ? 'Salva' : 'Não configurada'}</StatusBadge>
        </div>
        <p className="section-note m-0">Sua assinatura fica salva nesta conta e aparece pronta nos próximos documentos. Você ainda pode desenhar outra durante qualquer assinatura.</p>
        <SignaturePadField ref={signaturePad} initialImage={signaturePng} onStroke={setSignaturePng} onClear={() => setSignaturePng(null)} label="Área para desenhar sua assinatura padrão" />
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="ghost" onClick={() => { signaturePad.current?.clear(); setSignaturePng(null); }}>Limpar</Button>
          <Button type="button" disabled={saveDefaultSignature.isPending || defaultSignature.isLoading} onClick={() => saveDefaultSignature.mutate(signaturePng)}>
            {saveDefaultSignature.isPending ? 'Salvando…' : 'Salvar assinatura padrão'}
          </Button>
        </div>
      </section>
      </TabsContent>}

      {canManageClinic && <TabsContent value="clinic"><div className="grid gap-4"><ClinicProfilePanel /><ClinicSiteShortcut /></div></TabsContent>}
      {canManageClinic && <TabsContent value="team"><TeamPanel /></TabsContent>}
      {canManageClinic && <TabsContent value="pix"><PixSettingsPanel /></TabsContent>}
      {canManageClinic && <TabsContent value="messages"><MessageTemplatesPanel /></TabsContent>}
      {canManageClinic && <TabsContent value="whatsapp"><WhatsAppConnectionPanel /></TabsContent>}

      {hasIdentity && <TabsContent value="identity">
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
      <section className="panel grid gap-4">
        <div className="panel-header">
          <div>
            <div className="section-kicker">IDENTIDADE PROFISSIONAL</div>
            <h2>Registro no conselho</h2>
          </div>
          {profile.data ? <StatusBadge tone="success">Ativo</StatusBadge> : <StatusBadge tone="warning">Sem registro</StatusBadge>}
        </div>
        <p className="section-note m-0">
          Este registro carimba os contratos gerados para os pacientes. Sem um profissional habilitado,
          a geração do documento falha e o acompanhamento fica parado em “Gerando documento”.
        </p>
        <QueryError query={profile} />
        {profile.isSuccess && (
          <form className="grid gap-4" onSubmit={(event) => submit(event).catch(() => undefined)}>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Conselho">
                <NativeSelect aria-label="Conselho" required value={council} onChange={(event) => setCouncil(event.target.value)}>
                  <NativeSelectOption value="">Selecione…</NativeSelectOption>
                  {COUNCILS.map((option) => <NativeSelectOption key={option} value={option}>{option}</NativeSelectOption>)}
                </NativeSelect>
              </Field>
              <Field label="Número do registro" name="registrationNumber" required value={number} onChange={(event) => setNumber(event.target.value)} placeholder="Ex.: 123456" />
            </div>
            <div className="grid gap-4 sm:max-w-[calc(50%-8px)]">
              <Field label="UF (opcional)">
                <NativeSelect aria-label="UF" value={state} onChange={(event) => setState(event.target.value)}>
                  <NativeSelectOption value="">Sem UF</NativeSelectOption>
                  {STATES.map((option) => <NativeSelectOption key={option} value={option}>{option}</NativeSelectOption>)}
                </NativeSelect>
              </Field>
            </div>
            <div>
              <Button type="submit" disabled={save.isPending} className="transition-transform duration-150 ease-out active:scale-[0.97]">
                {save.isPending ? 'Salvando…' : 'Salvar registro'}
              </Button>
            </div>
          </form>
        )}
        <div className="grid gap-2">
          <span className="section-kicker">ONDE ESTE REGISTRO APARECE</span>
          <ul className="m-0 grid list-none gap-1 p-0 text-xs text-muted-foreground">
            <li className="flex items-center gap-2"><FileText className="size-3.5" /> Contratos materializados · campos professional.name e professional.registration</li>
            <li className="flex items-center gap-2"><History className="size-3.5" /> Histórico de assinaturas · representante da clínica</li>
            <li className="flex items-center gap-2"><BadgeCheck className="size-3.5" /> Geração do documento · bloqueada enquanto não houver profissional habilitado</li>
          </ul>
        </div>
      </section>
      <aside className="panel grid gap-2 lg:sticky lg:top-4" aria-label="Prévia do carimbo">
        <div className="panel-header"><div><div className="section-kicker">PRÉVIA</div><h2>Seu carimbo</h2></div></div>
        {stampLine ? (
          <div className="stamp-preview paper" role="status" key="filled">
            <Stamp className="size-4" aria-hidden="true" />
            <strong>{session.data?.user.name ?? 'Profissional'}</strong>
            <span>{stampLine}</span>
          </div>
        ) : (
          <p className="stamp-preview is-empty" role="status" key="empty">Preencha o conselho e o número para ver o carimbo.</p>
        )}
        <p className="m-0 text-xs text-muted-foreground">É assim que sua identificação sai impressa no contrato do paciente.</p>
      </aside>
      </div>
      </TabsContent>}
    </Tabs>
  );
}

// Conta da pessoa logada (nome e credenciais) e, para quem gerencia, o nome da clínica.
function ClinicAccountPanel({ emailChangeNotice }: { emailChangeNotice: EmailChangeNotice | null }) {
  const { account, can } = usePermissions();
  const canManageClinic = can('clinic.manage');
  const save = useUpdateAccount();
  const changeEmail = useChangeAccountEmail();
  const changePassword = useChangeAccountPassword();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [clinicName, setClinicName] = useState('');
  const [adminName, setAdminName] = useState('');
  const [email, setEmail] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  useEffect(() => {
    if (!account.data) return;
    setClinicName(account.data.tenant.name ?? '');
    setAdminName(account.data.user.name ?? '');
    setEmail(account.data.user.email ?? '');
  }, [account.data]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await save.mutateAsync({ name: adminName.trim(), ...(canManageClinic && { clinicName: clinicName.trim() }) });
  }

  async function submitEmail(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await changeEmail.mutateAsync(email.trim());
  }

  async function submitPassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (newPassword !== confirmPassword) return;
    await changePassword.mutateAsync({ currentPassword, newPassword });
    queryClient.clear();
    await navigate({ to: '/login' });
  }

  return (
    <section className="panel grid gap-4" aria-label={canManageClinic ? 'Clínica e conta' : 'Minha conta'}>
      <div className="panel-header">
        <div>
          <div className="section-kicker">{canManageClinic ? 'CLÍNICA E CONTA' : 'MINHA CONTA'}</div>
          <h2>{canManageClinic ? 'Nome da clínica e do responsável' : 'Seu nome'}</h2>
        </div>
      </div>
      <p className="section-note m-0">
        {canManageClinic ? 'Estes nomes aparecem no topo do painel, nos contratos e no carimbo profissional.' : 'É como a equipe vê você no painel e na agenda. O nome da clínica é alterado por um administrador.'}
      </p>
      <QueryError query={account} />
      {emailChangeNotice && (
        <p role={emailChangeNotice.kind === 'error' ? 'alert' : 'status'} className={`m-0 text-sm ${emailChangeNotice.kind === 'error' ? 'text-destructive' : ''}`}>{emailChangeNotice.message}</p>
      )}      {account.isSuccess && (
        <form className="grid gap-4" onSubmit={(event) => submit(event).catch(() => undefined)}>
          <div className="grid gap-4 sm:grid-cols-2">
            {canManageClinic && <Field label="Nome da clínica" name="clinicName" required minLength={2} value={clinicName} onChange={(event) => setClinicName(event.target.value)} placeholder="Ex.: Espaço Vida" />}
            <Field label={canManageClinic ? 'Nome do responsável' : 'Seu nome'} name="adminName" required minLength={2} value={adminName} onChange={(event) => setAdminName(event.target.value)} placeholder="Ex.: Dra. Ana Souza" />
          </div>
          <div>
            <Button type="submit" disabled={save.isPending} className="transition-transform duration-150 ease-out active:scale-[0.97]">
              {save.isPending ? 'Salvando…' : canManageClinic ? 'Salvar nomes' : 'Salvar nome'}
            </Button>
          </div>
        </form>
      )}
      {account.isSuccess && (
        <>
          <form className="grid gap-3 border-t pt-4" onSubmit={(event) => submitEmail(event).catch(() => undefined)}>
            <div>
              <h3 className="m-0 text-sm font-semibold">E-mail de acesso</h3>
              <p className="section-note m-0 mt-1">Enviaremos um link ao novo endereço. O e-mail de acesso só muda após a confirmação.</p>
            </div>
            <Field label="E-mail" name="accountEmail" type="email" required value={email} onChange={(event) => setEmail(event.target.value)} autoComplete="email" />
            <div><Button type="submit" variant="secondary" disabled={changeEmail.isPending}>{changeEmail.isPending ? 'Enviando…' : 'Enviar confirmação'}</Button></div>
          </form>
          <form className="grid gap-3 border-t pt-4" onSubmit={(event) => submitPassword(event).catch(() => undefined)}>
            <div>
              <h3 className="m-0 text-sm font-semibold">Alterar senha</h3>
              <p className="section-note m-0 mt-1">Por segurança, informe a senha atual. A alteração encerra todas as sessões e exigirá novo login.</p>
            </div>
            <Field label="Senha atual" name="currentPassword" type="password" required value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} autoComplete="current-password" />
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Nova senha" name="newPassword" type="password" required minLength={8} value={newPassword} onChange={(event) => setNewPassword(event.target.value)} autoComplete="new-password" />
              <Field label="Confirmar nova senha" name="confirmPassword" type="password" required minLength={8} value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} autoComplete="new-password" />
            </div>
            {confirmPassword && newPassword !== confirmPassword && <p role="alert" className="m-0 text-sm text-destructive">As senhas não conferem.</p>}
            <div><Button type="submit" variant="secondary" disabled={changePassword.isPending || newPassword !== confirmPassword}>{changePassword.isPending ? 'Atualizando…' : 'Alterar senha'}</Button></div>
          </form>
        </>
      )}
    </section>
  );
}
