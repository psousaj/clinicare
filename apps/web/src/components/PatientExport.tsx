import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';

const FALLBACK = 'O servidor não respondeu como esperado.';
/** A API responde a falha interna com um texto genérico: diz antes o que ela significa aqui, e o que fazer. */
const explain = (reason: string) => `O arquivo não foi gerado. ${reason} Tente de novo; se continuar, avise o suporte do Clínicare.`;

/** A API respondeu com um erro em vez do arquivo: o corpo JSON aberto no iframe diz o motivo. */
function readFailure(frame: HTMLIFrameElement): string | null {
  try {
    const { contentDocument } = frame;
    if (!contentDocument) return FALLBACK;
    // Quadro ainda vazio: a resposta não chegou, ou virou download.
    if (contentDocument.URL === 'about:blank') return null;
    const body = JSON.parse(contentDocument.body.textContent ?? '') as { error?: unknown };
    return typeof body.error === 'string' ? body.error : FALLBACK;
  } catch {
    return FALLBACK;
  }
}

/**
 * Exportação LGPD da ficha. O navegador baixa direto da API por um iframe oculto: o ZIP não passa pela memória da página e,
 * se a API recusar, a resposta dela é lida ali. Com um link comum, o erro viraria um arquivo; com `fetch`, o ZIP iria para a memória.
 * Monte na página, não dentro de uma aba: trocar de aba desmontaria o iframe e interromperia o download.
 */
export function PatientExport({ patientId, patientName, open, onOpenChange }: { patientId: string; patientName: string; open: boolean; onOpenChange: (open: boolean) => void }) {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<{ error?: string } | null>(null);
  useEffect(() => { if (open) setState(null); }, [open]);
  return (
    <>
      {/* Fora do diálogo: fechá-lo não pode interromper um download que ainda não começou. */}
      {attempt > 0 && (
        <iframe
          key={attempt} hidden title="Exportação dos dados" src={`/api/patients/${patientId}/export`}
          onLoad={(event) => {
            const reason = readFailure(event.currentTarget);
            if (!reason) return;
            const error = explain(reason);
            setState({ error });
            if (!open) toast.error(error);
          }}
        />
      )}
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="font-[Manrope] text-xl font-bold tracking-tight">Exportar dados de {patientName}</DialogTitle>
            <DialogDescription>Um arquivo ZIP com tudo o que a clínica guarda sobre este paciente, para atender a um pedido dele (LGPD).</DialogDescription>
          </DialogHeader>
          <div className="grid gap-2 text-sm">
            <strong>O que vai no arquivo</strong>
            <ul className="m-0 grid gap-1 pl-5">
              <li>Cadastro, agendamentos, confirmações e atendimentos</li>
              <li>Anamneses com respostas e observações</li>
              <li>Acompanhamentos, pagamentos, contratos e assinaturas</li>
              <li>Fotos dos atendimentos e PDFs dos contratos</li>
              <li>Um resumo para ler no navegador, sem internet, e os mesmos dados em formato aberto (JSON)</li>
            </ul>
            <p className="m-0 text-muted-foreground">O que foi cancelado ou excluído entra marcado. Se algum arquivo não puder ser lido, o ZIP traz a lista do que faltou.</p>
          </div>
          <p role="note" className="m-0 rounded-lg border border-warning-border bg-warning-soft p-3 text-sm text-warning-ink">
            <strong>Contém dados de saúde e documentos pessoais.</strong> Entregue só ao próprio paciente ou a quem o representa, e apague a cópia deste aparelho depois. A exportação fica registrada na auditoria da clínica.
          </p>
          {state && (state.error
            ? <p role="alert" className="m-0 text-sm text-destructive">{state.error}</p>
            : <p role="status" className="m-0 text-sm">Preparando o arquivo. O download começa sozinho e aparece no navegador; deixe esta página aberta até lá. Se ele avisar que falhou, baixe de novo.</p>)}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Fechar</Button>
            <Button type="button" onClick={() => { setState({}); setAttempt((count) => count + 1); }}>{attempt > 0 && state ? 'Baixar de novo' : 'Baixar arquivo'}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
