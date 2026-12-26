import { Check, ExternalLink, Link2, MessageCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { linkCancelled, mayHaveArrived, type useCopySignatureLink, type useSendContract } from '@/lib/contractDelivery';
import type { ContractDelivery } from '@/lib/schemas';
import { cn } from '@/lib/utils';

type Send = ReturnType<typeof useSendContract>;
type Copy = ReturnType<typeof useCopySignatureLink>;
type ActionProps = { title: string; participantId: string; send: Send; copy: Copy };

/** A ação que faz o contrato andar: enviar pelo WhatsApp ou, sem telefone que sirva, copiar o link. */
export function ContractLinkButton({ title, participantId, send, copy, delivery }: ActionProps & { delivery?: ContractDelivery | null }) {
  if (send.problem) return (
    <Button type="button" size="sm" className="max-sm:flex-1" aria-label={copy.copied || copy.isPending ? undefined : `Copiar link de assinatura de ${title}`} disabled={copy.isPending} onClick={() => copy.copy(participantId)}>
      {copy.copied ? <Check aria-hidden="true" /> : <Link2 aria-hidden="true" />} {copy.isPending ? 'Gerando link…' : copy.copied ? 'Copiado!' : 'Copiar link'}
    </Button>
  );
  const again = mayHaveArrived(delivery), label = again || linkCancelled(delivery) ? 'Enviar de novo' : 'Enviar pelo WhatsApp';
  return (
    <Button type="button" size="sm" className="max-sm:flex-1" variant={again ? 'outline' : 'default'} aria-label={send.isPending ? undefined : `${label}: ${title}`} disabled={!send.ready || send.isPending || copy.isPending} onClick={send.send}>
      <MessageCircle aria-hidden="true" /> {send.isPending ? 'Enviando…' : label}
    </Button>
  );
}

/** Copiar o link, no menu, quando o destaque é o WhatsApp. */
export function CopyLinkItem({ participantId, send, copy, delivery }: Omit<ActionProps, 'title'> & { delivery?: ContractDelivery | null }) {
  return (
    <DropdownMenuItem disabled={copy.isPending || send.isPending} onSelect={() => { send.dismiss(); copy.copy(participantId); }}>
      <Link2 aria-hidden="true" />
      <span className="grid">Copiar link{!linkCancelled(delivery) && (delivery?.sentAt || mayHaveArrived(delivery)) && <small className="text-xs text-foreground/75">O link já enviado deixa de valer</small>}</span>
    </DropdownMenuItem>
  );
}

/** Abaixo da linha: o que a pessoa ainda precisa ler ou fazer, e o link copiado. */
export function ContractLinkNotes({ send: { notice, dismiss, sendOwn }, copy }: { send: Send; copy: Copy }) {
  return (
    <>
      {notice && (
        <div role={notice.tone === 'error' ? 'alert' : 'status'} className={cn('flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-solid border-border bg-muted p-3 text-sm', notice.tone === 'error' ? 'text-destructive' : 'text-foreground')}>
          <p className="m-0 min-w-0 flex-[1_1_16rem]">{notice.text}</p>
          {notice.url && <Button asChild size="sm"><a className="text-primary-foreground" href={notice.url} target="_blank" rel="noopener noreferrer" onClick={dismiss}><ExternalLink aria-hidden="true" /> Abrir no WhatsApp</a></Button>}
          {notice.own && <Button type="button" size="sm" variant="outline" className="text-foreground" onClick={sendOwn}><ExternalLink aria-hidden="true" /> Enviar pelo meu WhatsApp</Button>}
        </div>
      )}
      {copy.link && <Input readOnly value={copy.link} aria-label="Link de assinatura" className="signature-link-field" onFocus={(event) => event.target.select()} />}
    </>
  );
}
