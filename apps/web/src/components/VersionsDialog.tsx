import { History, Undo2 } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { ChangeHistory } from '@/components/anamnesis/ChangeHistory';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { dateTime } from '@/lib/format';
import { useRestoreAnamnesis } from '@/lib/queries';
import type { Anamnesis } from '@/lib/schemas';
import { fieldCount, originLabel, type VersionOrigin } from '@/lib/versions';
import { cn } from '@/lib/utils';

type Version = VersionOrigin & { version: number; createdAt?: string | null };
type ListProps = { versions: Version[]; detail: (version: any) => string; pending: boolean; onRestore: (version: number, done: () => void) => void };
type Props = ListProps & { title: string; history: ReactNode; open: boolean; onOpenChange: (open: boolean) => void };

// Sobre o fundo do diálogo, a aba ativa só se destaca do trilho com a cor da peça solta.
const tab = 'text-foreground-soft data-[state=active]:bg-popover';

/** As versões do formulário e, na aba ao lado, quem mudou o quê. */
export function VersionsDialog({ title, history, open, onOpenChange, ...versions }: Props) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90dvh] grid-cols-[minmax(0,1fr)] overflow-y-auto sm:max-w-lg">
        <DialogHeader className="pr-6 text-left">
          <DialogTitle className="font-[Manrope] text-xl leading-tight font-bold tracking-tight [overflow-wrap:anywhere]">Versões e histórico · {title}</DialogTitle>
          <DialogDescription className="sr-only">As versões das perguntas e as alterações feitas no formulário.</DialogDescription>
        </DialogHeader>
        <Tabs defaultValue="versions" className="min-w-0">
          <TabsList aria-label="Versões e histórico" className="bg-track">
            <TabsTrigger value="versions" className={tab}>Versões</TabsTrigger>
            <TabsTrigger value="history" className={tab}>Histórico de alterações</TabsTrigger>
          </TabsList>
          <TabsContent value="versions"><VersionList {...versions} onClose={() => onOpenChange(false)} /></TabsContent>
          <TabsContent value="history">
            <div className="grid gap-4">
              {history}
              <DialogFooter><Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Fechar</Button></DialogFooter>
            </div>
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}

// Lista de versões com rollback: a escolhida é copiada como nova versão, sem alterar nenhuma existente.
function VersionList({ versions: all, detail, pending, onRestore, onClose }: ListProps & { onClose: () => void }) {
  const [selected, setSelected] = useState<number | null>(null);
  const versions = [...all].reverse();
  const current = all.at(-1)!.version;

  return (
    <div className="grid gap-4">
      <p className="m-0 text-sm leading-normal text-foreground-quiet">Escolha uma versão anterior para fazer rollback. Ela será copiada como uma nova versão; nenhuma versão existente é alterada.</p>
      <div role="radiogroup" aria-label="Versões disponíveis" className="grid gap-2">
        {versions.map((version) => {
          const isCurrent = version.version === current;
          return (
            <button
              key={version.version}
              type="button"
              role="radio"
              aria-checked={selected === version.version}
              disabled={isCurrent}
              onClick={() => setSelected(version.version)}
              className={cn('flex items-center gap-3 rounded-lg border border-border bg-card px-3 py-2 text-left text-foreground', selected === version.version && 'border-primary ring-2 ring-primary/30', isCurrent && 'cursor-default bg-muted/40')}
            >
              <span className="grid size-9 place-items-center rounded-md bg-primary/10 text-sm font-semibold text-primary">v{version.version}</span>
              <span className="grid flex-1 gap-0.5">
                <strong className="text-sm">{originLabel(version)}{isCurrent && <span className="ml-2 rounded-full bg-primary px-2 py-0.5 text-[10px] font-semibold uppercase text-primary-foreground">Atual</span>}</strong>
                <small className="text-xs text-foreground-quiet">{version.createdAt ? `${dateTime(version.createdAt)} · ` : ''}{detail(version)}</small>
              </span>
            </button>
          );
        })}
      </div>
      {selected !== null && <p className="m-0 rounded-md bg-primary/5 p-3 text-sm">Será criada a <strong>v{current + 1}</strong> como cópia da <strong>v{selected}</strong> (rollback).</p>}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>Cancelar</Button>
        <Button type="button" disabled={selected === null || pending} onClick={() => onRestore(selected!, onClose)}>
          <Undo2 aria-hidden="true" /> Fazer rollback
        </Button>
      </DialogFooter>
    </div>
  );
}

function VersionsTrigger({ children }: { children: (setOpen: (open: boolean) => void) => ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button type="button" variant="outline" size="sm" onClick={() => setOpen(true)}><History aria-hidden="true" /> Versões e histórico</Button>
      {open && children(setOpen)}
    </>
  );
}

export function VersionsButton({ anamnesis }: { anamnesis: Anamnesis }) {
  const restore = useRestoreAnamnesis();
  return (
    <VersionsTrigger>
      {(setOpen) => (
        <VersionsDialog
          title={anamnesis.title} versions={anamnesis.versions} open onOpenChange={setOpen} pending={restore.isPending}
          detail={(version) => `${fieldCount(version)} ${fieldCount(version) === 1 ? 'campo' : 'campos'}`}
          history={<ChangeHistory anamnesis={anamnesis} />}
          onRestore={(version, done) => restore.mutate({ id: anamnesis.id, version }, { onSuccess: done })}
        />
      )}
    </VersionsTrigger>
  );
}
