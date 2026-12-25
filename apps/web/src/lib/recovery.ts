// Radar de recuperação: por que cada pessoa está na lista, em linguagem de balcão, e a mensagem pronta para ela.
import { fillMessageTemplate } from '@clinicare/config/whatsapp';
import { spokenDate } from '@/lib/civilDate';
import { civil, clinicToday, count, daysBetween } from '@/lib/finance';
import { currency } from '@/lib/format';
import type { Recovery, RecoveryItem, RecoveryType } from '@/lib/schemas';
import { firstName, messageAmount } from '@/lib/whatsapp';

export const RECENT_CONTACTS = 'chamados';
export type RadarView = RecoveryType | typeof RECENT_CONTACTS;

export const radarViews: Record<RadarView, { label: string; about: string }> = {
  no_show_risk: { label: 'Risco de falta', about: 'Horários do próximo dia de agenda que o paciente ainda não confirmou. Quem já faltou vem primeiro.' },
  overdue_installment: { label: 'Parcela atrasada', about: 'Passou da data combinada e ainda falta pagar. O vencimento mais antigo vem primeiro.' },
  open_balance: { label: 'Saldo em aberto', about: 'Quem já fez sessão e ainda tem valor a pagar sem data combinada, do maior para o menor.' },
  stale_quote: { label: 'Orçamento parado', about: 'Oportunidades na etapa Orçamento sem movimento há 3 dias ou mais.' },
  overdue_return: { label: 'Retorno vencido', about: 'Passou do prazo de voltar e não tem horário marcado.' },
  chamados: { label: 'Chamados recentes', about: 'Quem a equipe chamou nos últimos 30 dias e já saiu das listas: marcou, pagou ou confirmou. Diga o que deu certo.' },
};

const ago = (date: string, today: string) => { const days = daysBetween(date, today); return days <= 0 ? 'hoje' : days === 1 ? 'há 1 dia' : `há ${days} dias`; };
const names = (list: readonly string[] = []) => new Intl.ListFormat('pt-BR').format(list);

/** Por que a pessoa está nesta lista. */
export function recoveryReason(item: RecoveryItem, day?: Recovery['lists'][number]['confirmationDay'], today = clinicToday()) {
  if (item.contactId) {
    if (item.type === 'no_show_risk') return `Contato sobre o horário de ${civil(item.referenceDate)}, que não estava confirmado.`;
    if (item.type === 'stale_quote') return `Contato sobre o orçamento${item.procedureName ? ` de ${item.procedureName}` : ''}, parado desde ${civil(item.referenceDate)}.`;
    if (item.type === 'overdue_return') return `Contato para o retorno de ${item.procedureName}. A última sessão tinha sido em ${civil(item.referenceDate)}.`;
    if (item.type === 'overdue_installment') return `Contato sobre a parcela de ${item.offerName} que venceu em ${civil(item.referenceDate)}.`;
    return `Contato sobre o saldo de ${item.offerName}. A última sessão tinha sido em ${civil(item.referenceDate)}.`;
  }
  if (item.type === 'no_show_risk') {
    const when = day?.isTomorrow ? 'amanhã' : spokenDate(item.referenceDate), what = names(item.procedureNames);
    return `Tem horário ${when}, às ${item.message.time}${what && `, de ${what}`}, e ainda não confirmou.`;
  }
  if (item.type === 'stale_quote') return `Recebeu orçamento${item.procedureName ? ` de ${item.procedureName}` : ''} e a conversa parou ${ago(item.referenceDate, today)}.`;
  if (item.type === 'overdue_return') return `Fez ${item.procedureName} em ${civil(item.referenceDate)}.${item.dueOn ? ` O prazo de voltar venceu ${ago(item.dueOn, today)}.` : ''}`;
  if (item.type === 'overdue_installment') {
    const late = item.overdueInstallments ?? 1;
    return `Tem ${count(late, 'parcela atrasada', 'parcelas atrasadas')} de ${item.offerName}. ${late === 1 ? 'Venceu' : 'A mais antiga venceu'} em ${civil(item.referenceDate)}, ${ago(item.referenceDate, today)}.`;
  }
  return `Tem saldo em aberto em ${item.offerName}. Última sessão em ${civil(item.referenceDate)}.`;
}

export const missedBefore = (item: RecoveryItem) => !item.contactId && item.previousNoShows ? `Já faltou ${count(item.previousNoShows, 'vez', 'vezes')}.` : null;

/** Dia e hora de uma ação, como se fala. */
export function actionMoment(instant: string, now = new Date()) {
  const date = clinicToday(new Date(instant)), days = daysBetween(date, clinicToday(now));
  const time = new Date(instant).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  return days === 0 ? `hoje, às ${time}` : days === 1 ? `ontem, às ${time}` : `em ${civil(date)}`;
}

export function lastActionText({ action, valueCents, createdAt, actor }: NonNullable<RecoveryItem['lastAction']>, now = new Date()) {
  const what = action === 'contacted' ? 'Chamado' : action === 'recovered' ? `Recuperado${valueCents === null ? '' : `, ${currency(valueCents)},`}` : 'Dispensado';
  return `${what} ${actionMoment(createdAt, now)}${actor.name && `, por ${actor.name}`}`;
}

/** A mensagem do modelo da clínica com os dados do item. Linha sem valor (Pix, link) sai inteira. */
export const recoveryMessage = (template: string, item: RecoveryItem, clinicName: string, link?: string) => fillMessageTemplate(template, {
  paciente: firstName(item.person.name), clinica: clinicName, link,
  data: item.message.date && spokenDate(item.message.date), hora: item.message.time,
  valor: item.message.amountCents ? messageAmount(item.message.amountCents) : null,
});
