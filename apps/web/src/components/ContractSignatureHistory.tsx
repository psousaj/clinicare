import { useQuery } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { ChevronDown, Download, FileSignature, MoreHorizontal, RefreshCw } from 'lucide-react';
import { currentRevisionOf, RevisionHistoryContent, shortSigningState } from '@/components/signing/SignatureDocument';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { ContractLinkButton, ContractLinkNotes, CopyLinkItem } from '@/components/whatsapp/ContractLinkActions';
import { deliveryColor, deliveryText, useCopySignatureLink, useSendContract } from '@/lib/contractDelivery';
import type { Tone } from '@/lib/format';
import { signatureHistoryQuery, useGenerateFollowupContract, useReprocessFollowupContract } from '@/lib/queries';
import type { ContractDelivery } from '@/lib/schemas';
import { cn } from '@/lib/utils';

const FROZEN = 'Acompanhamento congelado no plano Free.';
const stateColor: Record<Tone, string> = { neutral: 'text-foreground/75', success: 'text-primary', warning: 'text-warning-ink', danger: 'text-destructive' };

/** Uma linha por contrato, no mesmo desenho das linhas de sessão do cartão: nome, um estado e as ações. */
export function ContractRow({ title, state, tone, detail, delivery, children }: { title: string; state: string; tone: Tone; detail?: string | null; delivery?: ContractDelivery | null; children?: ReactNode }) {
  const sending = deliveryText(delivery);
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
      <div className="flex min-w-48 flex-1 items-start gap-2">
        <FileSignature className="mt-0.5 size-4 flex-none text-foreground/75" aria-hidden="true" />
        <div className="grid min-w-0 gap-0.5">
          <span className="text-sm leading-snug font-semibold text-foreground">{title}</span>
          <span className={cn('text-xs font-medium', stateColor[tone])} aria-live="polite">{state}</span>
          {sending && <span className={cn('text-xs leading-snug tabular-nums', deliveryColor(delivery))}>{sending}</span>}
          {detail && <span className="text-xs leading-snug text-foreground/75">{detail}</span>}
        </div>
      </div>
      {children && <div className="flex flex-wrap items-center gap-1.5 max-sm:w-full">{children}</div>}
    </div>
  );
}

// Contrato aplicado no cartão do acompanhamento: uma linha com o estado, uma
// única ação em destaque (a que faz o contrato andar) e o histórico a um
// clique. O que é raro fica no menu.
// Texto neutro: assinatura eletrônica simples, sem alegar certificação,
// reconhecimento de firma ou aprovação jurídica.
//
// Enquanto falta o paciente, o destaque é enviar o link pelo WhatsApp, e copiar
// fica no menu; sem telefone que sirva, o destaque volta a ser copiar. Os dois
// são gestos explícitos porque cada link gerado revoga o anterior.
export function ContractSignatureHistory({ followupContractId, patientId, title, delivery, signedAt, status, reprocessable, frozen = false, readOnly = false }: {
  followupContractId: string;
  patientId: string;
  title: string;
  /** Último envio do link pelo WhatsApp conectado. */
  delivery?: ContractDelivery | null;
  /** Assinatura do paciente; a da clínica só aparece no histórico. */
  signedAt?: string | null;
  status?: string | null;
  reprocessable?: boolean;
  frozen?: boolean;
  /** Só consulta: ver o histórico e baixar o PDF. */
  readOnly?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const historyId = useId();
  const history = useQuery(signatureHistoryQuery(followupContractId));
  const { data, refetch } = history;
  const generate = useGenerateFollowupContract();
  const reprocess = useReprocess(followupContractId, title);

  // Quando a lista de acompanhamentos volta com o PDF pronto ou com a assinatura
  // do paciente, o histórico precisa acompanhar, senão a linha fica com o estado
  // antigo.
  const snapshot = `${status ?? ''}|${signedAt ?? ''}`;
  const lastSnapshot = useRef(snapshot);
  useEffect(() => {
    if (lastSnapshot.current !== snapshot) void refetch();
    lastSnapshot.current = snapshot;
  }, [snapshot, refetch]);

  const failed = status === 'failed';
  const generating = status === 'generating';
  const unavailable = history.isError && !data;
  const patientPending = data?.participants.find((participant) => participant.role === 'patient' && participant.status !== 'signed');
  const downloadUrl = currentRevisionOf(data)?.downloadUrl;
  // Sem documento nem participantes não há o que abrir: o estado da linha já diz tudo.
  const hasHistory = data ? !!data.document || data.participants.length > 0 || data.events.length > 0 : history.isPending && !failed && !generating;
  const primary = failed && !readOnly ? 'generate' : unavailable ? 'retry' : patientPending && !frozen && !readOnly ? 'link' : downloadUrl ? 'download' : null;
  const waiting = primary === 'link' ? patientPending : undefined;
  const copy = useCopySignatureLink();
  const send = useSendContract({ followupContractId, participantId: waiting?.id, patientId });
  const menu = { copy: !!waiting && !send.problem, download: !!downloadUrl && primary !== 'download', generate: generating && !readOnly, reprocess: !!reprocessable && !readOnly };

  function state(): { text: string; tone: Tone } {
    if (reprocess.isPending || generate.isPending) return { text: 'Gerando o documento…', tone: 'warning' };
    if (generating) return { text: 'Gerando o documento. As assinaturas começam quando ele ficar pronto.', tone: 'warning' };
    if (failed) return { text: 'Falha na geração', tone: 'danger' };
    const signing = data && shortSigningState(data.participants);
    if (signing) return { text: signing.text, tone: signing.done ? 'success' : 'warning' };
    if (data) return { text: data.process.statusLabel, tone: 'neutral' };
    const known = status === 'signed' ? 'Assinado por todos' : signedAt ? 'Assinado pelo paciente' : 'Assinatura pendente';
    return { text: unavailable ? `${known}. Não foi possível carregar os detalhes.` : known, tone: 'neutral' };
  }
  const current = state();
  // O motivo some enquanto uma nova tentativa está em andamento.
  const reason = failed && !generate.isPending && !reprocess.isPending ? data?.generationError : null;
  // Se a nova tentativa falhar, o motivo pode ter mudado.
  const regenerate = () => generate.mutate(followupContractId, { onError: () => void refetch() });

  return (
    <>
      <ContractRow title={title} state={current.text} tone={current.tone} detail={reason ?? (waiting && send.problem)} delivery={waiting && delivery}>
        {hasHistory && (
          <Button type="button" variant="ghost" size="sm" className={cn('bg-transparent text-foreground/75', waiting && 'max-sm:w-full max-sm:justify-start max-sm:pl-6!')} aria-label={`Histórico de ${title}`} aria-expanded={open} aria-controls={historyId} onClick={() => setOpen((value) => !value)}>
            Histórico <ChevronDown className={cn('size-4 transition-transform duration-150 motion-reduce:transition-none', open && 'rotate-180')} aria-hidden="true" />
          </Button>
        )}
        {waiting && <ContractLinkButton title={title} participantId={waiting.id} send={send} copy={copy} delivery={delivery} />}
        {primary === 'download' && (
          <Button variant="outline" size="sm" asChild>
            <a href={downloadUrl!} download aria-label={`Baixar PDF de ${title}`}><Download aria-hidden="true" /> Baixar PDF</a>
          </Button>
        )}
        {primary === 'generate' && (
          <Button type="button" variant="outline" size="sm" disabled={frozen || generate.isPending} title={frozen ? FROZEN : undefined} onClick={regenerate}>
            <RefreshCw aria-hidden="true" /> {generate.isPending ? 'Gerando…' : 'Tentar gerar de novo'}
          </Button>
        )}
        {primary === 'retry' && (
          <Button type="button" variant="outline" size="sm" disabled={history.isFetching} onClick={() => void refetch()}>Tentar de novo</Button>
        )}
        {(menu.copy || menu.download || menu.generate || menu.reprocess) && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" variant="ghost" size="icon-sm" className="bg-transparent text-foreground/75" aria-label={`Mais ações de ${title}`}><MoreHorizontal aria-hidden="true" /></Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {menu.copy && waiting && <CopyLinkItem participantId={waiting.id} send={send} copy={copy} delivery={delivery} />}
              {menu.download && <DropdownMenuItem asChild><a className="text-inherit no-underline" href={downloadUrl!} download><Download aria-hidden="true" /> Baixar PDF</a></DropdownMenuItem>}
              {menu.generate && <DropdownMenuItem disabled={frozen || generate.isPending} onSelect={() => generate.mutate(followupContractId)}><RefreshCw aria-hidden="true" /> Gerar documento agora</DropdownMenuItem>}
              {menu.reprocess && <ReprocessItem reprocess={reprocess} locked={frozen ? FROZEN : null} />}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </ContractRow>
      {waiting && <ContractLinkNotes send={send} copy={copy} reprocess={menu.reprocess ? reprocess : null} />}
      <div id={historyId} role="region" aria-label={`Histórico de ${title}`} hidden={!open || !hasHistory} className="sm:pl-6">
        {open && <RevisionHistoryContent history={data} loading={history.isPending} />}
      </div>
    </>
  );
}

// Reprocessa o R0 com os dados atuais do paciente. O documento atual é
// substituído e links de assinatura pendentes deixam de valer — por isso o
// ação some da ficha assim que houver qualquer assinatura (trava do backend:
// 409) e, na página de documentos, aparece desabilitada com o motivo.
export function useReprocess(followupContractId: string, title: string) {
  const { mutate, isPending } = useReprocessFollowupContract();
  return {
    isPending,
    confirm: () => {
      if (window.confirm(`Reprocessar o PDF de ${title} com os dados atuais do paciente? O documento atual será substituído e links de assinatura pendentes deixam de valer.`)) mutate(followupContractId);
    },
  };
}

/** `locked`: por que não dá para reprocessar agora. */
export function ReprocessItem({ reprocess, locked }: { reprocess: ReturnType<typeof useReprocess>; locked: string | null }) {
  return (
    <DropdownMenuItem disabled={!!locked || reprocess.isPending} onSelect={reprocess.confirm}>
      <RefreshCw aria-hidden="true" />
      <span className="grid">Reprocessar PDF<small className="text-xs text-foreground/75">{locked ?? 'Refaz com os dados atuais do paciente'}</small></span>
    </DropdownMenuItem>
  );
}

export function ContractReprocessButton({ followupContractId, title, disabled, disabledReason }: { followupContractId: string; title: string; disabled?: boolean; disabledReason?: string }) {
  const reprocess = useReprocess(followupContractId, title);
  const locked = Boolean(disabled);
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      disabled={locked || reprocess.isPending}
      title={locked ? (disabledReason ?? 'Contrato já possui assinatura e não pode ser reprocessado.') : undefined}
      aria-label={locked ? `Reprocessamento bloqueado: ${title} já possui assinatura` : `Reprocessar ${title} com os dados atuais`}
      onClick={() => { if (!locked) reprocess.confirm(); }}
    >
      <RefreshCw className="size-3.5" /> {reprocess.isPending ? 'Reprocessando…' : 'Reprocessar PDF'}
    </Button>
  );
}
