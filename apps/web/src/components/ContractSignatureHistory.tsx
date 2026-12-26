import { useQuery } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Check, ChevronDown, Download, FileSignature, Link2, MoreHorizontal, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import { currentRevisionOf, RevisionHistoryContent, shortSigningState } from '@/components/signing/SignatureDocument';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { copyTextToClipboard } from '@/lib/clipboard';
import type { Tone } from '@/lib/format';
import { signatureHistoryQuery, useGenerateFollowupContract, useRefreshSignatureLink, useReprocessFollowupContract } from '@/lib/queries';
import { cn } from '@/lib/utils';

const FROZEN = 'Acompanhamento congelado no plano Free.';
const stateColor: Record<Tone, string> = { neutral: 'text-[#5b6862]', success: 'text-[#26785f]', warning: 'text-[#7a5610]', danger: 'text-[#8a2a1f]' };

/** Uma linha por contrato, no mesmo desenho das linhas de sessão do cartão: nome, um estado e as ações. */
export function ContractRow({ title, state, tone, detail, children }: { title: string; state: string; tone: Tone; detail?: string | null; children?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
      <div className="flex min-w-48 flex-1 items-start gap-2">
        <FileSignature className="mt-0.5 size-4 flex-none text-[#5b6862]" aria-hidden="true" />
        <div className="grid min-w-0 gap-0.5">
          <span className="text-sm leading-snug font-semibold text-foreground">{title}</span>
          <span className={cn('text-xs font-medium', stateColor[tone])} aria-live="polite">{state}</span>
          {detail && <span className="text-xs leading-snug text-[#5b6862]">{detail}</span>}
        </div>
      </div>
      {children && <div className="flex flex-wrap items-center gap-1.5">{children}</div>}
    </div>
  );
}

// Contrato aplicado no cartão do acompanhamento: uma linha com o estado, uma
// única ação em destaque (a que faz o contrato andar) e o histórico a um
// clique. O que é raro fica no menu.
// Texto neutro: assinatura eletrônica simples, sem alegar certificação,
// reconhecimento de firma ou aprovação jurídica.
//
// Enquanto falta o paciente, o destaque é copiar o link, a ação mais
// frequente; gerá-lo continua sendo um gesto explícito porque cada geração
// revoga o token anterior.
export function ContractSignatureHistory({ followupContractId, title, signedAt, status, reprocessable, frozen = false, readOnly = false }: {
  followupContractId: string;
  title: string;
  /** Assinatura do paciente; a da clínica só aparece no histórico. */
  signedAt?: string | null;
  status?: string | null;
  reprocessable?: boolean;
  frozen?: boolean;
  /** Só consulta: ver o histórico e baixar o PDF. */
  readOnly?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [link, setLink] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const copyTimer = useRef<number | null>(null);
  const historyId = useId();
  const history = useQuery(signatureHistoryQuery(followupContractId));
  const { data, refetch } = history;
  const refreshLink = useRefreshSignatureLink();
  const generate = useGenerateFollowupContract();
  const reprocess = useReprocess(followupContractId, title);

  useEffect(() => () => {
    if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
  }, []);

  // Quando a lista de acompanhamentos volta com o PDF pronto ou com a assinatura
  // do paciente, o histórico precisa acompanhar, senão a linha fica com o estado
  // antigo.
  const snapshot = `${status ?? ''}|${signedAt ?? ''}`;
  const lastSnapshot = useRef(snapshot);
  useEffect(() => {
    if (lastSnapshot.current !== snapshot) void refetch();
    lastSnapshot.current = snapshot;
  }, [snapshot, refetch]);

  async function copySignatureLink(participantId: string) {
    const url = await refreshLink.mutateAsync(participantId);
    setLink(url);
    setCopied(true);
    if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
    copyTimer.current = window.setTimeout(() => setCopied(false), 2000);
    await copyTextToClipboard(url).then(
      (ok) => ok ? toast.success('Link copiado — é só colar no navegador.') : toast.info('Não copiou sozinho — selecione e copie o link abaixo.'),
    );
  }

  const failed = status === 'failed';
  const generating = status === 'generating';
  const unavailable = history.isError && !data;
  const patientPending = data?.participants.find((participant) => participant.role === 'patient' && participant.status !== 'signed');
  const downloadUrl = currentRevisionOf(data)?.downloadUrl;
  // Sem documento nem participantes não há o que abrir: o estado da linha já diz tudo.
  const hasHistory = data ? !!data.document || data.participants.length > 0 || data.events.length > 0 : history.isPending && !failed && !generating;
  const primary = failed && !readOnly ? 'generate' : unavailable ? 'retry' : patientPending && !frozen && !readOnly ? 'link' : downloadUrl ? 'download' : null;
  const menu = { download: !!downloadUrl && primary !== 'download', generate: generating && !readOnly, reprocess: !!reprocessable && !readOnly };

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
      <ContractRow title={title} state={current.text} tone={current.tone} detail={reason}>
        {hasHistory && (
          <Button type="button" variant="ghost" size="sm" className="bg-transparent text-[#5b6862]" aria-label={`Histórico de ${title}`} aria-expanded={open} aria-controls={historyId} onClick={() => setOpen((value) => !value)}>
            Histórico <ChevronDown className={cn('size-4 transition-transform duration-150 motion-reduce:transition-none', open && 'rotate-180')} aria-hidden="true" />
          </Button>
        )}
        {primary === 'link' && patientPending && (
          <Button type="button" size="sm" aria-label={copied || refreshLink.isPending ? undefined : `Copiar link de assinatura de ${title}`} disabled={refreshLink.isPending} onClick={() => copySignatureLink(patientPending.id).catch(() => undefined)}>
            {copied ? <Check aria-hidden="true" /> : <Link2 aria-hidden="true" />} {refreshLink.isPending ? 'Gerando link…' : copied ? 'Copiado!' : 'Copiar link'}
          </Button>
        )}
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
        {(menu.download || menu.generate || menu.reprocess) && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" variant="ghost" size="icon-sm" className="bg-transparent text-[#5b6862]" aria-label={`Mais ações de ${title}`}><MoreHorizontal aria-hidden="true" /></Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {menu.download && <DropdownMenuItem asChild><a className="text-inherit no-underline" href={downloadUrl!} download><Download aria-hidden="true" /> Baixar PDF</a></DropdownMenuItem>}
              {menu.generate && <DropdownMenuItem disabled={frozen || generate.isPending} onSelect={() => generate.mutate(followupContractId)}><RefreshCw aria-hidden="true" /> Gerar documento agora</DropdownMenuItem>}
              {menu.reprocess && (
                <DropdownMenuItem disabled={frozen || reprocess.isPending} onSelect={reprocess.confirm}>
                  <RefreshCw aria-hidden="true" />
                  <span className="grid">Reprocessar PDF<small className="text-xs text-[#5b6862]">{frozen ? FROZEN : 'Refaz com os dados atuais do paciente'}</small></span>
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </ContractRow>
      {patientPending && link && <Input readOnly value={link} aria-label="Link de assinatura" className="signature-link-field" onFocus={(event) => event.target.select()} />}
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
function useReprocess(followupContractId: string, title: string) {
  const { mutate, isPending } = useReprocessFollowupContract();
  return {
    isPending,
    confirm: () => {
      if (window.confirm(`Reprocessar o PDF de ${title} com os dados atuais do paciente? O documento atual será substituído e links de assinatura pendentes deixam de valer.`)) mutate(followupContractId);
    },
  };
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
