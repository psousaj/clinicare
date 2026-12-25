import { whatsappUrl } from '@clinicare/config/whatsapp';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ExternalLink, MessageCircle, TriangleAlert } from 'lucide-react';
import { useId, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { clinicToday } from '@/lib/finance';
import { currency } from '@/lib/format';
import { createConfirmationLink, keys } from '@/lib/queries';
import { ApiError, NO_CONNECTION } from '@/lib/api';
import { lastActionText, missedBefore, recoveryMessage, recoveryReason } from '@/lib/recovery';
import type { Recovery, RecoveryItem } from '@/lib/schemas';
import { firstName, phoneProblem, reserveTab, useMessageTemplate } from '@/lib/whatsapp';

type RecoveryRowProps = {
  item: RecoveryItem; clinicName: string; day?: Recovery['lists'][number]['confirmationDay'];
  /** O link de confirmação só existe no risco de falta, e se o plano o inclui. */
  withLink: boolean;
  busy: boolean;
  onContacted: () => void; onRecovered: () => void; onDismissed: () => void; onUndo: () => void;
};

export function RecoveryRow({ item, clinicName, day, withLink, busy, onContacted, onRecovered, onDismissed, onUndo }: RecoveryRowProps) {
  const queryClient = useQueryClient();
  const template = useMessageTemplate(item.message.templateKind);
  // Abriu o WhatsApp: a pergunta aparece aqui, porque só a pessoa sabe se enviou.
  const [opened, setOpened] = useState(false);
  const [blockedUrl, setBlockedUrl] = useState<string | null>(null);
  const id = useId();
  const { person, lastAction } = item, name = firstName(person.name), recent = !!item.contactId;
  const isDebt = item.type === 'open_balance' || item.type === 'overdue_installment';
  const problem = phoneProblem(item.phone), missed = missedBefore(item);
  const contactedToday = lastAction?.action === 'contacted' && clinicToday(new Date(lastAction.createdAt)) === clinicToday();
  const url = template === undefined ? null : whatsappUrl(item.phone, recoveryMessage(template, item, clinicName));

  const generate = useMutation({
    networkMode: 'always',
    mutationFn: async (tab: ReturnType<typeof reserveTab>) => {
      const { url: link } = await createConfirmationLink(item.appointmentId!);
      const ready = whatsappUrl(item.phone, recoveryMessage(template!, item, clinicName, link))!;
      setBlockedUrl(tab.go(ready) ? null : ready);
      setOpened(true);
    },
    onError: (error, tab) => {
      tab.close();
      toast.error(error instanceof ApiError ? error.message : NO_CONNECTION);
      void queryClient.invalidateQueries({ queryKey: keys.recovery });
    },
    onSuccess: () => { void queryClient.invalidateQueries({ queryKey: keys.upcomingConfirmations }); },
  });
  const mark = () => { setOpened(false); onContacted(); };

  return (
    <li className="radar-item" aria-labelledby={`${id}-name`}>
      <div className="radar-who">
        <h3 id={`${id}-name`}>
          {person.opportunityId
            ? <Link to="/oportunidades" search={{ oportunidade: person.opportunityId }}>{person.name}</Link>
            : person.patientId ? <Link to="/pacientes/$patientId" params={{ patientId: person.patientId }}>{person.name}</Link> : person.name}
        </h3>
        <p>{recoveryReason(item, day)}{isDebt && !recent && <> <Link className="text-button" to="/financeiro" search={item.type === 'overdue_installment' ? { tab: 'receivables', due: 'overdue' } : { q: person.name, filter: 'pending' }} aria-label={`Abrir a cobrança de ${person.name} no Financeiro`}>Abrir no Financeiro</Link></>}</p>
        {missed && <p className="radar-missed"><TriangleAlert aria-hidden="true" /> {missed}</p>}
        {lastAction && (
          <p className="radar-last">
            {lastActionText(lastAction)}{'. '}
            {lastAction.action === 'contacted' && <button type="button" className="text-button" disabled={busy} aria-label={`Desfazer o chamado de ${person.name}`} onClick={onUndo}>Desfazer</button>}
          </p>
        )}
      </div>
      {item.valueCents !== null && <p className="radar-value"><strong>{currency(item.valueCents)}</strong> <span>{item.type === 'overdue_installment' ? 'em atraso' : isDebt ? 'a receber' : 'em jogo'}</span></p>}
      <div className="radar-actions">
        {!recent && (problem
          ? <p className="radar-problem">{problem} {person.patientId
            ? <Link to="/pacientes/$patientId" params={{ patientId: person.patientId }}>Abrir cadastro</Link>
            : person.opportunityId && <Link to="/oportunidades" search={{ oportunidade: person.opportunityId }}>Abrir oportunidade</Link>}</p>
          : withLink
            ? <Button type="button" variant={lastAction ? 'outline' : 'default'} disabled={busy || generate.isPending || template === undefined} aria-label={`Enviar o link de confirmação pelo WhatsApp para ${person.name}`} onClick={() => generate.mutate(reserveTab(`Preparando a mensagem para ${name}…`))}><MessageCircle aria-hidden="true" /> {generate.isPending ? 'Gerando link…' : 'WhatsApp com link'}</Button>
            : url
              ? <Button asChild variant={lastAction ? 'outline' : 'default'}><a href={url} target="_blank" rel="noopener noreferrer" aria-label={`Abrir o WhatsApp de ${person.name}`} onClick={() => setOpened(true)}><MessageCircle aria-hidden="true" /> WhatsApp</a></Button>
              : <Button type="button" disabled><MessageCircle aria-hidden="true" /> WhatsApp</Button>)}
        {!recent && !contactedToday && !opened && <Button type="button" variant="outline" disabled={busy} aria-label={`Marcar que ${person.name} foi chamado`} onClick={mark}>Chamei</Button>}
        <Button type="button" variant={recent ? 'default' : 'outline'} disabled={busy} aria-label={`Marcar ${person.name} como recuperado`} onClick={onRecovered}>Recuperado</Button>
        <Button type="button" variant="ghost" className="bg-transparent" disabled={busy} aria-label={`Dispensar ${person.name} por 30 dias`} onClick={onDismissed}>Dispensar por 30 dias</Button>
      </div>
      {opened && (
        <div className="radar-ask" role="status">
          <p>{blockedUrl ? 'O navegador não deixou abrir o WhatsApp sozinho. A mensagem está pronta:' : `Enviou a mensagem para ${name}?`}</p>
          {blockedUrl && <Button asChild size="sm" variant="outline"><a href={blockedUrl} target="_blank" rel="noopener noreferrer" onClick={() => setBlockedUrl(null)}><ExternalLink aria-hidden="true" /> Abrir no WhatsApp</a></Button>}
          {!contactedToday && !blockedUrl && <Button type="button" size="sm" disabled={busy} onClick={mark}>Sim, marcar Chamei</Button>}
          <Button type="button" size="sm" variant="ghost" className="bg-transparent" onClick={() => setOpened(false)}>{contactedToday ? 'Fechar' : 'Ainda não'}</Button>
        </div>
      )}
    </li>
  );
}
