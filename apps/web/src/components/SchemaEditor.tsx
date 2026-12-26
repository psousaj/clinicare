import { ANAMNESIS_SECTION_TITLE_MAX } from '@clinicare/config/anamnesis-alerts';
import { ArrowDown, ArrowUp, BellRing, CalendarDays, ChevronDown, CircleDot, Clock, Copy, FolderInput, Gauge, GripVertical, Hash, Info, ListChecks, Mail, MoreHorizontal, Phone, Plus, SquarePlus, TextCursorInput, ToggleLeft, Trash2, type LucideIcon } from 'lucide-react';
import { useEffect, useId, useRef, useState, type DragEvent, type KeyboardEvent } from 'react';
import { toast } from 'sonner';
import { conditionText, FieldSettings } from '@/components/anamnesis/FieldSettings';
import { PatientFormPreview } from '@/components/anamnesis/PatientFormPreview';
import type { FormPlace } from '@/components/anamnesis/SteppedForm';
import { SchemaForm } from '@/components/SchemaForm';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { formSteps, sectionIdOf, sectionsOf } from '@/lib/anamnesisSteps';
import { fieldKinds, kindOf, type FieldKind } from '@/lib/fieldKinds';
import { addField, addSection, alertOf, duplicateField, fieldsIn, fieldsOf, moveField, moveSection, placeField, removeField, removeSection, requiredOf, updateField, updateSection, type FieldEntry } from '@/lib/formBuilder';
import '@/components/anamnesis/builder.css';

type Schema = Record<string, unknown>;
type SchemaEditorProps = {
  value: Schema;
  onChange: (schema: Schema) => void;
  /** Formulário de anamnese: ganha seções, alertas e a prévia em etapas, com o nome e a descrição do formulário. */
  anamnesis?: { title: string; description: string };
};
type FocusRequest = { id: string; fallback?: string; select?: boolean };
type Target = { section: string | undefined; before: string | null };

const DRAG_TYPE = 'text/plain';
const kindIcons: Record<FieldKind, LucideIcon> = {
  text: TextCursorInput, longtext: TextCursorInput, number: Hash, digits: Hash, cpf: Hash, date: CalendarDays, time: Clock, phone: Phone, email: Mail,
  boolean: ToggleLeft, choice: CircleDot, multi: ListChecks, scale: Gauge, notice: Info,
};
/** Os tipos mais usados, a um toque. Os outros se escolhem no campo. */
const quickKinds: readonly FieldKind[] = ['boolean', 'choice', 'multi'];
const labelOf = (kind: FieldKind) => fieldKinds.find((entry) => entry.kind === kind)!.label;

/** Editor de formulário: os campos ficam fechados, e um por vez se abre para ajustar. A prévia acompanha ao lado. */
export function SchemaEditor({ value: schema, onChange, anamnesis }: SchemaEditorProps) {
  const uid = useId();
  const fields = fieldsOf(schema), sections = anamnesis ? sectionsOf(schema) : [], required = requiredOf(schema);
  // O identificador do campo muda com o nome: a linha aberta e o foco seguem um id próprio, que não muda.
  const rowIds = useRef(new Map<string, string>());
  // Os campos que já vieram no formulário mantêm o identificador ao mudar de nome: é por ele que se acham as respostas.
  const [saved] = useState(() => new Set(fields.map(([key]) => key)));
  const rowOf = (key: string) => rowIds.current.get(key) ?? key;
  const [openRow, setOpenRow] = useState<string | null>(null);
  const [focus, applyFocus] = useState<FocusRequest | null>(null);
  // Enquanto o menu do campo fecha, ele prende o foco: o pedido é repetido quando ele termina.
  const requested = useRef<FocusRequest | null>(null);
  const setFocus = (request: FocusRequest) => { requested.current = request; applyFocus(request); };
  const [announcement, setAnnouncement] = useState('');
  const dragged = useRef<string | null>(null);
  const [draggedKey, setDraggedKey] = useState<string | null>(null), [target, setTarget] = useState<Target | null>(null);
  const openKey = fields.find(([key]) => rowOf(key) === openRow)?.[0] ?? null;

  useEffect(() => {
    if (!focus) return;
    const element = [focus.id, focus.fallback].map((id) => id && document.getElementById(id)).find((candidate): candidate is HTMLElement => !!candidate && !candidate.matches(':disabled'));
    element?.focus();
    if (focus.select && element instanceof HTMLInputElement) element.select();
  }, [focus]);

  const idFor = (key: string, part: string) => `${uid}-${rowOf(key)}-${part}`;
  function openNew({ schema: next, key }: { schema: Schema; key: string }) {
    onChange(next);
    setOpenRow(rowOf(key));
    setFocus({ id: idFor(key, 'nome'), select: true });
  }
  function position(next: Schema, key: string) {
    const nextSections = sectionsOf(next), field = fieldsOf(next).find(([current]) => current === key)![1], section = nextSections.find(({ id }) => id === sectionIdOf(field, nextSections));
    const siblings = section ? fieldsIn(next, section.id) : fieldsOf(next);
    setAnnouncement(`${field.title || 'Campo'} agora é o ${siblings.findIndex(([current]) => current === key) + 1}º de ${siblings.length}${section ? ` em ${section.title}` : ''}.`);
  }
  function move(key: string, direction: -1 | 1, from: 'cima' | 'baixo' | 'alca' | 'abrir') {
    const next = moveField(schema, key, direction);
    if (!next) return;
    onChange(next);
    position(next, key);
    // A linha muda de lugar na página e o navegador solta o foco: ele volta ao mesmo botão ou, na ponta, ao oposto.
    setFocus({ id: idFor(key, from), fallback: idFor(key, direction < 0 ? 'baixo' : 'cima') });
  }
  function place(key: string, next: Target) {
    const result = placeField(schema, key, next);
    onChange(result);
    position(result, key);
  }
  function remove(key: string) {
    const index = fields.findIndex(([current]) => current === key), neighbour = fields[index + 1] ?? fields[index - 1];
    onChange(removeField(schema, key));
    setAnnouncement(`${fields[index]?.[1].title || 'Campo'} removido.`);
    setFocus({ id: neighbour ? idFor(neighbour[0], 'abrir') : `${uid}-adicionar` });
  }

  function startDrag(event: DragEvent<HTMLElement>, key: string) {
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData(DRAG_TYPE, key);
    const row = event.currentTarget.closest<HTMLElement>('[data-row]');
    if (row) event.dataTransfer.setDragImage?.(row, 20, 20);
    dragged.current = key;
    setDraggedKey(key);
  }
  function endDrag() {
    dragged.current = null;
    setDraggedKey(null); setTarget(null);
  }
  /** Antes da linha sob o cursor ou depois dela, conforme a metade; fora das linhas, no fim da seção. */
  function targetAt(event: DragEvent<HTMLElement>, section: string | undefined): Target {
    const rows = [...event.currentTarget.querySelectorAll<HTMLElement>('[data-row]')].filter(({ dataset }) => dataset.row !== dragged.current);
    const below = rows.find((row) => { const { top, height } = row.getBoundingClientRect(); return !(event.clientY > top + height / 2); });
    return { section, before: below?.dataset.row ?? null };
  }
  function dragOver(event: DragEvent<HTMLElement>, section: string | undefined) {
    if (!dragged.current) return;
    event.preventDefault();
    const next = targetAt(event, section);
    if (target?.section !== next.section || target?.before !== next.before) setTarget(next);
  }
  function drop(event: DragEvent<HTMLElement>, section: string | undefined) {
    const key = dragged.current;
    if (!key) return;
    event.preventDefault();
    const next = targetAt(event, section);
    endDrag();
    place(key, next);
  }

  // O editor vive dentro do formulário da página: Enter num campo não pode salvar.
  const blockEnter = (event: KeyboardEvent) => {
    if (event.key === 'Enter' && (event.target as HTMLElement).tagName === 'INPUT') event.preventDefault();
  };

  const renderRow = ([key, field]: FieldEntry) => {
    const kind = kindOf(field), Icon = kindIcons[kind], name = field.title || key, open = openKey === key, alert = !!anamnesis && !!alertOf(field), condition = conditionText(field, schema);
    const settingsId = idFor(key, 'ajustes'), section = sectionIdOf(field, sections), up = !!moveField(schema, key, -1), down = !!moveField(schema, key, 1);
    return (
      <li key={rowOf(key)} data-row={key} data-open={open || undefined} data-dragging={draggedKey === key || undefined} data-drop-before={(target?.before === key && draggedKey !== key) || undefined}>
        <div role="group" aria-label={`Campo ${name}`}>
          <div className="builder-row">
            <button
              id={idFor(key, 'alca')} type="button" draggable className="builder-grip" aria-label={`Arraste para reordenar ${name}`} title="Arraste, ou use as setas do teclado"
              onDragStart={(event) => startDrag(event, key)} onDragEnd={endDrag}
              onKeyDown={(event) => { const direction = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : null; if (direction) { event.preventDefault(); move(key, direction, 'alca'); } }}
            ><GripVertical aria-hidden="true" /></button>
            <button id={idFor(key, 'abrir')} type="button" className="builder-open" aria-expanded={open} aria-controls={open ? settingsId : undefined} onClick={() => setOpenRow(open ? null : rowOf(key))}>
              <Icon aria-hidden="true" />
              <span>
                <strong>{name}</strong>
                <small>
                  <span>{labelOf(kind)}{required.includes(key) && ', obrigatório'}{condition && `. ${condition}`}</span>
                  {alert && <span className="builder-alert"><BellRing aria-hidden="true" /> Avisa a equipe</span>}
                </small>
              </span>
              <ChevronDown aria-hidden="true" className="builder-chevron" />
            </button>
            <div className="builder-move">
              <Button id={idFor(key, 'cima')} type="button" variant="ghost" size="icon" aria-label={`Mover ${name} para cima`} disabled={!up} onClick={() => move(key, -1, 'cima')}><ArrowUp aria-hidden="true" /></Button>
              <Button id={idFor(key, 'baixo')} type="button" variant="ghost" size="icon" aria-label={`Mover ${name} para baixo`} disabled={!down} onClick={() => move(key, 1, 'baixo')}><ArrowDown aria-hidden="true" /></Button>
              <DropdownMenu onOpenChange={(opening) => { if (opening) requested.current = null; }}>
                <DropdownMenuTrigger asChild><Button type="button" variant="ghost" size="icon" aria-label={`Mais ações de ${name}`}><MoreHorizontal aria-hidden="true" /></Button></DropdownMenuTrigger>
                <DropdownMenuContent align="end" onCloseAutoFocus={(event) => { if (requested.current) { event.preventDefault(); applyFocus({ ...requested.current }); } }}>
                  <DropdownMenuItem onSelect={() => openNew(duplicateField(schema, key))}><Copy aria-hidden="true" /> Duplicar</DropdownMenuItem>
                  <DropdownMenuItem disabled={!up} onSelect={() => move(key, -1, 'abrir')}><ArrowUp aria-hidden="true" /> Mover para cima</DropdownMenuItem>
                  <DropdownMenuItem disabled={!down} onSelect={() => move(key, 1, 'abrir')}><ArrowDown aria-hidden="true" /> Mover para baixo</DropdownMenuItem>
                  {sections.length > 1 && <>
                    <DropdownMenuSeparator />
                    <DropdownMenuLabel>Mover para a seção</DropdownMenuLabel>
                    {sections.map(({ id, title }) => <DropdownMenuItem key={id} disabled={id === section} onSelect={() => { place(key, { section: id, before: null }); setFocus({ id: idFor(key, 'abrir') }); }}><FolderInput aria-hidden="true" /> {title || 'Sem nome'}</DropdownMenuItem>)}
                    <DropdownMenuSeparator />
                  </>}
                  <DropdownMenuItem onSelect={() => remove(key)}><Trash2 aria-hidden="true" /> Remover</DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>
          {open && (
            <div id={settingsId}>
              <FieldSettings
                fieldKey={key} field={field} schema={schema} nameId={idFor(key, 'nome')} alerts={!!anamnesis}
                onChange={(patch) => {
                  const next = updateField(schema, key, patch, { isNew: !saved.has(key) });
                  if (next.key !== key) rowIds.current.set(next.key, rowOf(key));
                  if (next.cleared.length) toast.info(next.cleared.join(' '));
                  onChange(next.schema);
                }}
              />
            </div>
          )}
        </div>
      </li>
    );
  };

  const list = (entries: FieldEntry[], section?: string, sectionTitle?: string) => (
    <div
      onDragOver={(event) => dragOver(event, section)} onDrop={(event) => drop(event, section)}
      onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setTarget(null); }}
    >
      <ul className="builder-fields" data-drop-end={(!!draggedKey && target?.section === section && target?.before === null) || undefined}>{entries.map(renderRow)}</ul>
      {entries.length === 0 && <p className="builder-empty">{section ? 'Seção vazia: o paciente não a vê. Adicione um campo ou arraste um para cá.' : 'Adicione campos para montar seu formulário.'}</p>}
      <div className="builder-add">
        <Button id={section ? undefined : `${uid}-adicionar`} type="button" variant="outline" className="h-11" onClick={() => openNew(addField(schema, 'text', section))}><Plus aria-hidden="true" /> Adicionar campo{sectionTitle && <>{' '}<span className="sr-only">em {sectionTitle}</span></>}</Button>
        {quickKinds.map((kind) => { const Icon = kindIcons[kind]; return <Button key={kind} type="button" variant="ghost" className="h-11" onClick={() => openNew(addField(schema, kind, section))}><Icon aria-hidden="true" /> {labelOf(kind)}<span className="sr-only">: adicionar{sectionTitle && ` em ${sectionTitle}`}</span></Button>; })}
      </div>
    </div>
  );

  return (
    <div className="builder" data-anamnesis={!!anamnesis || undefined} onKeyDown={blockEnter}>
      <section className="builder-panel" aria-label="Campos do formulário">
        <header>
          <h3>Campos</h3>
          <p>{fields.length ? `${fields.length} ${fields.length === 1 ? 'campo' : 'campos'}${sections.length ? ` em ${sections.length} ${sections.length === 1 ? 'seção' : 'seções'}` : ''}. Toque num campo para ajustar.` : 'Nenhum campo ainda.'}</p>
        </header>
        <p role="status" className="sr-only">{announcement}</p>
        {sections.length === 0 ? list(fields) : sections.map((section, index) => {
          const name = section.title || `Seção ${index + 1}`, inputId = `${uid}-${section.id}-titulo`;
          return (
            <section key={section.id} className="builder-section" aria-label={`Seção ${name}`}>
              <div className="builder-section-head">
                <span aria-hidden="true">{index + 1}</span>
                <Input id={inputId} aria-label={`Nome da seção ${index + 1}`} value={section.title} maxLength={ANAMNESIS_SECTION_TITLE_MAX} placeholder="Nome da seção" onChange={(event) => onChange(updateSection(schema, section.id, { title: event.target.value }))} />
                <Button type="button" variant="ghost" size="icon" aria-label={`Mover a seção ${name} para cima`} disabled={index === 0} onClick={() => { onChange(moveSection(schema, section.id, -1)); setAnnouncement(`${name} agora é a ${index}ª seção.`); setFocus({ id: inputId }); }}><ArrowUp aria-hidden="true" /></Button>
                <Button type="button" variant="ghost" size="icon" aria-label={`Mover a seção ${name} para baixo`} disabled={index === sections.length - 1} onClick={() => { onChange(moveSection(schema, section.id, 1)); setAnnouncement(`${name} agora é a ${index + 2}ª seção.`); setFocus({ id: inputId }); }}><ArrowDown aria-hidden="true" /></Button>
                <Button type="button" variant="ghost" size="icon" aria-label={`Desfazer a seção ${name}`} title="Desfazer a seção: os campos passam para a vizinha" onClick={() => { onChange(removeSection(schema, section.id)); setAnnouncement(`Seção ${name} desfeita. Os campos continuam no formulário.`); setFocus({ id: `${uid}-secao` }); }}><Trash2 aria-hidden="true" /></Button>
              </div>
              {list(fieldsIn(schema, section.id), section.id, name)}
            </section>
          );
        })}
        {anamnesis && (
          <div className="builder-new-section">
            <Button id={`${uid}-secao`} type="button" variant="outline" className="h-11" onClick={() => { const next = addSection(schema); onChange(next.schema); setFocus({ id: `${uid}-${next.id}-titulo`, select: true }); }}><SquarePlus aria-hidden="true" /> {sections.length ? 'Nova seção' : 'Dividir em seções'}</Button>
            {!sections.length && <p>Cada seção vira uma etapa curta para o paciente. Sem seções, formulários longos são divididos sozinhos.</p>}
          </div>
        )}
      </section>
      <section className="builder-preview" aria-label="Prévia do formulário">
        <Preview schema={schema} anamnesis={anamnesis} openKey={openKey} empty={!fields.length} />
      </section>
    </div>
  );
}

function Preview({ schema, anamnesis, openKey, empty }: { schema: Schema; anamnesis?: { title: string; description: string }; openKey: string | null; empty: boolean }) {
  const [answers, setAnswers] = useState<Record<string, unknown>>({}), [round, setRound] = useState(0);
  const [place, setPlace] = useState<FormPlace>({ step: '' });
  // Abrir um campo leva a prévia para a etapa dele.
  const openStep = anamnesis && openKey ? formSteps(schema).find(({ fields }) => fields.includes(openKey))?.id : undefined;
  useEffect(() => { if (openStep) setPlace({ step: openStep }); }, [openStep]);
  return (
    <>
      <header>
        <div><h3>Prévia</h3><p>{anamnesis ? 'Como o paciente vê no celular.' : 'Como aparece para quem preenche.'} Nada é salvo.</p></div>
        {!empty && <Button type="button" variant="ghost" className="h-11" onClick={() => { setAnswers({}); setPlace({ step: '' }); setRound(round + 1); }}>Limpar</Button>}
      </header>
      {empty ? <p>A prévia aparece aqui conforme você adiciona campos.</p>
        : anamnesis ? <PatientFormPreview key={round} {...anamnesis} schema={schema} answers={answers} onAnswers={setAnswers} place={place} onPlace={setPlace} />
          : <SchemaForm key={round} embedded schema={schema} value={answers} onChange={setAnswers} />}
    </>
  );
}
