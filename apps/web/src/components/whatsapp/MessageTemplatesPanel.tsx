import { fillMessageTemplate, MESSAGE_TEMPLATE_MAX_LENGTH, MESSAGE_TEMPLATE_REQUIRED_VARIABLES, MESSAGE_TEMPLATE_VARIABLES, MessageTemplateError, parseMessageTemplate, type MessageTemplateKind, type MessageVariable } from '@clinicare/config/whatsapp';
import { useQuery } from '@tanstack/react-query';
import { useRouterState } from '@tanstack/react-router';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { QueryError } from '@/components/QueryState';
import { StandardPlanNotice } from '@/components/StandardPlanNotice';
import { StatusBadge } from '@/components/StatusBadge';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { useEntitlements } from '@/lib/entitlements';
import { usePermissions } from '@/lib/permissions';
import { messageTemplatesQuery, useResetMessageTemplate, useSaveMessageTemplate } from '@/lib/queries';
import type { MessageTemplate } from '@/lib/schemas';
import { messageAnchor } from '@/lib/whatsapp';

const kinds: Record<MessageTemplateKind, { title: string; use: string }> = {
  confirmation: { title: 'Confirmação de presença', use: 'Enviada em Agenda > Confirmar próximos ou automaticamente na véspera, com o link para o paciente confirmar.' },
  charge: { title: 'Cobrança no Pix', use: 'Enviada ao cobrar no Pix, com o código copia e cola.' },
  return: { title: 'Retorno', use: 'Para chamar quem está na hora de voltar.' },
  recovery: { title: 'Recuperação', use: 'Para retomar o contato com quem parou de vir.' },
  quote: { title: 'Orçamento', use: 'Enviada com o link do orçamento, para o paciente ver e aceitar.' },
  contract: { title: 'Contrato para assinar', use: 'Enviada pelo botão do contrato, ou automaticamente quando ele fica pronto, com o link para o paciente assinar.' },
};
const variables: Record<MessageVariable, string> = {
  paciente: 'Primeiro nome do paciente', clinica: 'Nome da clínica', data: 'Data do agendamento', hora: 'Hora do agendamento',
  link: 'Link de confirmação', valor: 'Valor em reais', pix: 'Pix copia e cola',
};
/** Exemplos da prévia. O link e o Pix são só ilustração: não abrem nem pagam nada. */
const samples: Record<Exclude<MessageVariable, 'clinica'>, string> = {
  paciente: 'Marina', data: 'segunda, 28 de dezembro', hora: '14:30', link: 'https://…/confirmar/exemplo', valor: 'R$ 350,00', pix: '00020126…exemplo…6304ABCD',
};
/** O link muda conforme a mensagem; sem entrada aqui, é o de confirmação. */
const links: Partial<Record<MessageTemplateKind, { label: string; sample: string }>> = {
  quote: { label: 'Link do orçamento', sample: 'https://…/orcamento/exemplo' },
  contract: { label: 'Link para assinar', sample: 'https://…/assinatura/exemplo' },
};

// Configurações > Mensagens. Sem o recurso no plano valem os textos padrão, só para leitura.
export function MessageTemplatesPanel() {
  const customizable = useEntitlements().has('appointments.patient_confirmation');
  const templates = useQuery(messageTemplatesQuery(customizable));
  const clinicName = usePermissions().account.data?.tenant.name ?? 'Sua clínica';
  // Atalho para um dos textos: a lista pode chegar depois da navegação, então a rolagem espera por ela.
  const target = useRouterState({ select: (state) => state.location.hash });
  const loaded = !!templates.data;
  useEffect(() => {
    if (loaded && target) document.getElementById(target)?.scrollIntoView?.({ block: 'start' });
  }, [loaded, target]);
  return (
    <div className="grid gap-4">
      <section className="panel grid gap-3" aria-label="Mensagens">
        <div className="panel-header mb-0"><div><div className="section-kicker">MENSAGENS</div><h2>Textos prontos do WhatsApp</h2></div></div>
        <p className="m-0 text-sm text-muted-foreground">O sistema abre o WhatsApp com o texto preenchido, e alguém da equipe envia. No Pró, com o número da clínica conectado, a confirmação de presença e o contrato também podem sair automaticamente: veja a aba WhatsApp.</p>
        <StandardPlanNotice feature="appointments.patient_confirmation" upsell="Escrever as próprias mensagens está disponível no Standard e no Pró. Sem isso valem os textos padrão abaixo, e o que a clínica já tinha escrito fica guardado." />
        <QueryError query={templates} />
        {templates.isPending && <p role="status" className="m-0 text-sm text-muted-foreground">Carregando mensagens…</p>}
      </section>
      {templates.data?.templates.map((template) => <TemplateEditor key={template.kind} template={template} clinicName={clinicName} readOnly={!customizable || !templates.data.customizable} />)}
    </div>
  );
}

function TemplateEditor({ template, clinicName, readOnly }: { template: MessageTemplate; clinicName: string; readOnly: boolean }) {
  const { kind } = template;
  const save = useSaveMessageTemplate(kind), reset = useResetMessageTemplate(kind);
  // `null`: sem edição pendente, vale o texto gravado.
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [resetting, setResetting] = useState(false);
  const textarea = useRef<HTMLTextAreaElement>(null);
  /** Antes do primeiro foco o campo não tem cursor escolhido por ninguém: a variável entra no fim. */
  const touched = useRef(false);
  const caret = useRef<number | null>(null);
  const id = useId();
  const body = draft ?? template.body;
  const changed = draft !== null && draft !== template.body;
  const required = MESSAGE_TEMPLATE_REQUIRED_VARIABLES[kind];
  const { title, use } = kinds[kind], link = links[kind];

  // Depois de inserir, o cursor fica logo após a variável, pronto para continuar escrevendo.
  useLayoutEffect(() => {
    if (caret.current === null) return;
    textarea.current?.focus();
    textarea.current?.setSelectionRange(caret.current, caret.current);
    caret.current = null;
  }, [body]);

  const edit = (value: string | null) => { setDraft(value); setError(null); };
  function insert(variable: MessageVariable) {
    const field = textarea.current;
    const [start, end] = touched.current && field ? [field.selectionStart, field.selectionEnd] : [body.length, body.length];
    const text = `{${variable}}`;
    caret.current = start + text.length;
    edit(body.slice(0, start) + text + body.slice(end));
  }
  function submit() {
    try {
      parseMessageTemplate(kind, body);
    } catch (cause) {
      setError(cause instanceof MessageTemplateError ? cause.message : 'Mensagem inválida.');
      textarea.current?.focus();
      return;
    }
    setError(null);
    save.mutate(body, { onSuccess: () => edit(null), onError: (cause) => { setError(cause.message); textarea.current?.focus(); } });
  }
  const preview = fillMessageTemplate(body, { ...samples, ...(link && { link: link.sample }), clinica: clinicName });
  const over = body.length > MESSAGE_TEMPLATE_MAX_LENGTH;
  const busy = save.isPending || reset.isPending;

  return (
    <section id={messageAnchor(kind)} className="panel grid scroll-mt-24 gap-4" aria-labelledby={`${id}-title`}>
      <div className="panel-header mb-0">
        <div><h2 id={`${id}-title`}>{title}</h2><p className="m-0 mt-1 text-sm text-muted-foreground">{use}</p></div>
        <StatusBadge tone={template.custom ? 'success' : 'neutral'}>{template.custom ? 'Texto da clínica' : 'Texto padrão'}</StatusBadge>
      </div>
      <div className="grid items-start gap-4 lg:grid-cols-2">
        <div className="grid min-w-0 gap-2">
          <Label htmlFor={`${id}-body`}>Texto da mensagem</Label>
          <Textarea
            ref={textarea} id={`${id}-body`} rows={7} value={body} readOnly={readOnly} disabled={busy}
            aria-invalid={error || over ? true : undefined} aria-describedby={[`${id}-count`, error && `${id}-error`].filter(Boolean).join(' ')}
            onChange={(event) => edit(event.target.value)}
            onFocus={() => { touched.current = true; }}
          />
          <p id={`${id}-count`} className={`m-0 text-right text-xs tabular-nums ${over ? 'font-semibold text-destructive' : 'text-muted-foreground'}`}>{body.length} de {MESSAGE_TEMPLATE_MAX_LENGTH} caracteres</p>
          {error && <p id={`${id}-error`} role="alert" className="m-0 text-sm text-destructive">{error}</p>}
          {!readOnly && (
            <div role="group" aria-label={`Inserir em ${title}`} className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-muted-foreground">Inserir:</span>
              {MESSAGE_TEMPLATE_VARIABLES[kind].map((variable) => (
                <Button key={variable} type="button" variant="outline" size="sm" disabled={busy} title={`{${variable}}`} onClick={() => insert(variable)}>{(variable === 'link' && link?.label) || variables[variable]}{required.includes(variable) ? ' (obrigatório)' : ''}</Button>
              ))}
            </div>
          )}
        </div>
        <figure className="m-0 grid min-w-0 gap-2">
          <figcaption className="text-sm leading-none font-medium">Prévia com um exemplo</figcaption>
          <div className="rounded-lg rounded-tl-none border border-border bg-accent p-3 text-sm whitespace-pre-wrap break-words text-accent-foreground">{preview || 'A mensagem está vazia.'}</div>
        </figure>
      </div>
      {!readOnly && (
        <div className="flex flex-wrap gap-2">
          <Button type="button" disabled={!changed || busy} onClick={submit}>{save.isPending ? 'Salvando…' : 'Salvar mensagem'}</Button>
          {changed && <Button type="button" variant="outline" disabled={busy} onClick={() => edit(null)}>Descartar alterações</Button>}
          {template.custom && <Button type="button" variant="ghost" disabled={busy} onClick={() => setResetting(true)}>Voltar ao padrão</Button>}
        </div>
      )}
      {resetting && (
        <ConfirmDialog title={`Voltar “${title}” ao texto padrão?`} confirmLabel="Voltar ao padrão" pendingLabel="Voltando…" destructive pending={reset.isPending} onClose={() => setResetting(false)}
          onConfirm={() => reset.mutate(undefined, { onSuccess: () => { edit(null); setResetting(false); } })}
          onCloseAutoFocus={(event) => { event.preventDefault(); textarea.current?.focus(); }}
        >
          O texto que a clínica escreveu é apagado e não dá para recuperar.
        </ConfirmDialog>
      )}
    </section>
  );
}
