// Painel do dia: cada pendência como uma frase com o caminho já filtrado, e a agenda separada em antes, agora e depois.
import { linkOptions } from '@tanstack/react-router';
import { spokenDate } from '@/lib/civilDate';
import { currency } from '@/lib/format';
import type { Dashboard } from '@/lib/schemas';
import { RECOVERY_TYPES } from '@/lib/schemas';

type Todo = Dashboard['todo'][number];
export type Appointment = NonNullable<Dashboard['agenda']>[number];

const radarList = (value: string | undefined) => RECOVERY_TYPES.find((type) => type === value);
const dayMonth = (date: string) => new Intl.DateTimeFormat('pt-BR', { day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`));

/** Depois do número: "3" + "horários de amanhã para confirmar". `null` para um tipo que esta versão não conhece. */
export function describeTodo({ type, count, target, date, isTomorrow, amountCents }: Todo, { clinical = true } = {}) {
  const one = count === 1;
  switch (type) {
    case 'appointment_confirmations': return {
      title: `${one ? 'horário' : 'horários'} de ${isTomorrow || !date ? 'amanhã' : `${spokenDate(date)},`} para confirmar`, detail: 'Mande o link pelo WhatsApp e veja quem já respondeu.', action: 'Confirmar horários',
      link: linkOptions({ to: '/agenda', search: { aba: 'confirmar' } }),
    };
    case 'radar_no_show_risk': return {
      title: `${one ? 'paciente' : 'pacientes'} do próximo dia de agenda sem confirmação`, detail: 'Um lembrete pelo WhatsApp evita a falta.', action: 'Lembrar pacientes',
      link: linkOptions({ to: '/radar', search: { lista: 'no_show_risk' } }),
    };
    case 'site_opportunities': return {
      title: one ? 'pessoa pediu contato pelo site' : 'pessoas pediram contato pelo site', detail: 'Ainda estão em Novo, esperando resposta.', action: 'Responder agora',
      link: linkOptions({ to: '/oportunidades', search: { etapa: 'new', origem: 'site' } }),
    };
    case 'overdue_appointments': return {
      title: one ? 'agendamento passou sem registro' : 'agendamentos passaram sem registro',
      detail: `${clinical ? 'Diga se aconteceu ou se a pessoa faltou.' : 'Registre as faltas. Quem atende confirma o que aconteceu.'}${target.from && !one ? ` O mais antigo é de ${dayMonth(target.from)}.` : ''}`,
      action: 'Registrar o que houve', link: linkOptions({ to: '/agenda', search: { vencidos: target.from } }),
    };
    case 'representative_signatures': return {
      title: one ? 'contrato espera a sua assinatura' : 'contratos esperam a sua assinatura', detail: 'Você assina pela clínica.', action: 'Assinar contratos',
      link: linkOptions({ to: '/documentos' }),
    };
    case 'expenses_due': return {
      title: one ? 'conta vence hoje ou já venceu' : 'contas vencem hoje ou já venceram', detail: 'Marque como paga o que já saiu.', action: 'Ver contas',
      link: linkOptions({ to: '/financeiro', search: { tab: 'expenses', scope: 'open' } }),
    };
    case 'overdue_installments': return {
      title: one ? 'parcela atrasada' : 'parcelas atrasadas', detail: `Passou da data combinada com o paciente.${amountCents ? ` ${one ? 'Falta' : 'Faltam'} ${currency(amountCents)}.` : ''}`, action: 'Ver quem está em atraso',
      link: linkOptions({ to: '/financeiro', search: { tab: 'receivables', due: 'overdue' } }),
    };
    case 'radar_open_balance': return {
      title: one ? 'saldo em aberto para cobrar' : 'saldos em aberto para cobrar', detail: 'Sessão feita, pagamento pendente.', action: 'Cobrar',
      link: linkOptions({ to: '/radar', search: { lista: radarList(target.list) } }),
    };
    case 'radar_stale_quote': return {
      title: one ? 'orçamento parado há 3 dias ou mais' : 'orçamentos parados há 3 dias ou mais', detail: 'Uma mensagem retoma a conversa.', action: 'Retomar conversas',
      link: linkOptions({ to: '/radar', search: { lista: radarList(target.list) } }),
    };
    case 'radar_overdue_return': return {
      title: one ? 'retorno vencido sem horário marcado' : 'retornos vencidos sem horário marcado', detail: 'Chame para marcar a próxima visita.', action: 'Chamar pacientes',
      link: linkOptions({ to: '/radar', search: { lista: radarList(target.list) } }),
    };
    case 'accepted_quotes': return {
      title: one ? 'orçamento aceito' : 'orçamentos aceitos', detail: 'O paciente já disse sim. Abra o acompanhamento.', action: 'Abrir acompanhamento',
      link: linkOptions({ to: '/oportunidades', search: { etapa: 'won' } }),
    };
    default: return null;
  }
}

const sources: Record<string, string> = {
  agenda: 'a agenda de hoje', payments: 'os valores de hoje', overdue_appointments: 'os agendamentos sem registro', appointment_confirmations: 'as confirmações',
  radar: 'o radar', site_opportunities: 'os pedidos do site', representative_signatures: 'as assinaturas', expenses_due: 'as contas a pagar', overdue_installments: 'as parcelas atrasadas', accepted_quotes: 'os orçamentos aceitos',
};
/** O que falhou, como se fala. Uma fonte nova da API não pode virar silêncio. */
export const unavailableText = (unavailable: readonly string[]) => new Intl.ListFormat('pt-BR').format([...new Set(unavailable.map((source) => sources[source] ?? 'outros avisos'))]);

const isOpen = ({ status }: Appointment) => status === 'planned' || status === 'rescheduled';

/** Antes, agora e depois. `next` são os do primeiro horário que ainda vai começar, que pode ser de mais de uma pessoa. */
export function splitAgenda(agenda: readonly Appointment[], now: Date) {
  const time = now.getTime();
  const current = agenda.filter((item) => isOpen(item) && Date.parse(item.startsAt) <= time && time < Date.parse(item.endsAt));
  const nextStart = Math.min(...agenda.filter((item) => isOpen(item) && Date.parse(item.startsAt) > time).map((item) => Date.parse(item.startsAt)));
  const next = agenda.filter((item) => isOpen(item) && Date.parse(item.startsAt) === nextStart);
  const past = agenda.filter((item) => Date.parse(item.endsAt) <= time);
  return { current, next, past, remaining: agenda.filter((item) => !past.includes(item)) };
}

/** `em 25 min`, `em 2 h`, `em 1 h 30`. */
export function untilText(startsAt: string, now: Date) {
  const minutes = Math.max(1, Math.ceil((Date.parse(startsAt) - now.getTime()) / 60_000));
  if (minutes < 60) return `em ${minutes} min`;
  return `em ${Math.floor(minutes / 60)} h${minutes % 60 ? ` ${String(minutes % 60).padStart(2, '0')}` : ''}`;
}

/** Situação em uma palavra ou duas. A resposta do paciente só interessa a quem ainda vai ser atendido. */
export function appointmentNote(item: Appointment, now: Date, asksConfirmation: boolean) {
  if (item.status === 'confirmed') return { text: 'Atendido', tone: 'done' } as const;
  if (item.status === 'no_show') return { text: 'Faltou', tone: 'off' } as const;
  if (item.status === 'cancelled') return { text: 'Cancelado', tone: 'off' } as const;
  if (Date.parse(item.endsAt) <= now.getTime()) return { text: 'Sem registro', tone: 'warn' } as const;
  const moved = item.status === 'rescheduled' ? 'Remarcado' : '';
  if (item.patientConfirmedAt) return { text: moved ? 'Remarcado, confirmou presença' : 'Confirmou presença', tone: 'sure' } as const;
  return { text: asksConfirmation ? moved ? 'Remarcado, não confirmou' : 'Não confirmou' : moved || 'Agendado', tone: 'plain' } as const;
}
