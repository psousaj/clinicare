import { onlineManager, useQuery } from '@tanstack/react-query';
import { createFileRoute, Link } from '@tanstack/react-router';
import { Plus, Search } from 'lucide-react';
import { useMemo, useState, useSyncExternalStore } from 'react';
import { toast } from 'sonner';
import { z } from 'zod';
import { LostReasonDialog } from '@/components/crm/LostReasonDialog';
import { OpportunityDetails } from '@/components/crm/OpportunityDetails';
import { OpportunityFormDialog } from '@/components/crm/OpportunityFormDialog';
import { focusCard, isOneStageLayout, PipelineBoard, type MoveRequest } from '@/components/crm/PipelineBoard';
import { PipelineNotice } from '@/components/crm/PipelineNotice';
import { QueryError } from '@/components/QueryState';
import { Button } from '@/components/ui/button';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { useEntitlements } from '@/lib/entitlements';
import { DEFAULT_CLOSED_DAYS, filterBoard, moveCard, originLabels, stageLabels, stages, type OpportunityMove } from '@/lib/opportunities';
import { opportunityBoardQuery, useMoveOpportunity } from '@/lib/queries';
import { OPPORTUNITY_ORIGINS, OPPORTUNITY_STAGES, type OpportunityCard, type OpportunityStage } from '@/lib/schemas';

export const Route = createFileRoute('/_app/oportunidades')({
  staticData: { access: 'crm' },
  // O detalhe fica no endereço: o Voltar do celular fecha o painel, e o cartão pode ser aberto por link.
  validateSearch: z.object({
    oportunidade: z.string().optional().catch(undefined),
    /** Origem filtrada e, no celular, a etapa à vista: é como o painel do dia abre os pedidos do site. */
    origem: z.enum(OPPORTUNITY_ORIGINS).optional().catch(undefined),
    etapa: z.enum(OPPORTUNITY_STAGES).optional().catch(undefined),
  }),
  component: Opportunities,
});

function Opportunities() {
  return useEntitlements().has('crm.pipeline') ? <Pipeline /> : <PipelineNotice />;
}

type Move = Omit<OpportunityMove, 'id'>;

function Pipeline() {
  const { oportunidade, origem: origin = '', etapa } = Route.useSearch();
  const navigate = Route.useNavigate();
  const { has } = useEntitlements();
  const [closedDays, setClosedDays] = useState(DEFAULT_CLOSED_DAYS);
  const [query, setQuery] = useState('');
  const setOrigin = (value: string) => void navigate({ search: (previous) => ({ ...previous, origem: OPPORTUNITY_ORIGINS.find((item) => item === value) }), replace: true });
  const [active, setActive] = useState<OpportunityStage>(etapa ?? 'new');
  const [dragging, setDragging] = useState(false);
  const [creating, setCreating] = useState(false);
  const [losing, setLosing] = useState<{ card: OpportunityCard; move: Move } | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const online = useSyncExternalStore((listener) => onlineManager.subscribe(listener), () => onlineManager.isOnline());
  const board = useQuery(opportunityBoardQuery(closedDays, dragging));
  const move = useMoveOpportunity(closedDays);
  // Enquanto o motivo da perda é escolhido, o cartão já aparece em Perdido, sem nada gravado.
  const totals = useMemo(() => board.data && losing ? moveCard(board.data, { id: losing.card.id, ...losing.move }) : board.data, [board.data, losing]);
  const shown = useMemo(() => totals && filterBoard(totals, { query, origin }), [totals, query, origin]);
  const filtered = !!query.trim() || !!origin;
  const countIn = (current: typeof totals) => current?.columns.reduce((total, column) => total + column.count, 0) ?? 0;
  const closeDetails = () => void navigate({ search: (previous) => ({ ...previous, oportunidade: undefined }), replace: true });

  async function send(card: OpportunityCard, change: Move) {
    const from = stageLabels[card.stage], to = stageLabels[change.stage], changesStage = change.stage !== card.stage;
    const { placement } = await move.mutateAsync({ id: card.id, ...change });
    if (placement === 'end_fallback') toast.message(`${card.name} foi para o fim de ${to}.`, { description: 'O quadro tinha mudado: outra pessoa mexeu no cartão vizinho.' });
    // No celular o cartão some da vista ao trocar de etapa.
    else if (changesStage && isOneStageLayout()) toast.success(`${card.name} foi para ${to}.`, { action: { label: 'Ver', onClick: () => setActive(change.stage) } });
    else setAnnouncement(changesStage ? `${card.name} foi de ${from} para ${to}.` : `${card.name} mudou de posição em ${to}.`);
  }
  const save = (card: OpportunityCard, change: Move) => send(card, change).catch((error: unknown) => { toast.error(`${card.name} voltou para ${stageLabels[card.stage]}. ${(error as Error).message}`); });
  const requestMove: MoveRequest = (card, change) => {
    setAnnouncement('');
    if (change.stage === 'lost' && card.stage !== 'lost') setLosing({ card, move: change });
    else void save(card, change);
  };
  const selected = oportunidade ? board.data?.columns.flatMap((column) => column.opportunities).find((card) => card.id === oportunidade) : undefined;

  return (
    <div>
      <div className="crm-toolbar">
        <label className="search-box"><Search size={16} aria-hidden="true" /><input type="search" placeholder="Buscar por nome" aria-label="Buscar oportunidade por nome" value={query} onChange={(event) => setQuery(event.target.value)} /></label>
        <NativeSelect aria-label="Filtrar por origem" value={origin} onChange={(event) => setOrigin(event.target.value)}>
          <NativeSelectOption value="">Todas as origens</NativeSelectOption>
          {OPPORTUNITY_ORIGINS.map((item) => <NativeSelectOption key={item} value={item}>{originLabels[item]}</NativeSelectOption>)}
        </NativeSelect>
        {has('crm.recovery') && <Link className="text-button" to="/radar" search={{ lista: 'stale_quote' }}>Orçamentos parados</Link>}
        <Button type="button" onClick={() => setCreating(true)}><Plus aria-hidden="true" /> Nova oportunidade</Button>
      </div>

      {!online ? <p className="crm-notice" role="status">Sem conexão. O quadro pode estar desatualizado, e nada é salvo até ela voltar.</p>
        : board.isError && board.data && <p className="crm-notice" role="status">Não foi possível atualizar o quadro. <button type="button" className="text-button" onClick={() => void board.refetch()}>Tentar novamente</button></p>}
      {board.isPending && <BoardSkeleton />}
      {board.isError && !board.data && <section className="panel"><QueryError query={board} /></section>}
      {totals && countIn(totals) === 0 && (
        <div className="crm-start">
          <h2>O quadro está vazio</h2>
          <p>Comece por quem pediu informação e ainda não marcou horário. Crie um cartão para cada pessoa e mova conforme a conversa avança, até Fechado.</p>
          <Button type="button" variant="outline" onClick={() => setCreating(true)}>Criar o primeiro cartão</Button>
        </div>
      )}
      {filtered && countIn(totals) > 0 && countIn(shown) === 0 && (
        <p className="crm-notice" role="status">Ninguém encontrado com esta busca. <button type="button" className="text-button" onClick={() => { setQuery(''); setOrigin(''); }}>Limpar busca e filtro</button></p>
      )}
      {shown && totals && (
        <PipelineBoard
          board={shown} totals={totals} filtered={filtered} active={active} onActive={setActive} closedDays={closedDays} onClosedDays={setClosedDays}
          onMove={requestMove} onDragging={setDragging}
        />
      )}
      <p className="sr-only" role="status" aria-label="Movimentos do quadro">{announcement}</p>

      {creating && <OpportunityFormDialog onClose={() => setCreating(false)} />}
      {oportunidade && (
        <OpportunityDetails
          key={oportunidade} id={oportunidade} card={selected} onClose={closeDetails} onMove={(card, stage) => requestMove(card, { stage, beforeId: null })}
          onCloseAutoFocus={(event) => { event.preventDefault(); focusCard(oportunidade, 'link', active); }}
        />
      )}
      {losing && (
        <LostReasonDialog
          name={losing.card.name} onClose={() => setLosing(null)}
          // Só fecha depois de gravado: na falha, o motivo e a observação continuam no diálogo.
          onConfirm={async (lostReason, lostNote) => { await send(losing.card, { ...losing.move, lostReason, ...(lostNote && { lostNote }) }); setLosing(null); }}
          onCloseAutoFocus={(event) => { event.preventDefault(); if (!oportunidade) focusCard(losing.card.id, 'menu', active); }}
        />
      )}
    </div>
  );
}

function BoardSkeleton() {
  return (
    <div className="crm-board crm-skeleton" role="status" aria-label="Carregando oportunidades">
      {stages.map((stage, index) => (
        <div key={stage} className="crm-column" data-stage={stage} data-active={index === 0 || undefined}>
          <div className="crm-column-head"><h2>{stageLabels[stage]}</h2><p>&nbsp;</p></div>
          <div className="crm-cards">{Array.from({ length: 3 - (index % 3) }, (_, card) => <div key={card} className="crm-card" />)}</div>
        </div>
      ))}
    </div>
  );
}
