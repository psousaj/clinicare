import { Check, Copy } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { RoleField } from '@/components/team/RoleField';
import { Field } from '@/components/Field';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { copyTextToClipboard } from '@/lib/clipboard';
import { shortDate } from '@/lib/format';
import type { ClinicRole } from '@/lib/permissions';
import { useInviteMember } from '@/lib/queries';
import type { InvitationDelivery } from '@/lib/schemas';

const titleClass = 'font-[Manrope] text-xl font-bold tracking-tight';

/** Convida e, no mesmo diálogo, mostra o link. `delivery` já preenchido abre direto no resultado (reenvio). */
export function InviteDialog({ open, delivery, onDelivered, onClose }: { open: boolean; delivery: InvitationDelivery | null; onDelivered: (delivery: InvitationDelivery) => void; onClose: () => void }) {
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        {delivery ? <DeliveredInvitation delivery={delivery} onClose={onClose} /> : <InviteForm onDelivered={onDelivered} onClose={onClose} />}
      </DialogContent>
    </Dialog>
  );
}

function InviteForm({ onDelivered, onClose }: { onDelivered: (delivery: InvitationDelivery) => void; onClose: () => void }) {
  const invite = useInviteMember();
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<ClinicRole>('professional');

  function submit(event: FormEvent) {
    event.preventDefault();
    invite.mutate({ email: email.trim(), role }, { onSuccess: onDelivered });
  }

  return (
    <form onSubmit={submit} className="grid gap-5">
      <DialogHeader>
        <DialogTitle className={titleClass}>Convidar para a equipe</DialogTitle>
        <DialogDescription>A pessoa recebe um link por e-mail, válido por 7 dias, e entra com a própria senha.</DialogDescription>
      </DialogHeader>
      <Field label="E-mail" type="email" required autoComplete="off" value={email} onChange={(event) => setEmail(event.target.value)} />
      <RoleField value={role} onChange={setRole} disabled={invite.isPending} />
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>Cancelar</Button>
        <Button type="submit" disabled={invite.isPending}>{invite.isPending ? 'Enviando…' : 'Enviar convite'}</Button>
      </DialogFooter>
    </form>
  );
}

function DeliveredInvitation({ delivery, onClose }: { delivery: InvitationDelivery; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);

  async function copy() {
    if (await copyTextToClipboard(delivery.link)) setCopied(true);
    else toast.info('Não copiou sozinho — selecione e copie o link.');
  }

  return (
    <div className="grid gap-5">
      <DialogHeader>
        <DialogTitle className={titleClass}>{delivery.emailSent ? 'Convite enviado' : 'Convite criado'}</DialogTitle>
        <DialogDescription>
          {delivery.emailSent ? 'Enviamos o convite para ' : 'O convite é para '}<strong>{delivery.invitation.email}</strong> e vale até {shortDate(delivery.invitation.expiresAt)}.
        </DialogDescription>
      </DialogHeader>
      {!delivery.emailSent && (
        <p role="alert" className="m-0 rounded-lg border border-warning-border bg-warning-soft p-3 text-sm text-warning-ink">
          <strong>O e-mail não saiu.</strong> O convite vale mesmo assim: copie o link abaixo e envie por outro canal, ou reenvie mais tarde.
        </p>
      )}
      <div className="grid gap-2">
        <Field label="Link do convite">
          <Input readOnly value={delivery.link} onFocus={(event) => event.target.select()} />
        </Field>
        <p className="m-0 text-xs text-muted-foreground">Este link só aparece agora. Envie apenas à pessoa convidada: quem entra por ele cria a conta e ainda confirma o e-mail.</p>
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>Fechar</Button>
        <Button type="button" onClick={() => { void copy(); }}>{copied ? <Check /> : <Copy />} <span aria-live="polite">{copied ? 'Copiado!' : 'Copiar link'}</span></Button>
      </DialogFooter>
    </div>
  );
}
