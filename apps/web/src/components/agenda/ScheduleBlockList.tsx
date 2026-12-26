import './agenda.css';
import { Button } from '@/components/ui/button';
import { blockOwner, blockWhen, isOnGrid, type AgendaGrid, type BlockOccurrence, type ScheduleBlock } from '@/lib/schedule-blocks';

/**
 * Os bloqueios do período, um por linha. É o caminho para os que a grade não desenha (domingo fechado, fora do horário)
 * e para quem usa teclado, leitor de tela ou celular.
 */
export function ScheduleBlockList({ occurrences, grid, title, onOpen }: { occurrences: BlockOccurrence[]; grid: AgendaGrid; title: string; onOpen: (block: ScheduleBlock) => void }) {
  const blocks = occurrences.filter((block, index) => occurrences.findIndex(({ id }) => id === block.id) === index);
  if (blocks.length === 0) return null;
  return (
    <section className="block-list" aria-labelledby="agenda-bloqueios">
      <h3 id="agenda-bloqueios">{title}</h3>
      <ul>
        {blocks.map((block) => (
          <li key={block.id}>
            <div>
              <strong>{block.title}</strong>
              <small>{blockOwner(block)}. {blockWhen(block)}.{!occurrences.some((other) => other.id === block.id && isOnGrid(other, grid)) && ' Não aparece na grade acima.'}</small>
            </div>
            <Button type="button" variant="outline" aria-label={`Editar bloqueio ${block.title}`} onClick={() => onOpen(block)}>Editar</Button>
          </li>
        ))}
      </ul>
    </section>
  );
}
