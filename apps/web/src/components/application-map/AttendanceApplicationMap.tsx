import './application-map.css';
import { useQuery } from '@tanstack/react-query';
import { useBlocker } from '@tanstack/react-router';
import { MapPin } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { QueryError } from '@/components/QueryState';
import { StandardPlanNotice } from '@/components/StandardPlanNotice';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { ApiError, PATIENT_ARCHIVED, SAAS_CAPABILITY_REQUIRED } from '@/lib/api';
import { APPLICATION_MAP_FEATURE, useEntitlements } from '@/lib/entitlements';
import { applicationMapQuery, applicationProductsQuery, previousApplicationMapQuery, useSaveApplicationMap, useSaveApplicationProduct } from '@/lib/queries';
import type { ApplicationMap } from '@/lib/schemas';
import { ApplicationMapEditor } from './ApplicationMapEditor';
import { ApplicationMapView } from './ApplicationMapView';
import { newPointId, pointCount, sessionDate } from './points';
import { ProductsDialog } from './ProductsDialog';
import type { ApplicationPoint } from './types';

/** `base` é o mapa salvo de onde as alterações partiram: se o salvo mudar de versão, há conflito. */
type Draft = { base: ApplicationMap; points: ApplicationPoint[] };

const contentOf = (points: ApplicationPoint[]) => JSON.stringify(points.map(({ id, view, x, y, product, quantity, unit, lot, note }) => [id, view, x, y, product, quantity, unit, lot ?? '', note ?? '']));
const samePoints = (a: ApplicationPoint[], b: ApplicationPoint[]) => a === b || contentOf(a) === contentOf(b);

const VERSION_CONFLICT = 'APPLICATION_MAP_VERSION_CONFLICT', ID_IN_USE = 'APPLICATION_POINT_ID_IN_USE';
function failureText(error: unknown) {
  // Sem resposta da API não há mensagem dela: o `fetch` só diz que falhou.
  if (!(error instanceof ApiError)) return 'Sem conexão com o servidor.';
  if (error.code === VERSION_CONFLICT) return 'O mapa mudou em outra tela e a versão salva não pôde ser carregada. Tente salvar de novo.';
  if (error.code === ID_IN_USE) return 'O servidor recusou um dos pontos novos. Tente salvar de novo.';
  return error.message;
}

/** Mapa de aplicações de um atendimento: marcar e salvar, ou só consultar. Use `key` com o id do atendimento. */
export function AttendanceApplicationMap({ attendanceId, patientId, archived = false }: { attendanceId: string; patientId: string; /** Paciente arquivado: a API recusa a gravação, mas não avisa na leitura. */ archived?: boolean }) {
  const map = useQuery(applicationMapQuery(attendanceId));
  const saved = map.data && archived && map.data.canEdit ? { ...map.data, canEdit: false, readOnlyReason: { code: PATIENT_ARCHIVED, message: 'O paciente está arquivado: o mapa fica só para consulta.' } } : map.data;
  return (
    <section className="panel amap-section" aria-labelledby="mapa-titulo">
      {saved
        ? <LoadedMap saved={saved} patientId={patientId} reload={async () => (await map.refetch()).data} />
        : <><div className="panel-header"><h2 id="mapa-titulo">Mapa de aplicações</h2></div>{map.isPending ? <p className="amap-hint" role="status">Carregando o mapa…</p> : <QueryError query={map} />}</>}
    </section>
  );
}

function LoadedMap({ saved, patientId, reload }: { saved: ApplicationMap; patientId: string; reload: () => Promise<ApplicationMap | undefined> }) {
  const [draft, setDraft] = useState<Draft>();
  /** O mapa de quando a edição em andamento começou: uma releitura não troca o que está sendo editado. */
  const [held, setHeld] = useState<ApplicationMap>();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState('');
  const [dialog, setDialog] = useState<'products' | 'conflict'>();
  const title = useRef<HTMLHeadingElement>(null);
  const products = useQuery({ ...applicationProductsQuery, enabled: saved.canEdit });
  const previousQuery = useQuery({ ...previousApplicationMapQuery(saved.attendanceId), enabled: saved.canEdit });
  const saveMap = useSaveApplicationMap(saved.attendanceId, patientId), saveProduct = useSaveApplicationProduct();

  const changed = draft && !samePoints(draft.points, saved.points) ? draft : undefined;
  const points = changed?.points ?? held?.points ?? saved.points;
  const conflict = !!changed && saved.canEdit && changed.base.version !== saved.version;
  const previous = previousQuery.data?.previous ?? undefined;
  const editing = open || points.length > 0 || !!changed;
  // O editor escolhe o desenho inicial pela sessão anterior; se ela falhar, segue sem.
  const waiting = previousQuery.isPending && !previousQuery.failureCount;

  // O salvo já é igual às marcações (ex.: a gravação chegou, mas a resposta se perdeu): não há mais o que guardar.
  useEffect(() => { if (draft && !changed) { setDraft(undefined); setFailure(''); } }, [draft, changed]);

  const blocker = useBlocker({
    shouldBlockFn: ({ current, next }) => !!changed && current.pathname !== next.pathname,
    enableBeforeUnload: () => !!changed,
    withResolver: true,
  });

  function change(next: ApplicationPoint[]) {
    const base = changed?.base ?? held ?? saved;
    setDraft(samePoints(next, base.points) ? undefined : { base, points: next });
  }

  /** `true` quando o servidor tem exatamente estas marcações. Em qualquer falha elas continuam na tela. */
  async function save({ base, points: mine }: Draft) {
    setSaving(true);
    setFailure('');
    try {
      await saveMap.mutateAsync({ version: base.version, points: mine });
      setDraft(undefined);
      return true;
    } catch (error) {
      setFailure(failureText(error));
      if (error instanceof ApiError && error.code === ID_IN_USE) {
        const kept = new Set(base.points.map(({ id }) => id));
        setDraft({ base, points: mine.map((point) => (kept.has(point.id) ? point : { ...point, id: newPointId() })) });
      } else if (error instanceof ApiError && [403, 409].includes(error.status)) {
        // Mudou o que se pode fazer: outra versão, atendimento cancelado ou plano. O salvo diz qual.
        const latest = await reload();
        if (latest && samePoints(latest.points, mine)) { setDraft(undefined); setFailure(''); return true; }
        if (latest && (!latest.canEdit || latest.version !== base.version)) setFailure('');
      }
      return false;
    } finally {
      setSaving(false);
    }
  }
  function keepMine() {
    if (!changed) return;
    const mine = { base: saved, points: changed.points };
    setDraft(mine);
    setDialog(undefined);
    void save(mine);
  }
  function discard() {
    setDraft(undefined);
    setFailure('');
    setDialog(undefined);
    title.current?.focus();
  }

  const actions = (
    <>
      {conflict
        ? <Button type="button" className="amap-save" onClick={() => setDialog('conflict')}>Comparar</Button>
        // `aria-disabled` em vez de `disabled`: depois de salvar, o foco continua aqui.
        : <Button type="button" className="amap-save" aria-disabled={!changed || saving} onClick={() => { if (changed && !saving) void save(changed); }}>Salvar mapa</Button>}
      {conflict
        ? <p role="alert" className="amap-save-state"><strong>O mapa foi salvo em outra tela enquanto você marcava.</strong> As suas marcações continuam aqui. Compare e escolha qual fica.</p>
        : failure
          ? <p role="alert" className="amap-save-state"><strong>O mapa não foi salvo.</strong> {failure} As suas marcações continuam aqui.</p>
          : <p role="status" className="amap-save-state">{saving ? 'Salvando o mapa…' : changed ? 'Alterações não salvas.' : saved.version ? 'Mapa salvo.' : 'Nada para salvar ainda.'}</p>}
    </>
  );

  return (
    <>
      <div className="panel-header">
        <div>
          <h2 id="mapa-titulo" ref={title} tabIndex={-1} className="outline-none">Mapa de aplicações</h2>
          {saved.canEdit && editing && <p className="amap-hint">Onde foi aplicado, qual produto e quanto.</p>}
        </div>
        {saved.canEdit && <Button type="button" variant="outline" onClick={() => setDialog('products')}>Produtos da clínica</Button>}
      </div>

      {!saved.canEdit && !changed && <ReadOnlyMap saved={saved} />}
      {!saved.canEdit && changed && (
        <div className="amap-stack">
          <div role="alert" className="amap-alert">
            <p><strong>As suas alterações não foram salvas.</strong> {saved.readOnlyReason?.message} Elas continuam abaixo para consulta, mas se perdem ao sair desta página.</p>
            <Button type="button" variant="outline" onClick={discard}>Descartar e ver o mapa salvo</Button>
          </div>
          <ApplicationMapView points={points} />
        </div>
      )}

      {saved.canEdit && !editing && (
        <div className="amap-invite">
          <p>Marque no rosto e no corpo onde foi aplicado, o produto e a quantidade.{previous && ` Há ${pointCount(previous.points.length)} da sessão de ${sessionDate(previous.date)} para copiar.`}</p>
          <Button type="button" onClick={() => { setOpen(true); title.current?.focus(); }}><MapPin /> Marcar aplicações</Button>
        </div>
      )}
      {saved.canEdit && editing && (
        <div className="amap-stack">
          <QueryError query={previousQuery} />
          <QueryError query={products} />
          {waiting
            ? <p className="amap-hint" role="status">Carregando o mapa…</p>
            : <ApplicationMapEditor value={points} onChange={change} products={(products.data ?? []).filter(({ active }) => active)} previous={previous} disabled={saving} onHold={(holding) => setHeld(holding ? saved : undefined)} onSaveProduct={(product) => saveProduct.mutate(product)} actions={actions} />}
        </div>
      )}

      {dialog === 'products' && <ProductsDialog onClose={() => setDialog(undefined)} />}
      {dialog === 'conflict' && conflict && changed && <ConflictDialog saved={saved.points} mine={changed.points} onKeepSaved={discard} onKeepMine={keepMine} onClose={() => setDialog(undefined)} />}
      {blocker.status === 'blocked' && (
        <Dialog open onOpenChange={(next) => !next && blocker.reset()}>
          <DialogContent className="amap-dialog">
            <DialogHeader>
              <DialogTitle className="font-[Manrope] text-xl font-bold tracking-tight">Sair sem salvar o mapa?</DialogTitle>
              <DialogDescription>O mapa de aplicações tem alterações que ainda não foram salvas. Se você sair, elas se perdem.</DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => blocker.reset()}>Continuar aqui</Button>
              <Button type="button" variant={saved.canEdit && !conflict ? 'outline' : 'destructive'} disabled={saving} onClick={() => blocker.proceed()}>Sair sem salvar</Button>
              {saved.canEdit && !conflict && changed && <Button type="button" disabled={saving} onClick={async () => { if (await save(changed)) blocker.proceed(); else blocker.reset(); }}>{saving ? 'Salvando…' : 'Salvar e sair'}</Button>}
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}

function ReadOnlyMap({ saved }: { saved: ApplicationMap }) {
  const { has } = useEntitlements();
  const reason = saved.readOnlyReason, empty = !saved.points.length;
  return (
    <div className="amap-stack">
      {reason?.code === SAAS_CAPABILITY_REQUIRED && !has(APPLICATION_MAP_FEATURE)
        ? <StandardPlanNotice feature={APPLICATION_MAP_FEATURE} upsell={empty ? 'Marcar no rosto e no corpo onde foi aplicado, o produto e a quantidade está disponível no Pró.' : 'Este mapa continua disponível para consulta. Marcar e alterar aplicações está disponível no Pró.'} />
        : reason && <p role="note" className="amap-hint">{reason.message}</p>}
      {(!empty || reason?.code !== SAAS_CAPABILITY_REQUIRED) && <ApplicationMapView points={saved.points} />}
    </div>
  );
}

function ConflictDialog({ saved, mine, onKeepSaved, onKeepMine, onClose }: { saved: ApplicationPoint[]; mine: ApplicationPoint[]; onKeepSaved: () => void; onKeepMine: () => void; onClose: () => void }) {
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="amap-dialog amap-compare">
        <DialogHeader>
          <DialogTitle className="font-[Manrope] text-xl font-bold tracking-tight">Qual mapa fica?</DialogTitle>
          <DialogDescription>Outra tela salvou este mapa enquanto você marcava. Escolha um; o outro se perde. Para aproveitar algo do salvo, volte e marque antes de salvar.</DialogDescription>
        </DialogHeader>
        <div className="amap-compare-maps" tabIndex={0} role="group" aria-label="Os dois mapas">
          <section aria-labelledby="mapa-salvo"><h3 id="mapa-salvo">Salvo na outra tela <span>{pointCount(saved.length)}</span></h3><ApplicationMapView points={saved} /></section>
          <section aria-labelledby="mapa-meu"><h3 id="mapa-meu">As suas marcações <span>{pointCount(mine.length)}</span></h3><ApplicationMapView points={mine} /></section>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>Voltar às minhas marcações</Button>
          <Button type="button" variant="outline" onClick={onKeepSaved}>Ficar com o salvo</Button>
          <Button type="button" onClick={onKeepMine}>Salvar as minhas no lugar</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
