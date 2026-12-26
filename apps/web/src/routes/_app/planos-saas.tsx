import { createFileRoute } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { Check, Clock } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { saasPlansQuery, saasSubscriptionQuery, useRequestSaasPlan, useWithdrawSaasPlanRequest } from '@/lib/queries';

export const Route = createFileRoute('/_app/planos-saas')({
  staticData: { access: 'clinic.manage' },
  component: () => <SaasPlansPage />,
});

type PlanId = 'free' | 'standard' | 'pro';
const planNames = { free: 'Free', standard: 'Standard', pro: 'Pró' } as const;
const planOrder: PlanId[] = ['free', 'standard', 'pro'];
const planSummaries: Record<PlanId, string> = {
  free: 'Organize a base da clínica com atendimentos avulsos.',
  standard: 'Venda tratamentos, gere contratos e acompanhe cada paciente.',
  pro: 'Para clínicas que fazem eventos e querem mais relacionamento.',
};
const capabilityNames: Record<string, string> = {
  'dashboard.upcoming_sessions': 'Próximas sessões',
  'dashboard.recent_patients': 'Pacientes recentes',
  'patients.crud': 'Cadastro, busca e histórico de pacientes',
  'attendances.single_sessions': 'Atendimentos avulsos',
  'appointments.single_sessions': 'Agenda de atendimentos avulsos',
  'catalog.single_procedures': 'Procedimentos avulsos',
  'anamnesis.in_clinic': 'Anamnese preenchida na clínica',
  'finance.single_session_payments': 'Pagamentos de atendimentos avulsos',
  'contracts.docx_import': 'Importação de modelos DOCX',
  'documents.historical_read': 'Consulta de documentos históricos autorizados',
  'settings.clinic_account': 'Configurações da clínica e da conta',
  'dashboard.document_tasks': 'Pendências de documentos',
  'patient.session_photos': 'Fotos dos atendimentos',
  'patient.custom_fields': 'Campos personalizados',
  followups: 'Acompanhamentos de tratamentos',
  'appointments.followup_sessions': 'Agenda de sessões de acompanhamentos',
  'catalog.combos': 'Combos',
  'catalog.clinical_plans': 'Planos clínicos',
  'anamnesis.public_links': 'Anamnese por link',
  'contracts.editor': 'Editor visual de contratos',
  'contracts.generation': 'Geração de contratos com dados do paciente',
  'contracts.patient_signatures': 'Assinaturas eletrônicas pelo app',
  'finance.followups': 'Financeiro consolidado de acompanhamentos',
  events: 'Procedimentos do evento e inscrições',
  'patient.relationship_indicators': 'Indicadores de relacionamento por paciente',
  'signatures.govbr': 'Assinaturas externas GOV.BR',
  'team.members': 'Equipe com acessos separados',
  'finance.pix_charge': 'Cobrança por Pix com QR e copia e cola',
  'finance.reports': 'Financeiro completo: visão do mês, despesas e repasse por profissional',
  'clinical.application_map': 'Mapa de aplicações no rosto e no corpo, com produto e quantidade',
  'clinic.website': 'Site da clínica, com fotos, procedimentos, WhatsApp e formulário de interesse',
  'crm.pipeline': 'Quadro de oportunidades, do primeiro contato ao fechamento',
  'crm.recovery': 'Radar de recuperação: quem chamar para não perder horário, orçamento, retorno ou pagamento',
  'appointments.patient_confirmation': 'Confirmação de presença pelo paciente e mensagens da clínica',
  'finance.installments': 'Parcelas com vencimento: a vencer e atrasadas',
  'patient.attachments': 'Anexos e exames na ficha do paciente',
  'patient.clinical_notes': 'Evolução clínica, problemas e alergias no prontuário',
  'sales.quotes': 'Orçamento com link para o paciente aceitar',
  'whatsapp.automation': 'Confirmação de presença e contrato para assinar enviados pelo WhatsApp da clínica',
};

const formatPrice = (plan: { id: PlanId; priceCents: number | null; billingInterval: 'month' | 'year' | null }) => {
  if (plan.id === 'free') return 'Grátis';
  if (plan.priceCents === null) return 'Preço a definir';
  const amount = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(plan.priceCents / 100);
  return `${amount} / ${plan.billingInterval === 'year' ? 'ano' : 'mês'}`;
};

export function SaasPlansPage() {
  const plans = useQuery(saasPlansQuery);
  const subscription = useQuery(saasSubscriptionQuery);
  const request = useRequestSaasPlan();
  const withdraw = useWithdrawSaasPlanRequest();
  if (plans.isPending || subscription.isPending) return <p role="status">Carregando planos…</p>;
  if (plans.isError || subscription.data === undefined) return <p role="alert">Não foi possível carregar os planos.</p>;

  const { effectivePlan, subscription: current, pendingRequest } = subscription.data;
  const hasPaidLink = !!current && current.status !== 'inactive';
  const busy = request.isPending || withdraw.isPending;
  const sorted = [...plans.data].sort((a, b) => planOrder.indexOf(a.id) - planOrder.indexOf(b.id));
  const situation = !current ? 'Sem assinatura paga'
    : current.status === 'active' ? 'Ativa'
      : current.status === 'paused' ? 'Pausada · acesso Free' : 'Cancelada · acesso Free';

  return (
    <div className="grid gap-5">
      <section className="rounded-[14px] border border-border bg-card p-5 shadow-xs sm:p-6" aria-label="Sua assinatura">
        <div className="section-kicker">SUA ASSINATURA</div>
        <h2 className="m-0 text-xl font-semibold">Planos da Clínicare</h2>
        <dl className="m-0 mt-4 grid gap-3 sm:grid-cols-2">
          <div className="rounded-xl bg-muted/40 p-4">
            <dt className="text-xs font-medium text-muted-foreground">Plano efetivo da clínica:</dt>
            <dd className="m-0 mt-1 text-lg font-semibold">{planNames[effectivePlan]}</dd>
          </div>
          <div className="rounded-xl bg-muted/40 p-4">
            <dt className="text-xs font-medium text-muted-foreground">Situação comercial</dt>
            <dd className="m-0 mt-1 text-lg font-semibold">{situation}</dd>
          </div>
        </dl>
        {pendingRequest
          ? <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-warning-border bg-warning-soft p-4 text-sm text-warning-ink" role="status">
              <span className="flex min-w-0 items-center gap-2"><Clock className="shrink-0" size={16} />
                {pendingRequest.requestedPlanId === 'free' ? 'Você pediu para voltar ao Free.' : `Você solicitou o plano ${planNames[pendingRequest.requestedPlanId]}.`} A equipe Clínicare vai analisar; até lá seu acesso não muda.
              </span>
              <Button variant="outline" size="sm" disabled={busy} onClick={() => withdraw.mutate(undefined)}>Retirar solicitação</Button>
            </div>
          : <p className="m-0 mt-4 text-sm text-muted-foreground">Solicitar um plano não altera o acesso na hora: a equipe Clínicare confirma a mudança com você antes de ativar.</p>}
      </section>

      <section className="grid items-start gap-4 lg:grid-cols-3" aria-label="Comparação de planos">
        {sorted.map((plan) => {
          const lower = sorted.filter((other) => planOrder.indexOf(other.id) < planOrder.indexOf(plan.id));
          const inherited = new Set(lower.flatMap((other) => other.capabilities));
          const added = plan.capabilities.filter((capability) => !inherited.has(capability));
          const previous = lower.at(-1);
          const isEffective = plan.id === effectivePlan;
          const isActivePaid = current?.status === 'active' && current.planId === plan.id;
          const requested = pendingRequest?.requestedPlanId === plan.id;
          const canRequest = plan.id === 'free' ? hasPaidLink : !isActivePaid;
          const actionLabel = plan.id === 'free' ? 'Voltar ao Free'
            : current?.status === 'paused' && current.planId === plan.id ? `Reativar ${plan.name}` : `Solicitar ${plan.name}`;
          return (
            <article key={plan.id} className={`flex min-w-0 flex-col rounded-[14px] border bg-card p-5 shadow-xs sm:p-6 ${isEffective ? 'border-primary ring-1 ring-primary' : 'border-border'}`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="m-0 text-lg font-semibold">{plan.name}</h3>
                {isEffective
                  ? <span className="rounded-full bg-primary/10 px-2.5 py-0.5 text-xs font-semibold text-primary" aria-current="true">Plano efetivo</span>
                  : plan.id === 'standard' && <span className="rounded-full bg-muted px-2.5 py-0.5 text-xs font-semibold text-muted-foreground">Recomendado</span>}
              </div>
              <p className="m-0 mt-3 text-2xl font-semibold tracking-tight">{formatPrice(plan)}</p>
              <p className="m-0 mt-1 text-sm text-muted-foreground">{planSummaries[plan.id]}</p>
              {previous && <p className="m-0 mt-5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Tudo do {previous.name}, mais:</p>}
              <ul className={`m-0 grid list-none gap-2.5 p-0 text-sm ${previous ? 'mt-3' : 'mt-5'}`}>
                {added.map((capability) => (
                  <li key={capability} className="flex items-start gap-2"><Check className="mt-0.5 shrink-0 text-primary" size={15} />{capabilityNames[capability] ?? capability}</li>
                ))}
              </ul>
              {(requested || canRequest) && <div className="mt-6 pt-1">
                {requested
                  ? <Button className="w-full" variant="outline" disabled>Solicitação enviada</Button>
                  : <Button
                      className="w-full"
                      variant={plan.id === 'free' ? 'outline' : 'default'}
                      disabled={busy || !!pendingRequest}
                      onClick={() => {
                        if (plan.id === 'free' && !window.confirm('Pedir para voltar ao Free? As funções pagas ficam congeladas quando a mudança for confirmada; o histórico é preservado.')) return;
                        request.mutate(plan.id);
                      }}
                    >{actionLabel}</Button>}
              </div>}
            </article>
          );
        })}
      </section>
    </div>
  );
}
