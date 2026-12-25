import { Link } from '@tanstack/react-router';
import { Clock, UserCheck } from 'lucide-react';
import { useRef, useState, type DragEvent, type TouchEvent } from 'react';
import { MoveMenu } from '@/components/crm/MoveMenu';
import { currency } from '@/lib/format';
import { quoteStates, stateOf } from '@/lib/quotes';
import { closedPeriods, idleDays, idleLabel, isClosed, isStaleQuote, lostReasonLabels, nextId, originLabels, stageLabels, stages, type OpportunityMove } from '@/lib/opportunities';
import type { OpportunityBoard, OpportunityCard, OpportunityStage } from '@/lib/schemas';
import './crm.css';

const cardLinkId = (id: string) => `oportunidade-${id}`;
const cardMenuId = (id: string) => `mover-${id}`;
const columnTitleId = (stage: OpportunityStage) => `etapa-${stage}`;
/** Largura em que o quadro mostra uma etapa por vez. A mesma de crm.css. */
export const isOneStageLayout = () => matchMedia('(max-width: 850px)').matches;

/** Leva o foco ao cartão, onde ele estiver; no celular, se ele foi para outra etapa, ao título da que está à vista. */
export function focusCard(id: string, control: 'link' | 'menu', active: OpportunityStage) {
  const element = document.getElementById(control === 'menu' ? cardMenuId(id) : cardLinkId(id));
  (element && element.checkVisibility?.() !== false ? element : document.getElementById(columnTitleId(active)))?.focus();
}

const DRAG_TYPE = 'application/x-clinicare-oportunidade';
const SWIPE_MIN_PX = 60;

export type MoveRequest = (card: OpportunityCard, move: Pick<OpportunityMove, 'stage' | 'beforeId'>) => void;
type Target = { stage: OpportunityStage; beforeId: string | null };

type PipelineBoardProps = {
  board: OpportunityBoard;
  /** Totais sem busca nem filtro, para dizer "2 de 8". */
  totals: OpportunityBoard;
  filtered: boolean;
  /** Etapa à vista no celular. */
  active: OpportunityStage;
  onActive: (stage: OpportunityStage) => void;
  closedDays: number;
  onClosedDays: (days: number) => void;
  onMove: MoveRequest;
  onDragging: (dragging: boolean) => void;
};

export function PipelineBoard({ board, totals, filtered, active, onActive, closedDays, onClosedDays, onMove, onDragging }: PipelineBoardProps) {
  const dragged = useRef<OpportunityCard | null>(null);
  const [draggedId, setDraggedId] = useState<string | null>(null);
  const [target, setTarget] = useState<Target | null>(null);
  const touch = useRef<{ x: number; y: number } | null>(null);
  // No toque, segurar o dedo é para rolar ou abrir: quem move é o menu.
  const [canDrag] = useState(() => !matchMedia('(pointer: coarse)').matches);
  const countOf = (stage: OpportunityStage) => totals.columns.find((column) => column.stage === stage)?.count ?? 0;

  function startDrag(event: DragEvent, card: OpportunityCard) {
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData(DRAG_TYPE, card.id);
    dragged.current = card;
    // Só no quadro seguinte: a imagem que acompanha o cursor é tirada do cartão ainda inteiro.
    requestAnimationFrame(() => { if (dragged.current) { setDraggedId(card.id); onDragging(true); } });
  }
  function endDrag() {
    dragged.current = null;
    setDraggedId(null); setTarget(null); onDragging(false);
  }
  /** Antes do primeiro cartão cujo meio está abaixo do cursor; sem nenhum, no fim. */
  function targetAt(event: DragEvent, stage: OpportunityStage, card: OpportunityCard): Target {
    const cards = [...event.currentTarget.querySelectorAll<HTMLElement>('[data-card]')].filter((element) => element.dataset.card !== card.id);
    const below = cards.find((element) => { const { top, height } = element.getBoundingClientRect(); return event.clientY < top + height / 2; });
    return { stage, beforeId: below?.dataset.card ?? null };
  }
  const staysPut = ({ stage, beforeId }: Target, card: OpportunityCard) =>
    stage === card.stage && beforeId === nextId(board.columns.find((column) => column.stage === stage)?.opportunities ?? [], card.id);

  function dragOver(event: DragEvent, stage: OpportunityStage) {
    const card = dragged.current;
    if (!card) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    const next = targetAt(event, stage, card);
    if (target?.stage !== next.stage || target.beforeId !== next.beforeId) setTarget(next);
  }
  function drop(event: DragEvent, stage: OpportunityStage) {
    const card = dragged.current;
    if (!card) return;
    event.preventDefault();
    const next = targetAt(event, stage, card);
    endDrag();
    if (!staysPut(next, card)) onMove(card, next);
  }

  function swipe(event: TouchEvent) {
    const start = touch.current, end = event.changedTouches[0];
    touch.current = null;
    if (!start || !end || !isOneStageLayout()) return;
    const x = end.clientX - start.x, y = end.clientY - start.y;
    if (Math.abs(x) < SWIPE_MIN_PX || Math.abs(x) < Math.abs(y) * 2) return;
    const next = stages[stages.indexOf(active) + (x < 0 ? 1 : -1)];
    if (next) onActive(next);
  }

  const shownTarget = target && dragged.current && !staysPut(target, dragged.current) ? target : null;
  return (
    <>
      <div className="crm-stages" role="group" aria-label="Etapa à vista">
        {stages.map((stage) => (
          <button key={stage} type="button" className="crm-stage" data-stage={stage} aria-pressed={stage === active} onClick={() => onActive(stage)}>
            <span>{stageLabels[stage]}</span> <strong>{countOf(stage)}</strong>
          </button>
        ))}
      </div>
      <div className="crm-board" onTouchStart={(event) => { const point = event.touches[0]; touch.current = event.touches.length === 1 && point ? { x: point.clientX, y: point.clientY } : null; }} onTouchEnd={swipe}>
        {board.columns.map(({ stage, count, valueCents, opportunities }) => (
          <section
            key={stage} className="crm-column" data-stage={stage} data-active={stage === active || undefined} data-over={target?.stage === stage || undefined}
            aria-labelledby={columnTitleId(stage)}
            onDragOver={(event) => dragOver(event, stage)}
            onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setTarget(null); }}
            onDrop={(event) => drop(event, stage)}
          >
            <header className="crm-column-head">
              <h2 id={columnTitleId(stage)} tabIndex={-1}>{stageLabels[stage]} <span>{filtered ? `${count} de ${countOf(stage)}` : count}</span></h2>
              <p>{currency(valueCents)}</p>
              {isClosed(stage) && (
                <select className="crm-period" aria-label="Período de Fechado e Perdido" value={closedDays} onChange={(event) => onClosedDays(Number(event.target.value))}>
                  {closedPeriods.map(({ days, label }) => <option key={days} value={days}>{label}</option>)}
                </select>
              )}
            </header>
            <ul className="crm-cards" data-drop-end={(shownTarget?.stage === stage && shownTarget.beforeId === null) || undefined}>
              {opportunities.map((card, index) => (
                <PipelineCard
                  key={card.id} card={card} draggable={canDrag} dragging={draggedId === card.id} dropBefore={shownTarget?.stage === stage && shownTarget.beforeId === card.id}
                  onDragStart={(event) => startDrag(event, card)} onDragEnd={endDrag}
                  onFocusLost={() => focusCard(card.id, 'menu', active)}
                  onStage={(next) => onMove(card, { stage: next, beforeId: null })}
                  order={{
                    up: index > 0 ? () => onMove(card, { stage, beforeId: opportunities[index - 1]!.id }) : undefined,
                    // Com filtro, "descer" passa do próximo que está à vista; quem vem depois dele é da coluna inteira.
                    down: index < opportunities.length - 1 ? () => onMove(card, { stage, beforeId: nextId(totals.columns.find((column) => column.stage === stage)!.opportunities, opportunities[index + 1]!.id) }) : undefined,
                  }}
                />
              ))}
            </ul>
            {opportunities.length === 0 && <p className="crm-column-empty">{filtered && countOf(stage) > 0 ? 'Nada com este filtro.' : isClosed(stage) ? 'Nada neste período.' : 'Ninguém nesta etapa.'}</p>}
          </section>
        ))}
      </div>
    </>
  );
}

type PipelineCardProps = {
  card: OpportunityCard; draggable: boolean; dragging: boolean; dropBefore: boolean;
  onDragStart: (event: DragEvent) => void; onDragEnd: () => void; onFocusLost: () => void;
  onStage: (stage: OpportunityStage) => void; order: { up?: () => void; down?: () => void };
};

function PipelineCard({ card, draggable, dragging, dropBefore, onDragStart, onDragEnd, onFocusLost, onStage, order }: PipelineCardProps) {
  const subject = card.interest || card.procedureName;
  return (
    <li className="crm-card" data-card={card.id} data-dragging={dragging || undefined} data-drop-before={dropBefore || undefined} draggable={draggable} onDragStart={onDragStart} onDragEnd={onDragEnd}>
      {/* O link cobre o cartão. `draggable={false}`: quem se arrasta é o cartão, não o endereço. */}
      <Link id={cardLinkId(card.id)} className="crm-card-name" to="/oportunidades" search={(previous) => ({ ...previous, oportunidade: card.id })} draggable={false} preload={false}>{card.name}</Link>
      {subject && <p className="crm-card-subject">{subject}</p>}
      {card.valueCents !== null && <p className="crm-card-value">{currency(card.valueCents)}</p>}
      {card.quote && <p className="crm-card-quote" data-state={stateOf(card.quote)}>Orçamento {quoteStates[stateOf(card.quote)].label.toLowerCase()}</p>}
      <CardFoot card={card} />
      <MoveMenu id={cardMenuId(card.id)} onFocusLost={onFocusLost} className="crm-card-move" name={card.name} stage={card.stage} onStage={onStage} order={order} />
    </li>
  );
}

function CardFoot({ card }: { card: OpportunityCard }) {
  const days = idleDays(card), stale = isStaleQuote(card);
  return (
    <p className="crm-card-foot">
      <span>{card.stage === 'lost' && card.lostReason ? lostReasonLabels[card.lostReason] : originLabels[card.origin]}</span>
      <span className={stale ? 'crm-card-stale' : undefined}>
        {stale ? <><Clock aria-hidden="true" />parado </> : <span className="sr-only">{isClosed(card.stage) || days === 0 ? 'movido ' : 'parado '}</span>}{idleLabel(days)}
      </span>
      {card.patientId && <span title="Já é paciente"><UserCheck aria-hidden="true" /><span className="sr-only">já é paciente</span></span>}
    </p>
  );
}
