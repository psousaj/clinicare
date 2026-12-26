import { useQuery } from '@tanstack/react-query';
import { DEFAULT_MESSAGE_TEMPLATES, normalizeWhatsappPhone, type MessageTemplateKind } from '@clinicare/config/whatsapp';
import { useEntitlements } from '@/lib/entitlements';
import { formatPhone } from '@/lib/fieldKinds';
import { currency } from '@/lib/format';
import { messageTemplatesQuery } from '@/lib/queries';

/** Por que não dá para abrir o WhatsApp deste telefone, ou `null` se dá. */
export function phoneProblem(phone: string | null | undefined): string | null {
  if (!phone?.trim()) return 'Sem telefone no cadastro.';
  return normalizeWhatsappPhone(phone) ? null : 'O telefone do cadastro não serve para o WhatsApp. Confira o DDD e o número.';
}

/** Número conectado, que vem só em dígitos com o código do país. Contas antigas do Brasil não têm o nono dígito. */
export const connectedPhone = (digits: string) => /^55\d{10,11}$/.test(digits) ? formatPhone(digits.slice(2)) : `+${digits}`;

/** Onde fica cada texto em Configurações > Mensagens. */
export const messageAnchor = (kind: MessageTemplateKind) => `mensagem-${kind}`;

/** Como as mensagens chamam a pessoa. */
export const firstName = (fullName: string) => fullName.trim().split(/\s+/)[0] ?? '';
/** Valor para dentro da mensagem, com espaço comum no lugar do inseparável. */
export const messageAmount = (cents: number) => currency(cents).replaceAll('\u00a0', ' ');

/**
 * Texto da clínica para um tipo de mensagem. `undefined` enquanto carrega; se a leitura falhar vale o padrão, porque a
 * pessoa ainda revê a mensagem no WhatsApp antes de enviar.
 */
export function useMessageTemplate(kind: MessageTemplateKind): string | undefined {
  const templates = useQuery(messageTemplatesQuery(useEntitlements().has('appointments.patient_confirmation')));
  return templates.data?.templates.find((template) => template.kind === kind)?.body ?? (templates.isPending ? undefined : DEFAULT_MESSAGE_TEMPLATES[kind]);
}

/**
 * Aba reservada no próprio clique, para receber um endereço que só existe depois da resposta da API. Aberta depois de uma
 * espera, ela seria barrada pelo bloqueador de pop-up. Sem `noopener`, que impediria guardar a aba: o vínculo é cortado à mão.
 */
export function reserveTab(message: string, title = 'WhatsApp') {
  const tab = window.open('', '_blank');
  if (tab) {
    tab.opener = null;
    tab.document.title = title;
    tab.document.body.textContent = message;
  }
  return {
    /** `false` quando o navegador barrou a aba ou a pessoa já a fechou. */
    go(url: string) {
      if (!tab || tab.closed) return false;
      tab.location.replace(url);
      return true;
    },
    close() { tab?.close(); },
  };
}
