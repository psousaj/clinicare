import { ArrowDown, ArrowRightLeft, ArrowUp, Check } from 'lucide-react';
import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { stageLabels, stages } from '@/lib/opportunities';
import type { OpportunityStage } from '@/lib/schemas';

type MoveMenuProps = {
  name: string;
  stage: OpportunityStage;
  onStage: (stage: OpportunityStage) => void;
  /** Ordem dentro da coluna. Sem a função, o cartão já está na ponta; sem `order`, a tela não mostra a coluna. */
  order?: { up?: () => void; down?: () => void };
  id?: string;
  /** O cartão mudou de coluna e levou o botão junto: diz para onde o foco vai. */
  onFocusLost?: () => void;
  className?: string;
  variant?: 'ghost' | 'outline';
  children?: ReactNode;
};

/** "Mover para": o mesmo que arrastar, por teclado, toque e leitor de tela. */
export function MoveMenu({ name, stage, onStage, order, id, onFocusLost, className, variant = 'ghost', children }: MoveMenuProps) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button id={id} type="button" variant={variant} size={children ? 'default' : 'icon-sm'} className={className} aria-label={`Mover ${name}`}>
          <ArrowRightLeft aria-hidden="true" />{children}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" onCloseAutoFocus={() => requestAnimationFrame(() => { if (!document.activeElement || document.activeElement === document.body) onFocusLost?.(); })}>
        <DropdownMenuLabel>Mover para</DropdownMenuLabel>
        {stages.map((item) => (
          <DropdownMenuItem key={item} disabled={item === stage} onSelect={() => onStage(item)}>
            <span className="flex-1">{stageLabels[item]}</span>
            {item === stage && <><Check aria-hidden="true" /><span className="sr-only">(etapa atual)</span></>}
          </DropdownMenuItem>
        ))}
        {order && <>
          <DropdownMenuSeparator />
          <DropdownMenuItem disabled={!order.up} onSelect={order.up}><ArrowUp aria-hidden="true" /> Subir na coluna</DropdownMenuItem>
          <DropdownMenuItem disabled={!order.down} onSelect={order.down}><ArrowDown aria-hidden="true" /> Descer na coluna</DropdownMenuItem>
        </>}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
