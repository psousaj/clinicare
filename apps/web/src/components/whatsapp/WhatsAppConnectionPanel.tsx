import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { TriangleAlert } from 'lucide-react';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { QueryError } from '@/components/QueryState';
import { StandardPlanNotice } from '@/components/StandardPlanNotice';
import { StatusBadge } from '@/components/StatusBadge';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { useEntitlements, WHATSAPP_AUTOMATION_FEATURE } from '@/lib/entitlements';
import type { Tone } from '@/lib/format';
import { useConnectWhatsapp, useDisconnectWhatsapp, useSetWhatsappAutoConfirm, WHATSAPP_QR_REFETCH_MS, whatsappQuery } from '@/lib/queries';
import type { WhatsappConnection } from '@/lib/schemas';
import { connectedPhone } from '@/lib/whatsapp';

type State = WhatsappConnection['state'];
const badges: Record<State, { tone: Tone; label: string }> = {
  disconnected: { tone: 'neutral', label: 'Não conectado' },
  waiting_qr: { tone: 'warning', label: 'Aguardando leitura' },
  connected: { tone: 'success', label: 'Conectado' },
  dropped: { tone: 'danger', label: 'Conexão perdida' },
  unavailable: { tone: 'neutral', label: 'Indisponível' },
};

/** O que o leitor de tela ouve quando a situação muda. A conexão perdida já é um alerta na própria tela. */
function announcement(state: State | undefined, { qrCode, phone }: Partial<WhatsappConnection>) {
  switch (state) {
    case 'disconnected': return 'WhatsApp não conectado.';
    case 'waiting_qr': return qrCode ? 'O código QR está na tela. Leia com o celular da clínica.' : 'Gerando o código QR.';
    case 'connected': return `WhatsApp conectado${phone ? ` no número ${connectedPhone(phone)}` : ''}.`;
    case 'unavailable': return 'Conexão com o WhatsApp indisponível no momento.';
    default: return '';
  }
}

// Configurações > WhatsApp. Sem o recurso no plano, só dá para desligar um número que ficou conectado.
export function WhatsAppConnectionPanel() {
  const entitlements = useEntitlements();
  const entitled = entitlements.has(WHATSAPP_AUTOMATION_FEATURE);
  // Só a espera pela leitura do código é acompanhada de perto; com a aba do navegador escondida, o relógio para.
  const connection = useQuery({ ...whatsappQuery, refetchInterval: ({ state }) => entitled && state.data?.configured && state.data.state === 'waiting_qr' ? WHATSAPP_QR_REFETCH_MS : false });
  const connect = useConnectWhatsapp(), disconnect = useDisconnectWhatsapp();
  const [disconnecting, setDisconnecting] = useState(false);
  const panel = useRef<HTMLElement>(null), disconnectButton = useRef<HTMLButtonElement>(null);
  const { data } = connection;
  const state: State | undefined = data && (data.configured ? data.state : 'unavailable');
  const settled = !entitlements.isPending && !entitlements.isError;

  // O botão usado some quando a situação muda: o foco volta para o painel em vez de se perder na página.
  const previous = useRef(state);
  useEffect(() => {
    if (previous.current && previous.current !== state && document.activeElement === document.body) panel.current?.focus({ preventScroll: true });
    previous.current = state;
  }, [state]);

  const askToDisconnect = <Button ref={disconnectButton} type="button" variant="outline" className="justify-self-start text-destructive" onClick={() => setDisconnecting(true)}>Desconectar</Button>;
  const connectButton = (label: string) => <Button type="button" className="justify-self-start" disabled={connect.isPending} onClick={() => connect.mutate(undefined)}>{connect.isPending ? 'Preparando…' : label}</Button>;

  return (
    <section ref={panel} tabIndex={-1} className="panel grid gap-4 outline-none" aria-label="WhatsApp">
      <div className="panel-header mb-0">
        <div><div className="section-kicker">WHATSAPP</div><h2>WhatsApp da clínica</h2></div>
        {state && settled && (entitled || state !== 'unavailable') && <StatusBadge tone={badges[state].tone}>{badges[state].label}</StatusBadge>}
      </div>
      <StandardPlanNotice feature={WHATSAPP_AUTOMATION_FEATURE} upsell="Conectar o WhatsApp da clínica e enviar a confirmação automaticamente está disponível no Pró. Sem isso, você continua enviando pelo botão em Agenda > Confirmar próximos." />
      <QueryError query={connection} />
      {connection.isPending && <p role="status" className="m-0 text-sm text-muted-foreground">Carregando a conexão…</p>}
      <p role="status" className="sr-only">{settled && entitled && data ? announcement(state, data) : ''}</p>

      {data && settled && !entitled && state !== 'disconnected' && state !== 'unavailable' && (
        <div className="grid gap-3">
          <p className="m-0 text-sm">{data.phone ? <>O número <strong className="tabular-nums">{connectedPhone(data.phone)}</strong> ainda está conectado.</> : 'Ainda existe uma conexão do WhatsApp guardada.'} Nenhuma confirmação sai automaticamente. Se quiser, desconecte.</p>
          {askToDisconnect}
        </div>
      )}

      {data && entitled && state === 'unavailable' && (
        <div className="grid gap-3">
          <p className="m-0 max-w-[75ch] text-sm">A conexão com o WhatsApp está indisponível no momento. Você ainda pode enviar cada confirmação pelo botão em Agenda &gt; Confirmar próximos.</p>
          <Button type="button" variant="outline" className="justify-self-start" disabled={connection.isFetching} onClick={() => connection.refetch()}>{connection.isFetching ? 'Verificando…' : 'Tentar novamente'}</Button>
        </div>
      )}

      {data && entitled && state === 'disconnected' && (
        <div className="grid gap-4">
          <p className="m-0 max-w-[75ch] text-sm">Conecte o WhatsApp da clínica para o sistema enviar a confirmação de presença sozinho, na véspera do atendimento.{data.autoConfirm && ' Ao conectar, o envio já começa ligado, e você pode desligar quando quiser.'}</p>
          <Warning role="note"><strong>Antes de conectar:</strong> esta conexão não é oficial do WhatsApp, e o WhatsApp pode bloquear o número. Se perder esse número seria um problema, use outro.</Warning>
          {connectButton('Conectar WhatsApp')}
        </div>
      )}

      {data && entitled && state === 'waiting_qr' && (
        <div className="grid items-start gap-6 md:grid-cols-[280px_minmax(0,1fr)]">
          {data.qrCode
            ? <img src={data.qrCode} alt="Código QR para conectar o WhatsApp da clínica" className="aspect-square h-auto w-full max-w-[280px] justify-self-center rounded-lg border border-border bg-white p-3" />
            : <div className="grid aspect-square w-full max-w-[280px] place-items-center justify-self-center rounded-lg border border-border bg-muted p-3 text-center text-sm text-muted-foreground" aria-hidden="true">Gerando o código…</div>}
          <div className="grid gap-4">
            <div className="grid gap-2">
              <h3 className="m-0 text-sm font-semibold">No celular da clínica</h3>
              <ol className="m-0 grid gap-1.5 pl-5 text-sm">
                <li>Abra o WhatsApp.</li>
                <li>Entre em <strong>Aparelhos conectados</strong>.</li>
                <li>Toque em <strong>Conectar um aparelho</strong> e aponte a câmera para o código.</li>
              </ol>
            </div>
            <p className="m-0 text-sm text-[#5b6862]">O código se renova sozinho. Se esta tela está aberta no próprio celular da clínica, abra em outro aparelho para conseguir ler.</p>
            <Button type="button" variant="outline" className="justify-self-start" disabled={disconnect.isPending} onClick={() => disconnect.mutate(undefined)}>{disconnect.isPending ? 'Cancelando…' : 'Cancelar'}</Button>
          </div>
        </div>
      )}

      {data && entitled && state === 'connected' && (
        <div className="grid gap-5">
          <dl className="m-0"><dt className="text-xs font-medium text-muted-foreground">Número conectado</dt><dd className="m-0 mt-0.5 text-base font-semibold tabular-nums">{data.phone ? connectedPhone(data.phone) : 'Não informado'}</dd></dl>
          <AutoConfirmSwitch enabled={data.autoConfirm} />
          {askToDisconnect}
        </div>
      )}

      {data && entitled && state === 'dropped' && (
        <div className="grid gap-4">
          <Warning role="alert"><strong>A conexão com o WhatsApp foi perdida.</strong> Nenhuma confirmação sai automaticamente até você reconectar. Enquanto isso, envie pelo botão em Agenda &gt; Confirmar próximos.</Warning>
          <div className="flex flex-wrap gap-2">{connectButton('Reconectar WhatsApp')}{askToDisconnect}</div>
          <p className="m-0 text-sm text-[#5b6862]">Se não voltar, ou para usar outro número, desconecte e conecte de novo.</p>
        </div>
      )}

      {disconnecting && (
        <ConfirmDialog
          title="Desconectar o WhatsApp?" confirmLabel="Desconectar" pendingLabel="Desconectando…" destructive pending={disconnect.isPending} onClose={() => setDisconnecting(false)}
          onConfirm={() => disconnect.mutate(undefined, { onSuccess: () => setDisconnecting(false) })}
          onCloseAutoFocus={(event) => { event.preventDefault(); (disconnectButton.current ?? panel.current)?.focus(); }}
        >
          As confirmações deixam de sair automaticamente. Você ainda pode enviar cada uma pelo botão, e conectar de novo quando quiser.
        </ConfirmDialog>
      )}
    </section>
  );
}

const Warning = ({ role, children }: { role: 'note' | 'alert'; children: ReactNode }) => (
  <div role={role} className="flex max-w-[75ch] items-start gap-2 rounded-lg border border-solid border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
    <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" /><p className="m-0">{children}</p>
  </div>
);

function AutoConfirmSwitch({ enabled }: { enabled: boolean }) {
  const save = useSetWhatsappAutoConfirm();
  const id = useId();
  return (
    <div className="flex items-start gap-3 rounded-lg border border-border p-4">
      <Switch id={id} className="mt-px" checked={save.isPending ? save.variables : enabled} aria-busy={save.isPending} aria-describedby={`${id}-help`} onCheckedChange={(next) => { if (!save.isPending) save.mutate(next); }} />
      <div className="grid min-w-0 gap-2">
        <Label htmlFor={id} className="leading-6">Enviar confirmação automática</Label>
        <div id={`${id}-help`} className="grid gap-1 text-sm text-[#5b6862]">
          <p className="m-0">Sai na véspera do atendimento, de segunda a sábado, das 9h às 18h. As de segunda-feira saem no sábado.</p>
          <p className="m-0">Só recebe quem ainda não confirmou e para quem ninguém da equipe enviou o link.</p>
        </div>
        <Link to="/configuracoes" search={{ tab: 'messages' }} className="justify-self-start text-sm font-medium text-primary underline underline-offset-2">Editar o texto da mensagem</Link>
      </div>
    </div>
  );
}
