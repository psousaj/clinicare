// Link de assinatura para o paciente: pelo WhatsApp conectado da clínica ou, sem ele, pelo WhatsApp de quem está na tela.
import { fillMessageTemplate, whatsappUrl } from '@clinicare/config/whatsapp';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { ApiError, SAAS_CAPABILITY_REQUIRED } from '@/lib/api';
import { timeIn } from '@/lib/civilDate';
import { copyTextToClipboard } from '@/lib/clipboard';
import { useEntitlements, WHATSAPP_AUTOMATION_FEATURE } from '@/lib/entitlements';
import { civil, CLINIC_TIME_ZONE, clinicToday } from '@/lib/finance';
import { usePermissions } from '@/lib/permissions';
import { CONTRACT_PHONE_CHANGED, createSignatureLink, keys, patientsQuery, sendContractByWhatsapp, useRefreshSignatureLink, whatsappQuery } from '@/lib/queries';
import type { ContractDelivery } from '@/lib/schemas';
import { firstName, phoneProblem, reserveTab, useMessageTemplate } from '@/lib/whatsapp';

function sentWhen(sentAt: string) {
  const day = clinicToday(new Date(sentAt)), time = timeIn(sentAt, CLINIC_TIME_ZONE);
  return day === clinicToday() ? `às ${time}` : `em ${civil(day).slice(0, 5)}, às ${time}`;
}
/** O link vale 7 dias (ADR 0029). Depois disso ele para de funcionar sozinho, e não dá para dizer que foi o telefone. */
const LINK_LIFETIME_MS = 7 * 86_400_000;
/** O que o paciente recebeu parou de funcionar. Se o único envio falhou, ele não recebeu link nenhum. */
export const linkCancelled = (delivery: ContractDelivery | null | undefined) => !!delivery?.linkRevoked && (delivery.status !== 'failed' || !!delivery.sentAt);
/** `Enviado pelo WhatsApp às 10:29`; de outro dia, com a data. `null` se nunca foi enviado. */
export function deliveryText(delivery: ContractDelivery | null | undefined): string | null {
  if (!delivery) return null;
  const { status, sentAt } = delivery;
  if (status === 'failed') return !sentAt ? 'Não foi enviado pelo WhatsApp'
    : `O último envio pelo WhatsApp falhou; o anterior saiu ${sentWhen(sentAt)}${linkCancelled(delivery) ? ', e o link dele não funciona mais. Envie de novo.' : ''}`;
  if (linkCancelled(delivery)) return sentAt && Date.now() - Date.parse(sentAt) < LINK_LIFETIME_MS
    ? 'O telefone mudou e o link antigo foi cancelado. Envie de novo.'
    : 'O link enviado não funciona mais. Envie de novo.';
  if (status === 'sent') return `Enviado pelo WhatsApp${sentAt ? ` ${sentWhen(sentAt)}` : ''}`;
  return 'Envio sem confirmação. Confira no celular da clínica.';
}
/** Classe de cor da frase acima: falha em vermelho; dúvida ou link cancelado em âmbar. */
export const deliveryColor = (delivery: ContractDelivery | null | undefined) =>
  delivery?.status === 'failed' ? 'text-destructive' : delivery?.status === 'unconfirmed' || linkCancelled(delivery) ? 'text-warning-ink' : 'text-foreground/75';
/** O paciente tem, ou pode ter, um link que funciona nas mãos: enviar outra vez deixa de ser a ação em destaque. */
export const mayHaveArrived = (delivery: ContractDelivery | null | undefined) => !linkCancelled(delivery) && (delivery?.status === 'sent' || delivery?.status === 'unconfirmed');

/** Sem o número da clínica nada saiu: a mensagem segue pelo WhatsApp da própria pessoa. O que dizer antes disso. */
const OPEN_INSTEAD: Record<string, string> = {
  WHATSAPP_NOT_CONNECTED: 'O WhatsApp da clínica não está conectado.',
  [SAAS_CAPABILITY_REQUIRED]: 'O envio pelo WhatsApp da clínica não está disponível no plano.',
};
const REFUSED: Record<string, string> = {
  NO_WHATSAPP: 'O telefone do cadastro não tem WhatsApp. Confira o número, ou copie o link e envie de outro jeito.',
  PATIENT_PHONE_MISSING: 'O cadastro do paciente não tem um telefone que sirva para o WhatsApp. Complete o cadastro, ou copie o link e envie de outro jeito.',
};
/**
 * O serviço falhou, e às vezes a mensagem pode ter saído. Gerar outro link revogaria o que o paciente talvez tenha
 * recebido: a pessoa lê o motivo e decide se envia pelo próprio WhatsApp.
 */
const UNAVAILABLE = 'WHATSAPP_UNAVAILABLE';
const NOT_PENDING = 'CONTRACT_NOT_PENDING';
const codeOf = (error: unknown) => error instanceof ApiError ? error.code ?? '' : '';

/** O que ficou para a pessoa ler ou fazer. `url`: o navegador barrou a aba, e a mensagem espera um toque. `own`: oferece o WhatsApp dela. `phoneChanged`: antes é preciso reprocessar o PDF. */
export type SendNotice = { tone: 'info' | 'error'; text: string; url?: string; own?: boolean; phoneChanged?: boolean };

/** Envio do link de um contrato que espera o paciente. Sem `participantId` não há o que enviar, e nada é consultado. */
export function useSendContract({ followupContractId, participantId, patientId }: { followupContractId: string; participantId: string | undefined; patientId: string }) {
  const queryClient = useQueryClient();
  const { can, account } = usePermissions();
  const included = useEntitlements().has(WHATSAPP_AUTOMATION_FEATURE);
  const patients = useQuery({ ...patientsQuery, enabled: !!participantId });
  // Só o administrador lê a conexão. Para os outros, quem diz que não há número conectado é a resposta do envio.
  const connection = useQuery({ ...whatsappQuery, enabled: !!participantId && included && can('clinic.manage'), staleTime: 60_000, refetchOnWindowFocus: false }).data;
  const byClinic = included && !(connection && (!connection.configured || connection.state !== 'connected'));
  const template = useMessageTemplate('contract');
  const [notice, setNotice] = useState<SendNotice | null>(null);
  const patient = patients.data?.find(({ id }) => id === patientId);
  const clinicName = account.data?.tenant.name;

  const mutation = useMutation({
    networkMode: 'always',
    mutationFn: async (reserved: ReturnType<typeof reserveTab> | null) => {
      let tab = reserved, why = '';
      if (!tab) {
        try {
          await sendContractByWhatsapp(followupContractId);
          toast.success(`Contrato enviado pelo WhatsApp para ${firstName(patient!.fullName)}.`);
          return null;
        } catch (error) {
          const reason = OPEN_INSTEAD[codeOf(error)];
          if (!reason) throw error;
          why = `${reason} `;
          // Logo depois do clique o navegador ainda costuma deixar abrir; se barrar, a mensagem fica pronta num botão.
          tab = openTab();
        }
      }
      try {
        const link = await createSignatureLink(participantId!);
        const url = whatsappUrl(patient!.phone, fillMessageTemplate(template!, { paciente: firstName(patient!.fullName), clinica: clinicName, link }))!;
        return tab.go(url)
          ? { tone: 'info' as const, text: `${why}Abrimos o seu WhatsApp com a mensagem pronta: confira e envie por lá.` }
          : { tone: 'info' as const, text: `${why}A mensagem está pronta para enviar pelo seu WhatsApp.`, url };
      } catch (error) {
        tab.close();
        throw error;
      }
    },
    onSuccess: setNotice,
    onError: (error) => {
      // A linha sai da tela (ou muda) assim que a lista é relida: só o aviso flutuante sobrevive.
      if (codeOf(error) === NOT_PENDING) toast.info('Este contrato não está mais esperando a assinatura do paciente.');
      else setNotice({ tone: 'error', text: REFUSED[codeOf(error)] ?? error.message, own: codeOf(error) === UNAVAILABLE, phoneChanged: codeOf(error) === CONTRACT_PHONE_CHANGED });
    },
    onSettled: () => {
      for (const queryKey of [keys.followups, keys.signaturePending, ['signature-history'], keys.whatsapp]) void queryClient.invalidateQueries({ queryKey });
    },
  });
  const openTab = () => reserveTab(`Preparando a mensagem para ${firstName(patient!.fullName)}…`);
  const start = (tab: ReturnType<typeof reserveTab> | null) => { setNotice(null); mutation.mutate(tab); };

  return {
    /** Por que não dá para enviar a este paciente. Copiar o link continua valendo. */
    problem: patient ? phoneProblem(patient.phone) : patients.isPending ? null : 'Não foi possível ler o telefone do cadastro.',
    ready: !!patient && template !== undefined && !!clinicName,
    isPending: mutation.isPending,
    notice,
    dismiss: () => setNotice(null),
    send: () => start(byClinic ? null : openTab()),
    /** Pelo WhatsApp de quem está na tela, mesmo com o número da clínica conectado. */
    sendOwn: () => start(openTab()),
  };
}

/** Copia um link novo. Cada geração revoga a anterior, por isso só acontece no gesto da pessoa. */
export function useCopySignatureLink() {
  const refresh = useRefreshSignatureLink();
  const [link, setLink] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [phoneChanged, setPhoneChanged] = useState(false);
  const timer = useRef<number | null>(null);
  const stop = () => { if (timer.current !== null) window.clearTimeout(timer.current); };
  useEffect(() => stop, []);

  async function copy(participantId: string) {
    setPhoneChanged(false);
    const url = await refresh.mutateAsync(participantId);
    setLink(url);
    setCopied(true);
    stop();
    timer.current = window.setTimeout(() => setCopied(false), 2000);
    await copyTextToClipboard(url).then(
      (ok) => ok ? toast.success('Link copiado — é só colar no navegador.') : toast.info('Não copiou sozinho — selecione e copie o link abaixo.'),
    );
  }
  return {
    link, copied, isPending: refresh.isPending,
    /** Não saiu link: antes é preciso reprocessar o PDF. */
    phoneChanged,
    dismiss: () => setPhoneChanged(false),
    copy: (participantId: string) => {
      void copy(participantId).catch((error) => {
        // As outras falhas já viraram aviso na própria mutação.
        if (codeOf(error) !== CONTRACT_PHONE_CHANGED) return;
        setLink(null);
        setPhoneChanged(true);
      });
    },
  };
}
