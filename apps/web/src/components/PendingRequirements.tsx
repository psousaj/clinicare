import { Link } from '@tanstack/react-router';
import { BookOpenText, Copy } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { dateAndTime } from '@/lib/format';
import { copyTextToClipboard } from '@/lib/clipboard';
import { useRequestAnamnesis } from '@/lib/queries';
import { useEntitlements } from '@/lib/entitlements';
import type { Followup } from '@/lib/schemas';

// Anamneses que bloqueiam o agendamento, com envio por link ou preenchimento na hora.
export function PendingRequirements({ followups, patientId }: { followups: Followup[]; patientId: string }) {
  const request = useRequestAnamnesis();
  const canSendLink = useEntitlements().has('anamnesis.public_links');
  const [link, setLink] = useState<string | null>(null);
  const pending = followups.flatMap((followup) => followup.anamneses.filter((form) => form.required && !form.answered).map((form) => ({ form, followup })));
  if (pending.length === 0) return null;

  async function copyLink(id: string) {
    const url = await request.mutateAsync(id);
    setLink(url);
    await copyTextToClipboard(url).then(
      (ok) => ok ? toast.success('Link copiado — é só colar no navegador.') : toast.info('Não copiou sozinho — selecione e copie o link abaixo.'),
    );
  }

  return (
    <section className="panel" aria-label="Anamneses pendentes">
      <div className="panel-header"><h2>Anamneses pendentes</h2></div>
      <ul className="patient-rows">
        {pending.map(({ form, followup }) => (
          <li key={form.id}>
            <div className="patient-row-main"><strong>{form.title}</strong><small>{followup.offerName} · bloqueia o agendamento até ser respondida</small></div>
            <div className="flex flex-wrap items-center gap-2">
              {canSendLink
                ? <Button variant="outline" size="sm" onClick={() => copyLink(form.id).catch(() => undefined)}><Copy aria-hidden="true" /> Copiar link</Button>
                : <span className="text-sm text-foreground-quiet" role="status">O envio por link exige Standard.</span>}
              <Button size="sm" asChild><Link to="/pacientes/$patientId/anamneses/$formId" params={{ patientId, formId: form.id }}>Preencher agora</Link></Button>
            </div>
          </li>
        ))}
      </ul>
      {link && <Input readOnly value={link} aria-label="Link da anamnese" className="mt-3" onFocus={(event) => event.target.select()} />}
    </section>
  );
}

/** Anamneses dos acompanhamentos já respondidas, para reler as respostas. */
export function AnsweredAnamneses({ followups, patientId }: { followups: Followup[]; patientId: string }) {
  const answered = followups.flatMap((followup) => followup.anamneses.filter((form) => form.answered).map((form) => ({ form, followup })));
  if (answered.length === 0) return null;
  return (
    <section className="panel" aria-label="Anamneses respondidas">
      <div className="panel-header"><h2>Anamneses respondidas</h2></div>
      <ul className="patient-rows">
        {answered.map(({ form, followup }) => (
          <li key={form.id}>
            <div className="patient-row-main">
              <strong>{form.title}</strong>
              <small>{followup.offerName}{form.submittedAt ? ` · respondida em ${dateAndTime(form.submittedAt)}` : ''}</small>
            </div>
            <Button size="sm" variant="outline" asChild>
              <Link to="/pacientes/$patientId/anamneses/$formId/respostas" params={{ patientId, formId: form.id }}>
                <BookOpenText aria-hidden="true" /> Ver respostas
              </Link>
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}
